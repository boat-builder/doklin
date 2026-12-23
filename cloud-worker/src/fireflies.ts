// Fireflies, the service whose meetings become notes (integrations.ts has
// everything that is no service's own: the connection, what arrived, where
// it goes).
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

import { sha256Hex, timingEq } from "./crypto";
import { oneLineOf, plainLine, plainLines, plainWords } from "./outsideText";

const API = "https://api.fireflies.ai/graphql";
/** How long an answer is waited for: well inside the 30 s Fireflies waits
 *  for this worker's. */
const PATIENCE_MS = 20_000;
/** An API key, as far as its look goes: one word that fits a header. */
const KEY_RE = /^[\x21-\x7e]{8,512}$/;
const MEETING_RE = /^[A-Za-z0-9_-]{1,128}$/;

/** Why something could not be read. `key`: Fireflies does not take the key.
 *  `gone`: it knows no such meeting, or none this key may read. `down`: it
 *  could not answer now. `refused`: it said no for a reason of its own. */
export type Unread = "key" | "gone" | "down" | "refused";

export type Account = { name: string; email: string };

/** A meeting, as far as a note needs it. */
export type Meeting = {
  id: string;
  title: string;
  /** When it began, in ms. */
  at: number;
  minutes: number | null;
  /** Only some of the people in the workspace's Fireflies can open it there. */
  private: boolean;
  url: string;
  people: string[];
  turns: Turn[];
  summary: string;
  actions: string;
  /** Whether a summary may still come. */
  summaryComing: boolean;
};
type Turn = { who: string; seconds: number; words: string[] };

/* ---------- Its calls ---------- */

/** Whether `body` was signed with `secret`. */
export async function signedBy(secret: string, body: Uint8Array, header: string | null): Promise<boolean> {
  const said = /^sha256=([a-f0-9]{64})$/i.exec(header?.trim() ?? "");
  if (!said) return false;
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const made = new Uint8Array(await crypto.subtle.sign("HMAC", key, body));
  return timingEq([...made].map((b) => b.toString(16).padStart(2, "0")).join(""), said[1].toLowerCase());
}

/** What a call says: the meeting that is ready. `summarized`: its summary
 *  is too. `again`: it was ready before, and has changed. Null for a call
 *  about anything else. */
export type Ready = { item: string; summarized: boolean; again: boolean };

export function readyIn(body: Uint8Array): Ready | null {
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
export async function accountOf(key: string): Promise<Account | Unread> {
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
export async function readMeeting(key: string, id: string): Promise<Meeting | Unread> {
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
  const { turns, speakers } = turnsOf(listOf(t.sentences));
  return {
    id,
    title: oneLineOf(textOf(t.title)),
    at: Number.isFinite(at) && at > 0 ? at : Date.now(),
    minutes: Number.isFinite(minutes) && minutes > 0 ? Math.max(1, Math.round(minutes)) : null,
    private: !OPEN.has(textOf(t.privacy).toLowerCase()),
    url: addressOf(textOf(t.transcript_url), id),
    people: peopleOf([
      ...speakers,
      ...listOf(t.speakers).map((s) => textOf(objectOf(s).name)),
      ...listOf(t.meeting_attendees).map((a) => textOf(objectOf(a).displayName) || textOf(objectOf(a).name)),
    ]),
    turns,
    summary: overview,
    actions,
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

/** The names of who was there, each once: nobody by an address, and no
 *  voice Fireflies could not put a name to. */
function peopleOf(names: readonly string[]): string[] {
  const seen = new Map<string, string>();
  for (const raw of names) {
    const name = oneLineOf(raw);
    if (name === "" || name.includes("@") || UNNAMED.test(name)) continue;
    if (!seen.has(name.toLowerCase())) seen.set(name.toLowerCase(), name);
  }
  return [...seen.values()];
}
const UNNAMED = /^(?:speaker|unknown(?: speaker)?)\s*\d*$/i;

/** How long one turn runs, in characters, before the next sentence starts a
 *  paragraph and a time of its own: a talk is then still something to find
 *  a place in. */
const TURN_CHARS = 700;

/** What was said, in turns: one speaker's sentences until another speaks. */
function turnsOf(sentences: readonly unknown[]): { turns: Turn[]; speakers: string[] } {
  const turns: Turn[] = [];
  const speakers = new Set<string>();
  let last: Turn | null = null;
  let length = 0;
  for (const raw of sentences) {
    const one = objectOf(raw);
    const words = textOf(one.text).trim();
    if (words === "") continue;
    const who = textOf(one.speaker_name).trim();
    if (!last || last.who !== who || length > TURN_CHARS) {
      const seconds = Number(one.start_time);
      last = { who, seconds: Number.isFinite(seconds) && seconds > 0 ? seconds : 0, words: [] };
      length = 0;
      turns.push(last);
      speakers.add(who);
    }
    last.words.push(words);
    length += words.length;
  }
  return { turns, speakers: [...speakers] };
}

/* ---------- The note ---------- */

/** How many of the people are named in the note's first line. */
const MOST_NAMED = 12;

const clock = (seconds: number): string => {
  const s = Math.floor(seconds);
  const two = (n: number): string => String(n).padStart(2, "0");
  const minutes = Math.floor(s / 60);
  return minutes < 60 ? `${two(minutes)}:${two(s % 60)}` : `${Math.floor(minutes / 60)}:${two(minutes % 60)}:${two(s % 60)}`;
};

const lasted = (minutes: number): string => {
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  const said = [
    ...(hours > 0 ? [`${hours} ${hours === 1 ? "hour" : "hours"}`] : []),
    ...(rest > 0 ? [`${rest} ${rest === 1 ? "minute" : "minutes"}`] : []),
  ];
  return said.join(" ");
};

/** Whether there is anything of a meeting to write down yet. */
export const saysSomething = (m: Meeting): boolean => m.turns.length > 0 || m.summary !== "" || m.actions !== "";

/** A meeting as a note's text. Its title is the note's name. */
export function noteOf(m: Meeting): string {
  const named = m.people.slice(0, MOST_NAMED);
  const more = m.people.length - named.length;
  const people = named.map(plainWords).join(", ") + (more > 0 ? ` and ${more} ${more === 1 ? "other" : "others"}` : "");
  // An address with a bracket in it would end the link early.
  const url = m.url.replace(/[()<>\s\\]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase().padStart(2, "0")}`);
  const blocks = [[`[Recording in Fireflies](${url})`, ...(m.minutes === null ? [] : [lasted(m.minutes)]), ...(people === "" ? [] : [people])].join(" · ")];
  const summary = plainLines(m.summary);
  const actions = plainLines(m.actions, true);
  if (summary !== "") blocks.push("## Summary", summary);
  if (actions !== "") blocks.push("## Action items", actions);
  if (m.turns.length > 0) {
    blocks.push("## Transcript");
    for (const turn of m.turns) {
      const who = plainWords(turn.who) || "Speaker";
      blocks.push(`**${who}** ${clock(turn.seconds)}\\\n${plainLine(turn.words.join(" "))}`);
    }
  }
  return `${blocks.join("\n\n")}\n`;
}

/** The id the note of a meeting has in the section `space`: the meeting's
 *  own, so that it is one note there however often it is brought in, by
 *  whosever connection, and stays deleted once somebody deleted it. */
export const noteIdOf = async (meeting: string, space: string): Promise<string> =>
  `f-${(await sha256Hex(`fireflies\n${meeting}\n${space}`)).slice(0, 12)}`;
