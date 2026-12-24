// What Granola calls its meetings and folders, the same however it is
// reached (granolaMcp.ts, granolaApi.ts).

import { oneLineOf } from "./outsideText";
import { textOf } from "./said";

const MEETING_RE = /^(?:not_[A-Za-z0-9]{8,64}|[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$/;
/** Whether `id` is a meeting's. An event still to come has one too
 *  (`evt_…`), and is no meeting yet. */
export const isMeeting = (id: string): boolean => MEETING_RE.test(id);

/** Where a meeting is in Granola. */
export const addressOf = (id: string): string => `https://notes.granola.ai/d/${id}`;

const FOLDER_RE = /^(?:fol_[A-Za-z0-9]{4,64}|[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$/;
/** Whether `id` can be a folder's there. */
export const isFolder = (id: string): boolean => FOLDER_RE.test(id);

/** A folder as Granola lists it: the one it is in, and what else is known
 *  of whose it is, in words. */
export type FolderSaid = { id: unknown; name: unknown; parent: unknown; whose: unknown };

/** The folders as they are offered to choose. Granola lets two have one name:
 *  those also say what tells them apart, the folder each is in or whose it
 *  is. */
export function foldersOf(said: readonly FolderSaid[]): { id: string; name: string }[] {
  const words = (v: unknown, most: number): string => oneLineOf(textOf(v)).slice(0, most);
  const there = said.map((one) => ({ ...one, id: textOf(one.id), name: words(one.name, 120) || "Untitled folder" })).filter((one) => isFolder(one.id));
  const same = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();
  return there.map(({ id, name, parent, whose }) => {
    if (!there.some((other) => other.id !== id && same(other.name, name))) return { id, name };
    const above = there.find((other) => other.id === textOf(parent));
    const more = above ? `in ${above.name}` : words(whose, 60);
    return { id, name: more === "" ? name : `${name} (${more})` };
  });
}
