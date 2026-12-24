// Granola by an API key (granola.ts), as on its Business and Enterprise
// plans. The key makes a webhook there, so its person sets nothing up: from
// then on Granola calls the domain once a meeting has its summary, and the
// worker reads it with the key, transcript and all.
//
// The key is a person's own. A workspace's reads what a whole team shares and
// is nobody's, so it is turned down. A webhook tells of what others shared
// with its person too, which is theirs to bring in, not this connection's:
// a meeting is read before it is known whose it is.
//
// A call is signed as Standard Webhooks says: `webhook-signature` is `v1,`
// and the base64 HMAC-SHA256 of `<webhook-id>.<webhook-timestamp>.<body>`.
// Granola waits 15 s for an answer. 408, 429 and 5xx have the call sent again
// for four days; any other is the last word.

import { fromBase64, hmacSha256, timingEq, toBase64 } from "./crypto";
import { addressOf, foldersOf, isMeeting } from "./granolaIds";
import { peopleOf, turnsOf, type Meeting, type Unread } from "./meeting";
import { oneLineOf } from "./outsideText";
import { isKey, jsonOf, listOf, objectOf, textOf } from "./said";
import type { Keyed, Listed, Opened, Ready, Wanted } from "./services";

const API = "https://public-api.granola.ai/v1";
/** How long reading a meeting may take: less than Granola waits for this
 *  worker's answer, with time left to write the note. */
const READ_MS = 12_000;
/** For how long of that, and how often, another page of a transcript is
 *  asked for. A request may ask other hosts 50 things. */
const PAGING_MS = 8_000;
const PAGES = 35;
const PAGE = 100;
/** How long anything else is waited for. */
const PATIENCE_MS = 15_000;
/** How far a call's time may be from now, in seconds: an old one sent again
 *  by somebody else is not Granola's. */
const FRESH_S = 5 * 60;
/** How many pages of a list are read, 30 on each. */
const LIST_PAGES = 10;

const ENDPOINT_RE = /^whe_[A-Za-z0-9]{8,64}$/;

type Answer = { status: number; said: Record<string, unknown> };

async function ask(key: string, path: string, { method = "GET", body, signal = AbortSignal.timeout(PATIENCE_MS) }: { method?: string; body?: unknown; signal?: AbortSignal } = {}): Promise<Answer | "down"> {
  try {
    const res = await fetch(`${API}${path}`, {
      method,
      headers: { authorization: `Bearer ${key}`, ...(body === undefined ? {} : { "content-type": "application/json" }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal,
    });
    const said = jsonOf(await res.text());
    return res.status === 408 || res.status === 429 || res.status >= 500 ? "down" : { status: res.status, said };
  } catch {
    return "down";
  }
}

/** Why an answer is none, or null for one that is. A key Granola refuses is
 *  its person's to put right, whether it was revoked, their plan ended or an
 *  admin of theirs took its access away. */
const unreadOf = ({ status }: Answer): Unread | null =>
  status === 200 ? null : status === 401 || status === 403 ? "key" : status === 404 ? "unready" : "refused";

/* ---------- The key, and the webhook it makes ---------- */

/** For the person whose key does not do. */
const NOT_TAKEN = { no: "Granola doesn't accept that key. Copy it again from Granola, under Connect, Personal API keys." };
const NOT_PERSONAL = { no: "That is not a key of your own. Make one in Granola, under Connect, Personal API keys." };
const NOT_PAID = { no: "An API key needs a Business or Enterprise plan, and your Granola workspace has none now. You can sign in to Granola instead." };
const KEPT_OUT = { no: "Your Granola workspace doesn't let API keys read personal notes. Ask one of its admins to allow that, or sign in to Granola instead." };
const NOT_FROM_HERE = { no: "Your Granola workspace takes API keys only from its own network, and Doklin isn't on it." };
const NO_WEBHOOKS = { no: "Your Granola workspace has no webhooks, which an API key needs here. You can sign in to Granola instead." };

/** A webhook of the key's own person, which says who that is. */
async function open(key: string, hook: string): Promise<Opened | { no: string } | "down"> {
  if (!isKey(key)) return NOT_TAKEN;
  const made = await ask(key, "/webhook-endpoints", { method: "POST", body: { url: hook, scopes: ["personal"], events: ["note.generated"] } });
  if (made === "down") return "down";
  if (made.status === 401) return NOT_TAKEN;
  if (made.status === 403) return made.said.code === "SUBSCRIPTION_INACTIVE" ? NOT_PAID : made.said.code === "IP_ALLOWLIST_DENIED" ? NOT_FROM_HERE : KEPT_OUT;
  if (made.status === 404) return NO_WEBHOOKS;
  if (made.status === 400) return NOT_PERSONAL;
  const [id, secret, by] = [textOf(made.said.id), textOf(made.said.signing_secret), objectOf(made.said.created_by)];
  if (!ENDPOINT_RE.test(id)) return "down";
  const email = oneLineOf(textOf(by.email)).slice(0, 254);
  if (email === "" || !secret.startsWith(SECRET)) {
    await close(key, id);
    return email === "" ? NOT_PERSONAL : "down";
  }
  return { account: { name: oneLineOf(textOf(by.name)).slice(0, 100), email }, webhook: { id, secret } };
}

async function close(key: string, id: string): Promise<boolean> {
  const gone = await ask(key, `/webhook-endpoints/${id}`, { method: "DELETE" });
  return gone !== "down" && (gone.status === 200 || gone.status === 404);
}

/* ---------- Its calls ---------- */

const SECRET = "whsec_";

async function signed(secret: string, body: Uint8Array, headers: Headers): Promise<boolean> {
  const [id, at, said] = ["webhook-id", "webhook-timestamp", "webhook-signature"].map((name) => headers.get(name) ?? "");
  if (id === "" || !/^\d{1,12}$/.test(at) || Math.abs(Date.now() / 1000 - Number(at)) > FRESH_S) return false;
  const head = new TextEncoder().encode(`${id}.${at}.`);
  const content = new Uint8Array(head.byteLength + body.byteLength);
  content.set(head);
  content.set(body, head.byteLength);
  const made = `v1,${toBase64(await hmacSha256(fromBase64(secret.slice(SECRET.length)), content))}`;
  return said.split(" ").some((one) => timingEq(one, made));
}

/** What a call says: the meeting whose summary is there. An id is the same
 *  one in capitals or not, and signing in writes it without. */
function ready(body: Uint8Array): Ready | null {
  const { event_type: event, note_id: id } = jsonOf(new TextDecoder().decode(body));
  const item = textOf(id).toLowerCase();
  return event === "note.generated" && isMeeting(item) ? { item, summarized: true, again: false } : null;
}

/* ---------- A meeting ---------- */

const timeOf = (v: unknown): number | null => {
  const at = Date.parse(textOf(v));
  return Number.isFinite(at) ? at : null;
};

/** A meeting, if it is its person's own and in a folder they chose, by the
 *  time its summary was there. */
async function read(key: string, item: string, wanted: Wanted): Promise<Meeting | Unread> {
  const began = Date.now();
  const signal = AbortSignal.timeout(READ_MS);
  let answer = await ask(key, `/notes/${item}?include=transcript`, { signal });
  const paged = answer !== "down" && answer.status === 413;
  if (paged) answer = await ask(key, `/notes/${item}`, { signal });
  if (answer === "down") return "down";
  const unread = unreadOf(answer);
  if (unread !== null) return unread;
  const note = answer.said;
  const owner = objectOf(note.owner);
  if (textOf(owner.email).toLowerCase() !== wanted.email.toLowerCase()) return "gone";
  // The folders above one it is in are among these.
  const its = new Set(listOf(note.folder_membership).map((one) => textOf(objectOf(one).id).toLowerCase()));
  if (wanted.only.length > 0 && !wanted.only.some((id) => its.has(id.toLowerCase()))) return "gone";

  const transcript = paged ? await transcriptOf(key, item, signal, began + PAGING_MS) : { items: listOf(note.transcript), cut: false };
  if (typeof transcript === "string") return transcript;
  const event = objectOf(note.calendar_event);
  const summary = (textOf(note.summary_markdown) || textOf(note.summary_text)).trim();
  return {
    title: oneLineOf(textOf(note.title) || textOf(event.event_title)),
    at: timeOf(event.scheduled_start_time) ?? timeOf(note.created_at) ?? Date.now(),
    // Everything in Granola is its owner's alone until they share it.
    private: false,
    url: addressOf(item),
    summary,
    actions: "",
    typed: (textOf(note.private_notes_markdown) || textOf(note.private_notes_text)).trim(),
    summaryComing: summary === "",
    cut: transcript.cut,
    ...spokenIn(transcript.items, textOf(owner.name), listOf(note.attendees).map((one) => textOf(objectOf(one).name))),
  };
}

/** A transcript too long to come with its meeting, page by page: as much as
 *  there is time for. An admin who keeps transcripts from keys keeps this
 *  one too, and the meeting comes without. */
async function transcriptOf(key: string, item: string, signal: AbortSignal, until: number): Promise<{ items: unknown[]; cut: boolean } | Unread> {
  const items: unknown[] = [];
  let cursor = "";
  for (let page = 0; page < PAGES && Date.now() < until; page += 1) {
    const answer = await ask(key, `/notes/${item}/transcript?page_size=${PAGE}${cursor === "" ? "" : `&cursor=${encodeURIComponent(cursor)}`}`, { signal });
    if (answer === "down") return "down";
    if (answer.status === 403) return { items: [], cut: false };
    const unread = unreadOf(answer);
    if (unread !== null) return unread;
    items.push(...listOf(answer.said.transcript));
    cursor = textOf(answer.said.cursor);
    if (answer.said.hasMore !== true || cursor === "") return { items, cut: false };
  }
  return { items, cut: true };
}

/** What was said, by whom, and for how long. Granola names those it can tell
 *  apart, and of the rest knows only whether it was its owner. When every
 *  line has one time, it has none: that is when they were written down. */
function spokenIn(items: readonly unknown[], owner: string, attendees: readonly string[]): Pick<Meeting, "turns" | "people" | "minutes"> {
  const lines = items.map((raw) => {
    const line = objectOf(raw);
    const { name, attribution, diarization_label: voice } = objectOf(line.speaker);
    const who = textOf(name) || (attribution === "me" ? owner || "Note taker" : attribution === "them" ? "Others" : textOf(voice));
    return { who, name: textOf(name), from: timeOf(line.start_time), to: timeOf(line.end_time), text: textOf(line.text) };
  });
  const starts = lines.flatMap((line) => line.from ?? []);
  const timed = new Set(starts).size > 1;
  const first = starts.reduce((a, b) => Math.min(a, b), Infinity);
  const last = lines.reduce((end, line) => Math.max(end, line.to ?? 0), 0);
  return {
    turns: turnsOf(lines.map((line) => ({ who: line.who, seconds: timed && line.from !== null ? (line.from - first) / 1000 : null, text: line.text }))),
    people: peopleOf([owner, ...attendees, ...lines.map((line) => line.name)]),
    minutes: timed && last > first ? Math.max(1, Math.round((last - first) / 60_000)) : null,
  };
}

/* ---------- Its lists ---------- */

/** What `path` lists under `name`, page by page. */
async function listed(key: string, path: string, name: string): Promise<Record<string, unknown>[] | Unread> {
  const found: Record<string, unknown>[] = [];
  let cursor = "";
  for (let page = 0; page < LIST_PAGES; page += 1) {
    const answer = await ask(key, `${path}page_size=30${cursor === "" ? "" : `&cursor=${encodeURIComponent(cursor)}`}`);
    if (answer === "down") return "down";
    const unread = unreadOf(answer);
    if (unread !== null) return unread;
    found.push(...listOf(answer.said[name]).map(objectOf));
    cursor = textOf(answer.said.cursor);
    if (answer.said.hasMore !== true || cursor === "") break;
  }
  return found;
}

async function folders(key: string): Promise<{ id: string; name: string }[] | Unread> {
  const [found, spaces] = await Promise.all([listed(key, "/folders?", "folders"), listed(key, "/spaces?", "spaces")]);
  if (typeof found === "string") return found;
  // Whose a folder is, is the space it is in. Not every workspace has spaces.
  const space = (id: unknown): string => {
    const its = typeof spaces === "string" ? undefined : spaces.find((one) => one.id === id);
    return its ? `in ${textOf(its.name)}` : "";
  };
  return foldersOf(found.map((one) => ({ id: one.id, name: one.name, parent: one.parent_folder_id, whose: space(one.space_id) })));
}

/** Only meetings with a summary are listed, others' that were shared too. */
async function madeSince(key: string, email: string, since: number): Promise<Listed[] | "down"> {
  const found = await listed(key, `/notes?created_after=${encodeURIComponent(new Date(since).toISOString())}&`, "notes");
  if (typeof found === "string") return "down";
  return found.flatMap((one) => {
    const item = textOf(one.id).toLowerCase();
    return isMeeting(item) && textOf(objectOf(one.owner).email).toLowerCase() === email.toLowerCase() ? { item, changed: timeOf(one.updated_at) ?? 0 } : [];
  });
}

export const KEYED: Keyed = { open, close, read, madeSince, folders, signed, ready };
