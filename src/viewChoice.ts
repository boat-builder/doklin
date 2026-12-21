// Which notes this device shows plain though they have a custom view
// (docs/views.md): each person's choice on each device, never synced. A
// note is shown in its view until it is switched to plain here, and a note
// renamed or moved is shown in its view again.

const KEY = "doklin:notes-shown-plain";

/** The notes shown plain on this device, by path. */
export function readShownPlain(): ReadonlySet<string> {
  try {
    const stored = JSON.parse(localStorage.getItem(KEY) ?? "[]") as unknown;
    return new Set(Array.isArray(stored) ? stored.filter((p): p is string => typeof p === "string") : []);
  } catch {
    return new Set();
  }
}

/** `shown` with the note at `path` shown plain (or in its view), kept on
 *  this device. */
export function choosePlain(shown: ReadonlySet<string>, path: string, plain: boolean): ReadonlySet<string> {
  if (shown.has(path) === plain) return shown;
  const next = new Set(shown);
  if (plain) next.add(path);
  else next.delete(path);
  try {
    localStorage.setItem(KEY, JSON.stringify([...next]));
  } catch {
    // Kept for as long as the window is open.
  }
  return next;
}
