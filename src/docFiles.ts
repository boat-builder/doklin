// A document on screen as a backend that hears of files watches it: every
// file it is or can come to have, and what a change to one of them is to the
// document (`Documents.watch`, `Documents.onChange`, src/backend.ts). The
// Mac's backend hears of files from its watcher, the browser's from sync;
// both tell the app through these, so the two say the same of one file.

import type { DocumentChange } from "./backend";
import { HTML_EXT_RE, MD_EXT_RE, htmlSiblingOf, mdSiblingOf, metaFileOf, viewFileOf } from "./metaFile";

/** Every file the document at `path` is or can come to have: its own, its
 *  sidecar, its view, and the other half of a pair (the rendition beside a
 *  note, the note beside a page), there or not. */
export const filesOfDocument = (path: string): string[] => {
  const files = [path, metaFileOf(path), viewFileOf(path)];
  if (MD_EXT_RE.test(path)) files.push(htmlSiblingOf(path));
  else if (HTML_EXT_RE.test(path)) files.push(mdSiblingOf(path));
  return files;
};

/** What `file` changing is to the document at `path`: written or made
 *  (`present`), or gone. Null when it is none of the document's files, or a
 *  note going from beside a page, which leaves the page as it was. */
export const changeOf = (path: string, file: string, present: boolean): DocumentChange | null => {
  if (file === path) return { path, part: "text" };
  if (file === metaFileOf(path)) return { path, part: "meta" };
  if (file === viewFileOf(path)) return { path, part: "view" };
  if (MD_EXT_RE.test(path) && file === htmlSiblingOf(path)) {
    return { path, part: "rendition", rendition: present ? file : null };
  }
  if (HTML_EXT_RE.test(path) && file === mdSiblingOf(path) && present) return { path, part: "note", note: file };
  return null;
};
