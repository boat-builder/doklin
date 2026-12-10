// A section's manifest under the names its person uses.
//
// A section stores its paths relative to itself: a note in somebody's My
// files is `notes/plan.md` in that space's manifest, and a Library note
// `notes/plan.md` in Library's. On that person's disk, and in every path an
// agent of theirs types, they are `My files/notes/plan.md` and
// `Library/notes/plan.md`. The document API works on the second form
// throughout — its lookups, its refusals and its answers all carry the path
// as typed — so a section's files are handed to it mounted: every path under
// the folder the section is at, translated as it is asked for and never
// copied (`MountedIndex`, documents.ts). A change made under those names is
// taken back to the stored form as it is made (commit.ts).
//
// A shared folder is mounted at the folder it is: `My files/Work/Plans` for
// its owner, `Shared with me/Plans` for the people it is shared with. A
// shared document's section holds that one document, at its own top, so it
// is mounted at the folder the document sits in — and where another thing
// there has its name, it is shown by another (`named`): `Plan (Dave).md` on
// the way out is `Plan.md` again on the way back.
//
// A browser names a section's paths as the section stores them, and mounts
// every one at "" (webCall.ts): "" is the stored form itself.

import { META_SUFFIX } from "../../src/metaFile";

/** Where a section's paths are, as its person names them. */
export type At = {
  mount: string;
  /** A shared document's name as stored, and as shown here. */
  named?: { stored: string; shown: string };
};

const same = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();
const depthOf = (mount: string): number => (mount === "" ? 0 : mount.split("/").length);

/** A file's name as the name its document goes by, and the rest. */
export function splitName(name: string): [string, string] {
  if (name.toLowerCase().endsWith(META_SUFFIX)) return [name.slice(0, -META_SUFFIX.length), name.slice(-META_SUFFIX.length)];
  const dot = name.lastIndexOf(".");
  return dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ""];
}

/** A file's name, said as `to` where it is `from`. */
function renamed(name: string, from: string, to: string): string {
  const [stem, rest] = splitName(name);
  return same(stem, from) ? `${to}${rest}` : name;
}

/** `path` as its person names it. The section itself — `""`, as a share at
 *  its top says it — is the folder the section is at. */
export function shownPath(at: At, path: string): string {
  const said = at.named && path !== "" ? renamed(path, at.named.stored, at.named.shown) : path;
  if (at.mount === "") return said;
  return said === "" ? at.mount : `${at.mount}/${said}`;
}

/** `path` as the section stores it, or null when it is not under the folder
 *  the section is at. `self`: whether that folder itself is a path here. */
export function storedPath(at: At, path: string, self: boolean): string | null {
  const segs = path.split("/");
  const depth = depthOf(at.mount);
  if (!same(segs.slice(0, depth).join("/"), at.mount)) return null;
  if (segs.length === depth) return self ? "" : null;
  const rest = segs.slice(depth).join("/");
  return at.named ? renamed(rest, at.named.shown, at.named.stored) : rest;
}

