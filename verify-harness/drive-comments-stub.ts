// The comments of Drive files (docs/drive-plan.md, *Comments*) as the
// harnesses' pretend workspaces hold them: `backend.drive`'s `comments`,
// `comment`, `resolveThread` and `removeThread` over threads in memory,
// answered as the worker answers them. Shared by drive-thedrive-view.tsx and
// drive-thedrive-viewer.tsx.
//
// `seed` is each file's threads to begin with; `current(file)` its current
// version, which a new comment is on; `counted(file, n)` hears its count of
// open threads (`DriveFile.threads`) after each change. A file with no
// `current` is not there: the one 404, `gone`.

import type { Drive } from "../src/backend";
import { DriveRefused, type DriveCommented, type DrivePerson, type DriveThread } from "../src/drive";
import { GONE } from "../src/driveWords";

export type CommentsStub = Pick<Drive, "comments" | "comment" | "resolveThread" | "removeThread"> & {
  /** Every thread, by file: what a driver reads back. */
  threads: Map<string, DriveThread[]>;
  /** What each call was asked, in order. */
  asked: { call: string; args: unknown[] }[];
  /** The next call fails with this refusal, once. */
  failNext: (e: Error) => void;
};

const gone = () => new DriveRefused(404, "gone", GONE, {});

export function commentsStub(opts: {
  me: string;
  seed: Record<string, DriveThread[]>;
  current: (file: string) => number | null;
  counted?: (file: string, open: number) => void;
  /** How long an answer takes, ms. */
  delay?: number;
}): CommentsStub {
  const threads = new Map<string, DriveThread[]>(Object.entries(opts.seed).map(([f, t]) => [f, structuredClone(t)]));
  const asked: { call: string; args: unknown[] }[] = [];
  let failing: Error | null = null;
  let seq = 0x100;
  const nextId = () => `c-${(seq++).toString(16).padStart(12, "0")}`;
  const wait = () => new Promise((r) => setTimeout(r, opts.delay ?? 60));
  const begin = async (call: string, args: unknown[]) => {
    asked.push({ call, args });
    await wait();
    if (failing) {
      const e = failing;
      failing = null;
      throw e;
    }
  };
  const count = (file: string) => opts.counted?.(file, (threads.get(file) ?? []).filter((t) => !t.resolved).length);
  const fileOf = (thread: string): string => {
    for (const [file, list] of threads) if (list.some((t) => t.id === thread) && opts.current(file) !== null) return file;
    throw gone();
  };
  /** Whom a body's `@` names mean: those picked, by the name written for each, folded. */
  const peopleOf = (body: string, picked: DrivePerson[] | undefined): DrivePerson[] =>
    (picked ?? []).filter((p) => body.toLowerCase().includes(`@${p.name.toLowerCase()}`)).map((p) => ({ name: p.name.toLowerCase(), id: p.id }));

  return {
    threads,
    asked,
    failNext: (e) => {
      failing = e;
    },
    comments: async (_root, space, file) => {
      await begin("comments", [space, file]);
      if (opts.current(file) === null) throw gone();
      return structuredClone(threads.get(file) ?? []);
    },
    comment: async (_root, space, file, body, o) => {
      await begin("comment", [space, file, body, o]);
      const version = opts.current(file);
      if (version === null) throw gone();
      if (body.trim() === "") throw new Error("A comment needs something to say.");
      const list = threads.get(file) ?? [];
      const people = peopleOf(body, o?.people);
      const said = { id: nextId(), by: opts.me, at: Date.now(), body, ...(people.length ? { people } : {}) };
      let thread: DriveThread;
      if (o?.thread) {
        const found = list.find((t) => t.id === o.thread);
        if (!found) throw gone();
        found.comments.push(said);
        thread = found;
      } else {
        thread = { id: said.id, version, comments: [said] };
        list.push(thread);
      }
      threads.set(file, list);
      count(file);
      // The answer names each person as the directory does: the name the @ list wrote.
      const shown = (o?.people ?? []).filter((p) => people.some((q) => q.id === p.id));
      const told = shown.filter((p) => p.id !== opts.me).map((p) => p.name);
      const answer: DriveCommented = {
        thread: thread.id,
        comment: said.id,
        version,
        ...(shown.length ? { mentions: shown.map((p) => p.name) } : {}),
        ...(told.length ? { newMentions: told } : {}),
      };
      return answer;
    },
    resolveThread: async (_root, space, thread, resolved) => {
      await begin("resolveThread", [space, thread, resolved]);
      const file = fileOf(thread);
      const t = threads.get(file)!.find((x) => x.id === thread)!;
      if (resolved) t.resolved ??= { by: opts.me, at: Date.now() };
      else delete t.resolved;
      count(file);
      return structuredClone(t);
    },
    removeThread: async (_root, space, thread) => {
      await begin("removeThread", [space, thread]);
      const file = fileOf(thread);
      threads.set(file, threads.get(file)!.filter((t) => t.id !== thread));
      count(file);
    },
  };
}
