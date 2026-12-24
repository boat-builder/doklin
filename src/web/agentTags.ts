// A browser's tags of its person's own agents in comments: what the engine
// does for a Mac (engine/src/cloud/agent_tags.rs, which says why), over this
// page's saves. A tag is owed from the moment the comment is posted until the
// domain, asked once it has the comment, has called the agent. What is owed
// is kept in the browser, as what waits to be saved is (saving.ts): every tab
// sees it, and the domain calls an agent once for a tag however many say it.

import type { AgentTag } from "../../cloud-worker/src/wire";
import type { CloudAgentTag, CloudAgentTagsEvent } from "../cloud";
import { namesAgent } from "../docPeople";
import { commentIn, metaFileOf } from "../metaFile";
import { Refused, askJson } from "./http";
import type { Workspace } from "./workspace";

const KEPT = "doklin:web:agent-tags:";
/** How long a comment that is not in its note's sidecar is waited for: it is
 *  said before its note is saved. */
const UNWRITTEN_MS = 10 * 60_000;
/** How long a tag the domain would not take is shown as not delivered. */
const FAILED_MS = 24 * 3_600_000;
/** How often a tag is said to a domain that answers, and does not take it. */
const TRIES = 3;
/** How long until what could not be said is said again. */
const AGAIN_MS = 15_000;

type Owed = {
  agent: string;
  /** The note, workspace-relative, where it was last seen; and its file's id,
   *  once a list has it. */
  path: string;
  file: string | null;
  thread: string;
  /** When the comment was written, in whole seconds as milliseconds. */
  comment: number;
  /** When it was tagged, or tried again. */
  at: number;
  tries: number;
};

const same = (a: Pick<Owed, "agent" | "thread" | "comment">, b: Pick<Owed, "agent" | "thread" | "comment">): boolean =>
  a.agent === b.agent && a.thread === b.thread && a.comment === b.comment;

const isOwed = (raw: unknown): raw is Owed => {
  const o = raw as Owed | null;
  return (
    !!o &&
    [o.agent, o.path, o.thread].every((s) => typeof s === "string") &&
    (o.file === null || typeof o.file === "string") &&
    [o.comment, o.at, o.tries].every((n) => typeof n === "number")
  );
};

export class AgentTags {
  private owed: Owed[];
  /** What the domain last said of each note's, by the note's file id. */
  private readonly known = new Map<string, AgentTag[]>();
  /** Being said now. */
  private readonly flying = new Set<string>();
  private readonly heard = new Set<(e: CloudAgentTagsEvent) => void>();
  private again: number | null = null;
  /** This browser keeps what it is told to; one that does not (private
   *  browsing, a full store) leaves them to this page alone. */
  private keeps = true;

  constructor(
    private readonly ws: Workspace,
    /** Whether a note still has something waiting to be saved. */
    private readonly waits: (path: string) => boolean,
  ) {
    this.owed = this.kept();
    if (this.owed.length > 0) this.sayLater();
  }

  private get key(): string {
    return `${KEPT}${this.ws.wsId}:${this.ws.me}`;
  }

  private kept(): Owed[] {
    try {
      const raw: unknown = JSON.parse(localStorage.getItem(this.key) ?? "[]");
      return Array.isArray(raw) ? raw.filter(isOwed) : [];
    } catch {
      return [];
    }
  }

  /** Change what is owed, over what another tab wrote meanwhile. */
  private change(fn: (owed: Owed[]) => Owed[]): void {
    this.owed = fn(this.keeps ? this.kept() : this.owed);
    if (!this.keeps) return;
    try {
      if (this.owed.length === 0) localStorage.removeItem(this.key);
      else localStorage.setItem(this.key, JSON.stringify(this.owed));
    } catch {
      this.keeps = false;
    }
  }

  onChange(cb: (e: CloudAgentTagsEvent) => void): () => void {
    this.heard.add(cb);
    return () => void this.heard.delete(cb);
  }

  /** This person tagged `agent`, or wants one that was not delivered tried
   *  again. Answers the note's tags as they are now. */
  tag(path: string, agent: string, thread: string, at: number): CloudAgentTag[] {
    const rel = this.ws.rel(path);
    if (rel === null) return [];
    const tag: Owed = {
      agent,
      path: rel,
      file: this.ws.stored(path)?.fid ?? null,
      thread,
      comment: Math.floor(at / 1000) * 1000,
      at: Date.now(),
      tries: 0,
    };
    this.change((owed) => [...owed.filter((o) => !same(o, tag)), tag]);
    void this.say();
    return this.on(rel, tag.file);
  }

  /** The tags on a note, asked of the domain; what this page knows when it
   *  can't be asked. */
  async read(path: string): Promise<CloudAgentTag[]> {
    const at = this.ws.stored(path);
    if (at) {
      const url = `/api/auth/agents/tags?space=${encodeURIComponent(at.space)}&file=${encodeURIComponent(at.fid)}`;
      const told = await askJson<{ tags: AgentTag[] }>("GET", url).catch(() => null);
      if (told) this.known.set(at.fid, told.tags);
    }
    return this.on(this.ws.rel(path) ?? path, at?.fid ?? null);
  }

  private on(rel: string, file: string | null): CloudAgentTag[] {
    const owed = this.owed.filter((o) => (o.file !== null && file !== null ? o.file === file : o.path === rel));
    const known = (file === null ? undefined : this.known.get(file)) ?? [];
    return [
      ...owed.map((o): CloudAgentTag => ({
        agent: o.agent,
        thread: o.thread,
        comment: o.comment,
        state: o.tries >= TRIES ? "failed" : "waiting",
        at: o.at,
      })),
      ...known.filter((tag) => !owed.some((o) => same(o, tag))),
    ];
  }

  private sayLater(): void {
    if (this.again !== null) return;
    this.again = window.setTimeout(() => {
      this.again = null;
      void this.say();
    }, AGAIN_MS);
  }

  /** A note was saved, or is about to be looked at: say each tag whose
   *  comment the domain has. */
  async say(): Promise<void> {
    const now = Date.now();
    const due = this.owed.filter((o) => o.tries < TRIES && !this.flying.has(JSON.stringify([o.agent, o.thread, o.comment])));
    if (this.owed.some((o) => o.tries >= TRIES && now - o.at >= FAILED_MS)) {
      this.change((owed) => owed.filter((o) => o.tries < TRIES || now - o.at < FAILED_MS));
    }
    await Promise.all(due.map((o) => this.sayOne(o, now)));
    if (this.owed.some((o) => o.tries < TRIES)) this.sayLater();
  }

  private async sayOne(tag: Owed, now: number): Promise<void> {
    const flight = JSON.stringify([tag.agent, tag.thread, tag.comment]);
    this.flying.add(flight);
    try {
      const path = (tag.file === null ? null : this.ws.pathOfFile("", tag.file)) ?? `${this.ws.root}/${tag.path}`;
      const note = this.ws.stored(path);
      const sidecar = this.ws.stored(metaFileOf(path));
      const text = sidecar && (await this.ws.textOf({ space: sidecar.space, fid: sidecar.fid, hash: sidecar.file.hash }));
      const said = text ? commentIn(text, tag.thread, tag.comment) : null;
      if (!note || said === null || !namesAgent(said, this.ws.nameOf(tag.agent))) {
        // Not saved yet; or deleted, or no longer to the agent, before it was.
        if (!this.waits(path) && now - tag.at >= UNWRITTEN_MS) this.change((owed) => owed.filter((o) => !same(o, tag)));
        return;
      }
      const told = await askJson<AgentTag>("POST", `/api/auth/agents/${tag.agent}/tags`, {
        body: { space: note.space, file: note.fid, thread: tag.thread, comment: tag.comment, said },
        again: true,
      });
      this.change((owed) => owed.filter((o) => !same(o, tag)));
      this.known.set(note.fid, [told, ...(this.known.get(note.fid) ?? []).filter((t) => !same(t, told))]);
      this.tell(path, note.fid);
    } catch (e) {
      // The domain's refusal counts; a day's limit, a request cut short or no
      // connection is no answer, and it is said again.
      if (!(e instanceof Refused) || e.dailyLimit || e.cutOff || e.status === 429 || e.status === 401) return;
      this.change((owed) => owed.map((o) => (same(o, tag) ? { ...o, tries: o.tries + 1 } : o)));
      const path = `${this.ws.root}/${tag.path}`;
      this.tell(path, tag.file ?? this.ws.stored(path)?.fid ?? null);
    } finally {
      this.flying.delete(flight);
    }
  }

  private tell(path: string, file: string | null): void {
    const rel = this.ws.rel(path) ?? path;
    const e = { root: this.ws.root, path: rel, tags: this.on(rel, file) };
    for (const cb of this.heard) cb(e);
  }
}
