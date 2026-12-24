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

/** A folder as it is offered to choose, or none for what is no folder. */
export function folderOf(id: unknown, name: unknown): { id: string; name: string }[] {
  const [its, called] = [textOf(id), oneLineOf(textOf(name)).slice(0, 200)];
  return isFolder(its) ? [{ id: its, name: called || "Untitled folder" }] : [];
}
