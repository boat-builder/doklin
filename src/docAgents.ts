// A person's own agents in the comments on a note. Tagging one calls it
// through its webhook (cloud-worker/src/webhooks.ts); what a tag is, and
// when it is sent, is its backend's (`CloudWebhooks`, src/backend.ts). Here
// is what the comments show: which agents the `@` list offers, which a
// comment tags, and the line that only its author sees under it.
//
// Only the person's own agents that have a webhook, and only in what they
// wrote themselves: to everyone else the tag is plain words, and an agent, or
// a teammate, who writes the same name calls nobody. What goes by a name is
// told apart by it alone, as a mention is, so a name a person has is theirs.
//
// Pure, so it is tested without an editor (verify-harness/webhooks.test.mjs).
// The iPhone ports it (ios/DoklinKit/Sources/DoklinKit/Comments/DocAgents.swift):
// change both; verify-harness/webhooks-fixture.json holds them to it.

import type { CloudAgentTag, CloudPhase } from "./cloud";
import type { CommentEntry } from "./criticMarkup";
import { foldName, isPerson, mentionParts, type DirectoryRow, type Person } from "./docPeople";
import type { PersonRecord } from "./metaFile";

const isAgent = (row: DirectoryRow): boolean => row.person !== null || row.workspaceAgent;

/** Every agent of a workspace: whose entries in a thread say they are an
 *  agent's. */
export const agentsOf = (directory: DirectoryRow[]): Person[] =>
  directory.filter(isAgent).map(({ id, name, gone }) => ({ id, name, gone }));

/** The reader's own agents that can be called: the directory marks them for
 *  each reader. One whose name a person has too, or another of them, is left
 *  out: a tag could not say whom it means. */
export function callable(directory: (DirectoryRow & { webhook: boolean })[]): Person[] {
  const own = directory.filter((row) => row.webhook && !row.gone);
  const named = new Map<string, number>();
  for (const row of [...own, ...directory.filter((r) => isPerson(r) && !r.gone)]) {
    const key = foldName(row.name);
    named.set(key, (named.get(key) ?? 0) + 1);
  }
  return own.filter((row) => named.get(foldName(row.name)) === 1).map(({ id, name }) => ({ id, name, gone: false }));
}

/** Those of them a tag on one document calls: a name its person records file
 *  is that person's there, whoever has it now. */
export const taggable = (agents: Person[], records: PersonRecord[]): Person[] =>
  agents.filter((agent) => !records.some((r) => r.id === foldName(agent.name)));

/** The agents a comment tags, by id, in the order it says them. */
export const agentsIn = (body: string, records: PersonRecord[], people: Person[], agents: Person[]): string[] => [
  ...new Set(mentionParts(body, records, people, agents).flatMap((part) => ("agent" in part ? [part.agent] : []))),
];

/** Whether an entry of a thread is an agent's: a comment is signed with a
 *  name, and this one is an agent's and no person's. */
export const byAgent = (author: string, agents: Person[], people: Person[]): boolean => {
  const name = foldName(author);
  const has = (list: Person[]) => list.some((p) => foldName(p.name) === name);
  return name !== "" && has(agents) && !has(people);
};

/** A comment, as its tags are filed: the whole second it was written in. */
export const tagTime = (at: number): number => Math.floor(at / 1000) * 1000;

/** What the author of a comment is told of one agent it tags. `again`: it is
 *  tried now. `key`: the agent's webhook page, where its key is put right. */
export type TagLine = {
  agent: string;
  icon: "sent" | "wait" | "warn";
  text: string;
  act: { label: string; does: "again" | "key" } | null;
};

/** Whether this device's changes reach the domain: they do, it is offline, or
 *  they wait for something its person has to put right (sync paused, a held
 *  deletion, an update). */
export type Reach = "now" | "offline" | "held";
export const reachOf = (phase: CloudPhase): Reach =>
  phase === "offline" ? "offline" : phase === "idle" || phase === "syncing" || phase === "pending-adds" ? "now" : "held";

function lineOf(tag: CloudAgentTag, name: string, reach: Reach): TagLine {
  const line = (icon: TagLine["icon"], text: string, act: TagLine["act"] = null): TagLine => ({ agent: tag.agent, icon, text, act });
  switch (tag.state) {
    case "waiting":
      return line(
        "wait",
        reach === "now" ? `Sending to ${name}…` : reach === "offline" ? `Goes to ${name} when you’re back online.` : `Goes to ${name} once this note syncs.`,
      );
    case "sent":
      return line("sent", `Sent to ${name}. Only you see this.`);
    case "trying":
      return tag.why
        ? line("warn", `Couldn’t reach ${name}. Trying again.`, { label: "Try now", does: "again" })
        : line("wait", `Sending to ${name}…`);
    case "failed":
      return tag.why === "key"
        ? line("warn", `The key for ${name} was refused.`, { label: "Update key", does: "key" })
        : line("warn", `Not delivered to ${name}.`, { label: "Try again", does: "again" });
  }
}

/** How soon to ask again what became of a note's tags, in seconds: a call
 *  being made is answered in seconds, and one that nothing answered is tried
 *  every five minutes. Null when none is on its way. */
export function askAgainIn(tags: CloudAgentTag[]): number | null {
  const trying = tags.filter((tag) => tag.state === "trying");
  return trying.length === 0 ? null : trying.some((tag) => !tag.why) ? 10 : 60;
}

/** Whether what a note's tags say may be out of date by the time the note is
 *  looked at again: a refused key is put right on the agent's page, or on
 *  another device, which sends the tag and tells nobody here. */
export const unsettled = (tags: CloudAgentTag[]): boolean => tags.some((tag) => tag.state === "trying" || tag.state === "failed");

/**
 * The lines under `comments[index]` of a thread, one for each agent it tags
 * that was called: an entry the reader wrote. One that was sent, and that
 * agent has written in the thread since, has nothing left to say.
 */
export function tagLines(thread: string, comments: CommentEntry[], index: number, tags: CloudAgentTag[], agents: Person[], reach: Reach): TagLine[] {
  const at = tagTime(comments[index].at);
  return tags.flatMap((tag) => {
    const agent = agents.find((a) => a.id === tag.agent);
    if (!agent || tag.thread !== thread || tag.comment !== at) return [];
    const name = foldName(agent.name);
    const answered = comments.slice(index + 1).some((entry) => foldName(entry.author) === name);
    return tag.state === "sent" && answered ? [] : [lineOf(tag, agent.name, reach)];
  });
}
