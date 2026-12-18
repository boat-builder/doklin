// A notification as a sentence. Imports nothing of the runtime: the browser
// version words its list with this (src/web/workspace.ts), and the worker a
// phone's banner (push.ts). The engine words the apps' the same way (`named`,
// engine/src/cloud/engine.rs): change both. A mention on a Drive file
// ("Sherin mentioned you on logo.svg") is worded here and in the push; the
// apps' lists word it from phase 16 of the Drive (docs/drive-plan.md).

import type { NotificationKind } from "./wire";

/**
 * What one says. `by` is who did it, in words. `name` is what it is about —
 * the share, the private library, or the document somebody was mentioned
 * in — or null where that cannot be named: a document that is not held says
 * its `section` instead, when that can be. `library` says what was shared is
 * a private library, which a person is added to; one left with nobody
 * (`unowned`) says who was removed last. `onFile`: a mention in a comment on
 * a Drive file (its `file` a `d-` id), whose `name` is the file's.
 */
export function notificationText(
  kind: NotificationKind,
  by: string,
  name: string | null,
  section: string | null,
  library: boolean,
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
  if (onFile) {
    if (name !== null) return `${by} mentioned you on ${name}`;
    return section === null ? `${by} mentioned you on a file` : `${by} mentioned you on a file in ${section}`;
  }
  if (name !== null) return `${by} mentioned you in “${name}”`;
  return section === null ? `${by} mentioned you in a document` : `${by} mentioned you in a document in ${section}`;
}
