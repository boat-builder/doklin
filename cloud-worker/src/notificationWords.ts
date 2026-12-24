// A notification as a sentence. Imports nothing of the runtime: the browser
// version words its list with this (src/web/workspace.ts), and the worker a
// phone's banner (push.ts). The engine words the apps' the same way (`named`,
// engine/src/cloud/engine.rs): change both. A mention on a Drive file
// ("Sherin mentioned you on logo.svg"), and a person tag of one ("Sherin
// made you Owner of “logo.svg”"), are worded here, in the push, by the
// engine and by the browser's list (`onFile`): change all.

import type { Notification, NotificationKind } from "./wire";

type Trouble = NonNullable<Notification["trouble"]>;

/**
 * What one says. `by` is who did it, in words. `name` is what it is about —
 * the share, the private library, or the document somebody was mentioned
 * in, put in a person tag of or answered in by their agent — or null where that cannot be named: a
 * document that is not held says its `section` instead, when that can be.
 * `library` says what was shared is a private library, which a person is
 * added to; one left with nobody (`unowned`) says who was removed last.
 * `tag` is a `tagged` one's tag. `onFile`: a mention in a comment on a
 * Drive file, or a person tag of one (its `file` a `d-` id), whose `name`
 * is the file's.
 */
export function notificationText(
  kind: Exclude<NotificationKind, "integration" | "webhook">,
  by: string,
  name: string | null,
  section: string | null,
  library: boolean,
  tag: string | null = null,
  onFile = false,
): string {
  if (kind === "unowned") {
    return name === null
      ? `A private library has nobody in it now: ${by} was removed`
      : `“${name}” has nobody in it now: ${by} was removed`;
  }
  if (kind === "shared") {
    if (name === null) return `${by} shared something with you`;
    return library ? `${by} added you to “${name}”` : `${by} shared “${name}” with you`;
  }
  if (kind === "tagged") {
    // The worker always gives one its tag.
    const made = tag === null ? "named you on" : `made you ${tag} of`;
    if (name !== null) return `${by} ${made} “${name}”`;
    const what = onFile ? "a file" : "a document";
    return section === null ? `${by} ${made} ${what}` : `${by} ${made} ${what} in ${section}`;
  }
  if (kind === "answered") {
    if (name !== null) return `${by} answered you in “${name}”`;
    return section === null ? `${by} answered you in a document` : `${by} answered you in a document in ${section}`;
  }
  if (onFile) {
    if (name !== null) return `${by} mentioned you on ${name}`;
    return section === null ? `${by} mentioned you on a file` : `${by} mentioned you on a file in ${section}`;
  }
  if (name !== null) return `${by} mentioned you in “${name}”`;
  return section === null ? `${by} mentioned you in a document` : `${by} mentioned you in a document in ${section}`;
}

/** What an `integration` one says: why what `service` brings in stopped
 *  arriving, and what its reader does about it. Null: it is settled since. */
export function integrationText(service: string, trouble: Trouble | null): string {
  switch (trouble) {
    case "key":
      return `${service} no longer accepts your API key, so nothing new arrives. Paste a new key`;
    case "signin":
      return `${service} signed you out, so nothing new arrives. Sign in again`;
    case "down":
      return `${service} hasn't answered for a day, so nothing new arrives. Doklin keeps trying`;
    case "folder":
      return `The folder ${service} puts your notes in can't be opened. Choose another one`;
    case "full":
      return `The folder ${service} puts your notes in is full. Choose another one`;
    default:
      return `${service} stopped bringing in your notes for a while`;
  }
}

/** What a `webhook` one says: why `agent`, its reader's own, is not called,
 *  or not about all it was. Null: a reason this does not know. */
export function webhookText(agent: string, trouble: Trouble | null): string {
  switch (trouble) {
    case "limit":
      return `Calls to ${agent} about files are paused: there were as many today as you allow`;
    case "unreachable":
      return `${agent} can't be reached, so calls to it about files are paused`;
    case "key":
      return `The key for ${agent} was refused, so calls to it are paused. Paste a new one`;
    case "folder":
      return `You can't open a folder ${agent} is called about any more. Choose another one`;
    default:
      return `Calls to ${agent} are paused`;
  }
}
