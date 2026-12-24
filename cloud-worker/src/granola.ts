// Granola, one of the services whose meetings become notes (services.ts).
//
// Its free plan has no API and calls nobody. What it has, on every plan, is
// an MCP server its person signs in to (granolaSignIn.ts): the worker lists
// their meetings there and reads each new one. That server speaks to
// language models: a tool's answer is a text with tags in it and advice
// around it, described nowhere. So this reads only the few tags and
// attributes it needs, takes an answer without them for no answer, and
// leaves the advice where it is.
//
// What it allows on the free plan: `get_meetings` 10 times an hour, other
// tools twice a second; the last 30 days; no transcripts.

import { peopleOf, type Account, type Meeting, type Unread } from "./meeting";
import { oneLineOf } from "./outsideText";
import type { Listed, Reach, Service } from "./services";
import { GRANOLA } from "../../src/integrations";

export const MCP = "https://mcp.granola.ai/mcp";
/** The protocol as Granola speaks it. */
const PROTOCOL = "2025-11-25";
/** How long an answer is waited for. */
const PATIENCE_MS = 20_000;
/** A meeting's id. An event still to come has one too (`evt_…`), and is no
 *  meeting yet. */
const MEETING_RE = /^(?:not_[A-Za-z0-9]{8,64}|[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$/;
/** How many meetings one page of the list holds, and how many pages are
 *  read: newest first, so what is past them was listed before. */
const PAGE = 100;
const PAGES = 3;

const objectOf = (v: unknown): Record<string, unknown> => (v !== null && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const listOf = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const textOf = (v: unknown): string => (typeof v === "string" ? v : "");

/* ---------- The protocol ---------- */

type Said = { result: Record<string, unknown>; session: string | null };

/** The message that answers `id` in a body: the body itself, or one event of
 *  a stream. */
function answerIn(body: string, streamed: boolean, id: number): Record<string, unknown> | null {
  const texts = streamed
    ? body.split(/\r\n\r\n|\n\n|\r\r/).map((event) =>
        event
          .split(/\r\n|\n|\r/)
          .filter((line) => line.startsWith("data:"))
          .map((line) => line.slice(5).replace(/^ /, ""))
          .join("\n"),
      )
    : [body];
  for (const text of texts) {
    if (text === "") continue;
    try {
      const said = objectOf(JSON.parse(text));
      if (said.id === id) return said;
    } catch {
      // not a message
    }
  }
  return null;
}

/** One message sent; with `id`, its answer. */
async function send(access: string, session: string | null, id: number | null, method: string, params?: Record<string, unknown>): Promise<Said | Unread> {
  try {
    const res = await fetch(MCP, {
      method: "POST",
      headers: {
        authorization: `Bearer ${access}`,
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        ...(method === "initialize" ? {} : { "mcp-protocol-version": PROTOCOL }),
        ...(session === null ? {} : { "mcp-session-id": session }),
      },
      body: JSON.stringify({ jsonrpc: "2.0", ...(id === null ? {} : { id }), method, ...(params ? { params } : {}) }),
      signal: AbortSignal.timeout(PATIENCE_MS),
    });
    const body = await res.text();
    if (res.status === 401) return "key";
    if (res.status === 403) return "refused";
    if (!res.ok) return "down";
    const next = res.headers.get("mcp-session-id") ?? session;
    if (id === null) return { result: {}, session: next };
    const said = answerIn(body, (res.headers.get("content-type") ?? "").includes("text/event-stream"), id);
    return said === null || said.error !== undefined ? "down" : { result: objectOf(said.result), session: next };
  } catch {
    return "down";
  }
}

/** Granola's tools, for as long as one request uses them. */
async function reach(access: string): Promise<Reach | Unread> {
  let ids = 0;
  const hello = await send(access, null, (ids += 1), "initialize", {
    protocolVersion: PROTOCOL,
    capabilities: {},
    clientInfo: { name: "Doklin", version: "1" },
  });
  if (typeof hello === "string") return hello;
  const { session } = hello;
  const ready = await send(access, session, null, "notifications/initialized");
  if (typeof ready === "string") return ready;

  /** What a tool says. One that can't answer says so in words for a model:
   *  whatever they are, it is asked again later. */
  const tool = async (name: string, args: Record<string, unknown>): Promise<{ text: string } | Unread> => {
    const said = await send(access, session, (ids += 1), "tools/call", { name, arguments: args });
    if (typeof said === "string") return said;
    if (said.result.isError === true) return "down";
    return {
      text: listOf(said.result.content)
        .map((one) => textOf(objectOf(one).text))
        .join("\n"),
    };
  };

  return {
    async account(): Promise<Account | Unread> {
      const said = await tool("get_account_info", {});
      return typeof said === "string" ? said : { name: "", email: accountIn(said.text) };
    },
    async list(since, only) {
      const found = new Map<string, Listed>();
      for (const folder of only.length > 0 ? only : [null]) {
        const args = {
          captured_by_me_only: true,
          // By when a meeting was to start, which for one joined late is
          // before it was taken down.
          from_date: new Date(since - 24 * 60 * 60 * 1000).toISOString(),
          to_date: new Date().toISOString(),
          limit: PAGE,
          max_participants: 0,
          ...(folder === null ? {} : { folder_id: folder }),
        };
        let cursor: string | null = null;
        for (let page = 0; page < PAGES; page += 1) {
          const said: { text: string } | Unread = await tool("search_meetings", cursor === null ? args : { ...args, cursor });
          if (typeof said === "string") return said;
          const listed = listedIn(said.text);
          if (listed === null) return "down";
          for (const one of listed.meetings) if (one.made >= since) found.set(one.item, { item: one.item, changed: one.changed });
          cursor = listed.next;
          if (cursor === null) break;
        }
      }
      return [...found.values()];
    },
    async read(item) {
      const said = await tool("get_meetings", { meeting_ids: [item], attachments: "none" });
      return typeof said === "string" ? said : meetingIn(said.text, item);
    },
    async folders() {
      const said = await tool("list_meeting_folders", {});
      return typeof said === "string" ? said : (foldersIn(said.text) ?? "down");
    },
  };
}

/* ---------- Its answers ---------- */

const NAMED: Readonly<Record<string, string>> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
/** The characters an answer may write by name. */
const plain = (text: string): string =>
  text.replace(/&(?:(amp|lt|gt|quot|apos)|#(\d{1,7})|#x([0-9a-f]{1,6}));/gi, (whole, name: string | undefined, dec: string | undefined, hex: string | undefined) => {
    if (name) return NAMED[name.toLowerCase()];
    const code = dec ? Number(dec) : parseInt(hex!, 16);
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
  });

/** An attribute of the tag `text` starts with. A quote inside one, which
 *  nothing says is written another way, ends it only where the next
 *  attribute or the tag's end follows. */
const attribute = (text: string, name: string): string => plain(new RegExp(`\\s${name}="([\\s\\S]*?)"(?=\\s+[a-z_]+="|\\s*/?>)`).exec(text)?.[1] ?? "");
const momentIn = (text: string, name: string): number | null => {
  const at = Date.parse(attribute(text, name));
  return Number.isFinite(at) ? at : null;
};

/** Where the meetings of an answer start, or null when it holds none of the
 *  part that would. */
function meetingsIn(text: string): string | null {
  const at = text.indexOf("<meetings_data");
  return at < 0 ? null : text.slice(at);
}

/** An answer of `search_meetings`: its meetings, and where the next page
 *  goes on from. */
export function listedIn(text: string): { meetings: { item: string; made: number; changed: number }[]; next: string | null } | null {
  const data = meetingsIn(text);
  const page = /<pagination\s[^>]*>/.exec(text)?.[0];
  if (data === null && page === undefined) return null;
  const meetings = (data ?? "")
    .split(/<meeting(?=\s+id=")/)
    .slice(1)
    .flatMap((one) => {
      const [item, made] = [attribute(one, "id"), momentIn(one, "created_at")];
      if (!MEETING_RE.test(item) || made === null) return [];
      return [{ item, made, changed: momentIn(one, "updated_at") ?? made }];
    });
  const next = page === undefined ? "" : attribute(page, "next_cursor");
  return { meetings, next: next === "" ? null : next };
}

/** What stands between two tags of a meeting, or "". */
function between(text: string, tag: string): string {
  const open = new RegExp(`<${tag}(?:\\s[^>]*[^/>])?>`).exec(text);
  const close = text.lastIndexOf(`</${tag}>`);
  if (!open || close < open.index) return "";
  return plain(text.slice(open.index + open[0].length, close)).trim();
}

/** Who was there: "Maya Chen (note creator) from Acme (maya@acme.com), …". */
const namesIn = (text: string): string[] =>
  text
    .split(/\s*\([^\s()]+@[^\s()]+\)(?:\s*,\s*|\s*$)|\n/)
    .map((one) => one.replace(/\s*\(note creator\)/g, "").replace(/\sfrom\s(?:(?!\sfrom\s).)*$/, "").trim());

/** An answer of `get_meetings` asked for `item` alone. */
export function meetingIn(text: string, item: string): Meeting | Unread {
  const data = meetingsIn(text);
  if (data === null) return "down";
  const start = data.search(/<meeting\s+id="/);
  if (start < 0 || attribute(data.slice(start), "id") !== item) return "gone";
  const one = data.slice(start);
  // What was typed comes before the summary, and what follows the summary is
  // about the people, for a model.
  const summarized = one.indexOf("<summary");
  const head = summarized < 0 ? one : one.slice(0, summarized);
  const summary = summarized < 0 ? "" : between(one.slice(summarized), "summary");
  return {
    title: oneLineOf(attribute(one, "title")),
    at: momentIn(one, "meeting_at") ?? momentIn(one, "created_at") ?? Date.now(),
    // It says how long the meeting was to be, not how long it was.
    minutes: null,
    // Everything in Granola is its owner's alone until they share it.
    private: false,
    url: `https://notes.granola.ai/d/${item}`,
    people: peopleOf(namesIn(between(head, "known_participants"))),
    summary,
    actions: "",
    typed: between(head, "private_notes"),
    turns: [],
    summaryComing: summary === "",
  };
}

/** An answer that is JSON, after whatever is said before it. */
function jsonIn(text: string): Record<string, unknown> | null {
  const at = text.indexOf("{");
  try {
    return at < 0 ? null : objectOf(JSON.parse(text.slice(at, text.lastIndexOf("}") + 1)));
  } catch {
    return null;
  }
}

const accountIn = (text: string): string => oneLineOf(textOf(jsonIn(text)?.email)).slice(0, 254);

const FOLDER_RE = /^(?:fol_[A-Za-z0-9]{4,64}|[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$/;
/** Whether `id` can be a folder's there. */
export const isFolder = (id: string): boolean => FOLDER_RE.test(id);

function foldersIn(text: string): { id: string; name: string }[] | null {
  const said = jsonIn(text);
  if (!said || !Array.isArray(said.folders)) return null;
  return said.folders.flatMap((raw) => {
    const one = objectOf(raw);
    const [id, name] = [textOf(one.id), oneLineOf(textOf(one.title)).slice(0, 200)];
    return isFolder(id) ? [{ id, name: name || "Untitled folder" }] : [];
  });
}

export const GRANOLA_SERVICE: Service = {
  ...GRANOLA,
  look: { link: "Notes in Granola", headings: true },
  signedIn: { reach },
};
