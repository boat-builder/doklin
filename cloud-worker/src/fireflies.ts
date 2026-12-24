// Fireflies, one of the services whose meetings become notes (services.ts).
//
// It calls the domain when a meeting is ready (its Webhooks v2) and says no
// more than which: the worker then reads the meeting with its person's API
// key (its GraphQL API). Fireflies tells an account of the meetings that
// account owns, and sends each event once — so there is no list of meetings
// here to go through, and none is asked for.
//
//   meeting.transcribed   the transcript is there; the summary comes later
//   meeting.summarized    and now the summary is
//
// A call is signed: `X-Hub-Signature: sha256=<hex HMAC-SHA256 of the body>`
// with the secret its person pasted there. An answer of 429 or 5xx has it
// sent again after 30 s, 2 min, 10 min, 30 min and 2 h; any other, and one
// that takes more than 30 s, is the last word.

import { timingEq } from "./crypto";
import { peopleOf, turnsOf, type Account, type Meeting, type Unread } from "./meeting";
import { oneLineOf } from "./outsideText";
import type { Ready, Service } from "./services";
import { FIREFLIES } from "../../src/integrations";

const API = "https://api.fireflies.ai/graphql";
/** How long an answer is waited for: well inside the 30 s Fireflies waits
 *  for this worker's. */
const PATIENCE_MS = 20_000;
/** An API key, as far as its look goes: one word that fits a header. */
const KEY_RE = /^[\x21-\x7e]{8,512}$/;
const MEETING_RE = /^[A-Za-z0-9_-]{1,128}$/;

/* ---------- Its calls ---------- */

/** Whether `body` was signed with `secret`. */
async function signed(secret: string, body: Uint8Array, headers: Headers): Promise<boolean> {
  const said = /^sha256=([a-f0-9]{64})$/i.exec(headers.get("x-hub-signature")?.trim() ?? "");
  if (!said) return false;
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const made = new Uint8Array(await crypto.subtle.sign("HMAC", key, body));
  return timingEq([...made].map((b) => b.toString(16).padStart(2, "0")).join(""), said[1].toLowerCase());
}

/** What a call says: the meeting that is ready. */
function ready(body: Uint8Array): Ready | null {
  let said: unknown;
  try {
    said = JSON.parse(new TextDecoder().decode(body));
  } catch {
    return null;
  }
  const { event, meeting_id: item, reprocessed_at: changed } = objectOf(said);
  if (event !== "meeting.transcribed" && event !== "meeting.summarized") return null;
  if (typeof item !== "string" || !MEETING_RE.test(item)) return null;
  return { item, summarized: event === "meeting.summarized", again: changed !== undefined && changed !== null };
}

/* ---------- Its API ---------- */

const objectOf = (v: unknown): Record<string, unknown> => (v !== null && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const listOf = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const textOf = (v: unknown): string => (typeof v === "string" ? v : "");

/** The API's answer: its data, which may be there in part, and the code of
 *  each thing that went wrong with where it did. */
type Answer = { data: Record<string, unknown>; errors: { code: string; path: string }[] };

async function ask(key: string, query: string, variables: Record<string, unknown> = {}): Promise<Answer | Unread> {
  let res: Response;
  let said: Record<string, unknown>;
  try {
    res = await fetch(API, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${key}` },
      body: JSON.stringify({ query, variables }),
      signal: AbortSignal.timeout(PATIENCE_MS),
    });
    said = objectOf(await res.json());
  } catch {
    return "down";
  }
  const errors = listOf(said.errors).map((e) => {
    const one = objectOf(e);
    return { code: textOf(one.code) || textOf(objectOf(one.extensions).code), path: textOf(listOf(one.path)[0]) };
  });
  if (res.status === 401 || errors.some((e) => e.code === "auth_failed")) return "key";
  if (res.status === 429 || res.status >= 500 || errors.some((e) => ["too_many_requests", "request_timeout", "invariant_violation"].includes(e.code))) return "down";
  if (!res.ok && errors.length === 0) return "refused";
  return { data: objectOf(said.data), errors };
}

/**
 * Whose account a key is of, once Fireflies has let it list a meeting: a
 * key that may be narrower than its account is tried on what it is for. One
 * that may not say whose it is still works, and its meeting's organiser is
 * the answer, when there is a meeting.
 */
async function accountOf(key: string): Promise<Account | Unread> {
  if (!KEY_RE.test(key)) return "key";
  const answer = await ask(key, "query { user { name email } transcripts(mine: true, limit: 1) { organizer_email } }");
  if (typeof answer === "string") return answer;
  const meetings = answer.data.transcripts;
  if (!Array.isArray(meetings)) return "refused";
  const user = objectOf(answer.data.user);
  return {
    name: oneLineOf(textOf(user.name)).slice(0, 100),
    email: oneLineOf(textOf(user.email) || textOf(objectOf(meetings[0]).organizer_email)).slice(0, 254),
  };
}

/** Who may open a meeting in Fireflies when it is not a private one: its
 *  team, or anyone with the link. A word this does not know is private. */
const OPEN = new Set(["link", "teammates", "teammatesandparticipants"]);

const MEETING = `query Meeting($id: String!) {
  transcript(id: $id) {
    title date duration privacy transcript_url
    speakers { name }
    meeting_attendees { displayName name }
    sentences { speaker_name text start_time }
    summary { overview short_summary action_items }
    meeting_info { summary_status }
  }
}`;

/** A meeting, read with its person's key. */
async function read(key: string, id: string): Promise<Meeting | Unread> {
  const answer = await ask(key, MEETING, { id });
  if (typeof answer === "string") return answer;
  const found = answer.data.transcript;
  if (found === null || typeof found !== "object") {
    return answer.errors.length === 0 || answer.errors.some((e) => e.code === "object_not_found") ? "gone" : "refused";
  }
  const t = objectOf(found);
  const summary = objectOf(t.summary);
  const overview = textOf(summary.overview).trim() || textOf(summary.short_summary).trim();
  const actions = textOf(summary.action_items).trim();
  const status = textOf(objectOf(t.meeting_info).summary_status);
  const minutes = Number(t.duration);
  const at = Number(t.date);
  const turns = turnsOf(
    listOf(t.sentences).map((raw) => {
      const one = objectOf(raw);
      return { who: textOf(one.speaker_name), seconds: Number(one.start_time), text: textOf(one.text) };
    }),
  );
  return {
    title: oneLineOf(textOf(t.title)),
    at: Number.isFinite(at) && at > 0 ? at : Date.now(),
    minutes: Number.isFinite(minutes) && minutes > 0 ? Math.max(1, Math.round(minutes)) : null,
    private: !OPEN.has(textOf(t.privacy).toLowerCase()),
    url: addressOf(textOf(t.transcript_url), id),
    people: peopleOf([
      ...turns.map((turn) => turn.who),
      ...listOf(t.speakers).map((s) => textOf(objectOf(s).name)),
      ...listOf(t.meeting_attendees).map((a) => textOf(objectOf(a).displayName) || textOf(objectOf(a).name)),
    ]),
    turns,
    summary: overview,
    actions,
    typed: "",
    summaryComing: overview === "" && actions === "" && status !== "skipped" && status !== "failed",
  };
}

/** Where the meeting is in Fireflies: what it says, when that is there. */
function addressOf(said: string, id: string): string {
  try {
    const url = new URL(said);
    if (url.protocol === "https:" && (url.hostname === "fireflies.ai" || url.hostname.endsWith(".fireflies.ai"))) return url.href;
  } catch {
    // none, or not an address
  }
  return `https://app.fireflies.ai/view/${id}`;
}

export const FIREFLIES_SERVICE: Service = {
  ...FIREFLIES,
  look: { link: "Recording in Fireflies", headings: false },
  keyed: {
    accountOf,
    read,
    signed,
    ready,
    refused: "Fireflies doesn't accept that key. Copy it again from Fireflies, under Integrations, Fireflies API.",
  },
};
