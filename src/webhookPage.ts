// What an agent's webhook page and its row on the Agents page say and work
// out, apart from how they are drawn (CloudWebhook.tsx, CloudAgents.tsx).
// What each service calls things, and what the person does there, is the
// domain's (`WebhookSetup`, cloud-worker/src/wire.ts). Pure, so it is tested
// without a page (verify-harness/webhooks.test.mjs). The iPhone's screens say
// the same (`WebhookWords`, ios/DoklinKit/Sources/DoklinKit/Models/Webhooks.swift):
// change both; verify-harness/webhooks-fixture.json holds them to it.

import type { OthersWebhook, Webhook, WebhookAnswer, WebhookCall, WebhookFolder, WebhookSetup } from "../cloud-worker/src/wire";
import { whenAt } from "./cloud";

type Tone = "ok" | "warn";

const some = (n: number, one: string): string => `${n.toLocaleString()} ${one}${n === 1 ? "" : "s"}`;

/** "today at 14:32", "Dec 3": a time where no "on" fits. */
const bareDay = (at: number, now: number): string => whenAt(at, now).replace(/^on /, "");

/* ---------- On the Agents page ---------- */

/** What a row says of its agent's webhook; null when it has none. An owner
 *  is told of somebody else's which service it is, and no more. */
export function rowLine(webhook: Webhook | OthersWebhook | null | undefined): { tone: Tone; text: string } | null {
  if (!webhook) return null;
  if (!("folders" in webhook)) return { tone: "ok", text: `Called at ${webhook.name || "an address of its person’s own"}` };
  const { name, paused, folders } = webhook;
  if (paused === "key") return { tone: "warn", text: `${name} refused the key, so nothing is sent` };
  if (paused !== null) return { tone: "warn", text: `Called at ${name} when you tag it. Calls about files are paused` };
  const about = folders.length === 0 ? "" : `, and about ${some(folders.length, "folder")}`;
  return { tone: "ok", text: `Called at ${name} when you tag it${about}` };
}

/* ---------- On its own page ---------- */

export const setUpLede = (agent: string): string => `So Doklin can call ${agent} when you tag it, or when files change.`;

/** The tag beside the agent's name. */
export const badgeOf = (webhook: Webhook): { tone: Tone; text: string } =>
  webhook.paused === "key"
    ? { tone: "warn", text: "Key refused" }
    : webhook.paused !== null
      ? { tone: "warn", text: "Files paused" }
      : webhook.failingAt !== null
        ? { tone: "warn", text: "Not answering" }
        : { tone: "ok", text: "Webhook on" };

/** What waits while calls about files are paused. */
const waits = (waiting: number, until: string): string =>
  waiting === 0 ? "" : ` ${some(waiting, "file")} ${waiting === 1 ? "is" : "are"} waiting, and ${waiting === 1 ? "goes" : "go"} in one call ${until}.`;

/** Why it is not called, or not about files, and the button that puts it
 *  right; null while nothing is the matter. */
export function troubleOf(
  agent: string,
  { webhook, waiting }: Pick<WebhookAnswer, "waiting"> & { webhook: Webhook },
  now = Date.now(),
): { title: string; text: string; act: "resume" | "key" | "test" } | null {
  const { name, host, paused, today, failingAt } = webhook;
  switch (paused) {
    case "limit": {
      const often = today > 0 ? `${some(today, "time")} today` : "as many times in a day as you allow";
      return { title: "Calls about files are paused", text: `${agent} was called about files ${often}.${waits(waiting, "when you resume")} Tags still work.`, act: "resume" };
    }
    case "unreachable":
      return { title: "Calls about files are paused", text: `Nothing answered at ${host} for an hour.${waits(waiting, "when you resume")}`, act: "resume" };
    case "key":
      return { title: `${name} refused the key`, text: `${agent} isn’t called until there is a new one.${waits(waiting, "then")}`, act: "key" };
    case null:
      return failingAt === null
        ? null
        : { title: `${name} doesn’t answer`, text: `Nothing has answered at ${host} since ${bareDay(failingAt, now)}. Doklin tries again every five minutes.`, act: "test" };
  }
}

export const TROUBLE_BUTTON = { resume: "Resume", key: "Update key", test: "Send a test" } as const;

/* ---------- A folder ---------- */

export type FolderKind = "added" | "changed" | "removed";
export const FOLDER_KINDS: { kind: FolderKind; label: string; what: string }[] = [
  { kind: "added", label: "Added", what: "Created here, or moved in" },
  { kind: "changed", label: "Changed", what: "Edited or renamed. At most once an hour for each file" },
  { kind: "removed", label: "Removed", what: "Deleted, or moved out" },
];

/** What being called about a folder comes to. */
export const addedLine = (added: number): string =>
  added === 0 ? "No files were added here in the last 30 days." : `${some(added, "file")} ${added === 1 ? "was" : "were"} added here in the last 30 days.`;

/** The one box still ticked of a folder's three, which is not to be
 *  unticked: a folder an agent is called about for nothing is removed. */
export const lastKind = (folder: WebhookFolder): FolderKind | null => {
  const on = FOLDER_KINDS.filter(({ kind }) => folder[kind]);
  return on.length === 1 ? on[0].kind : null;
};

/** How many calls about files a day can be chosen, with the one there is. */
export const mostChoices = (most: number): number[] => [...new Set([10, 30, 50, 100, 200, 500, most])].sort((a, b) => a - b);

/* ---------- Setting it up ---------- */

/** A service as the first step lists it, and the two steps after it. */
export const serviceLabel = (setup: WebhookSetup): string => setup.name || "Another address";
export const readyTitle = (setup: WebhookSetup): string => `Get the ${setup.runs} ready`;
export const pasteTitle = (setup: WebhookSetup): string => `Paste the ${setup.runs}’s address and ${setup.key}`;

/** What a call carries, and what it never does. */
export const SENDS = { what: "What Doklin sends:", text: "what happened, the file’s path and a link, and your own comment when you tag it. Never what a file says." };

/** What is asked before a webhook is removed. */
export const removeText = (agent: string): string =>
  `Doklin forgets the address, the key and the folders, and you can’t tag ${agent} any more. The agent itself stays, and so does what it wrote.`;

/* ---------- Recent calls ---------- */

/** One call in words: what it was about, and what became of it. `note`: the
 *  name of a tag's note, null when it is not here. `folder`: the folder all
 *  its files were in, null when they were in several or it is not here. */
export function callWords(call: WebhookCall, at: { note: string | null; folder: string | null }, now = Date.now()): { title: string; state: string; tone: Tone } {
  const sending = call.state === "trying" && !call.why;
  const state = call.state === "sent" ? "Delivered" : sending ? "Sending" : call.state === "trying" ? "Trying again" : call.why === "key" ? "Key refused" : "Not delivered";
  let title: string;
  if (call.kind === "tag") title = at.note === null ? "Tagged in a note" : `Tagged in ${at.note}`;
  else {
    const parts = FOLDER_KINDS.flatMap(({ kind }) => ((call[kind] ?? 0) > 0 ? [{ kind, n: call[kind]! }] : []));
    const said = parts.map(({ kind, n }, i) => (i === 0 ? `${some(n, "file")} ${kind}` : `${n.toLocaleString()} ${kind}`)).join(", ");
    title = at.folder === null ? said : `${said} in ${at.folder}`;
  }
  return { title, state: `${state} · ${bareDay(call.at, now)}`, tone: call.state === "sent" || sending ? "ok" : "warn" };
}
