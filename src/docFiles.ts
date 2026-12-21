// A document on screen as a backend that hears of files watches it: every
// file it is or can come to have, and what a change to one of them is to the
// document (`Documents.watch`, `Documents.onChange`, src/backend.ts). The
// Mac's backend hears of files from its watcher, the browser's from sync;
// both tell the app through these, so the two say the same of one file.

import type { DocumentChange } from "./backend";
import { metaFileOf, viewFileOf } from "./metaFile";

/** Every file the document at `path` is or can come to have: its own, its
 *  sidecar and its view, there or not. */
export const filesOfDocument = (path: string): string[] => [path, metaFileOf(path), viewFileOf(path)];

/** What `file` changing is to the document at `path`: written, made or
 *  gone. Null when it is none of the document's files. */
export const changeOf = (path: string, file: string): DocumentChange | null => {
  if (file === path) return { path, part: "text" };
  if (file === metaFileOf(path)) return { path, part: "meta" };
  if (file === viewFileOf(path)) return { path, part: "view" };
  return null;
};
