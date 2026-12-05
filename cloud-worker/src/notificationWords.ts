// A notification as a sentence. Imports nothing of the runtime: the browser
// version words its list with this (src/web/workspace.ts), and the worker a
// phone's banner (push.ts). The engine words the apps' the same way (`named`,
// engine/src/cloud/engine.rs): change both.

import type { NotificationKind } from "./wire";

/**
 * What one says. `by` is who did it, in words. `name` is what it is about —
 * the share, or the document somebody was mentioned in — or null where that
 * cannot be named: a document that is not held says its `section` instead,
 * when that can be.
 */
export function notificationText(kind: NotificationKind, by: string, name: string | null, section: string | null): string {
  if (kind === "shared") return name === null ? `${by} shared something with you` : `${by} shared “${name}” with you`;
  if (name !== null) return `${by} mentioned you in “${name}”`;
  return section === null ? `${by} mentioned you in a document` : `${by} mentioned you in a document in ${section}`;
}
