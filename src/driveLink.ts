// A Drive file's *Copy link* as the app's Drive uses it (docs/drive-plan.md,
// *Links*): a document's link with the file's id, and `&v=<n>` when it pins
// a version. The `d-` prefix is what sends every reader of a link to the
// Drive. The address, its keys and its one grammar are src/pageLink.ts's
// (engine/src/cloud/link.rs's, which its tests hold that file to): read and
// written here through that module, never retyped. Pure string work.

import { driveDestinationOf, driveDestinationUrl, type DriveDestination } from "./pageLink";

/** What a Drive link names inside its workspace: the section it says ("" for
 *  Library; the file is looked for in every section, this one first), the
 *  file's id, and the version it pins (null: the newest). The engine's
 *  `DriveLinkTarget` (engine/src/cloud/status.rs) and `CloudLinkTarget`'s
 *  `drive` (src/cloud.ts): change all three. */
export type DriveTarget = { space: string; file: string; version: number | null };

/** The link to a Drive file of the workspace `workspace` on `domain`: what
 *  a browser copies, as the engine makes a Mac's (`cloud_drive_copy_link`). */
export function driveLinkUrl(link: DriveDestination): string {
  return driveDestinationUrl({ ...link, domain: link.domain.trim().toLowerCase() });
}

/** A Drive link's target; null for any other address, a document's link
 *  among them. */
export function driveTargetOf(url: string): DriveTarget | null {
  const link = driveDestinationOf(url);
  return link ? { space: link.space, file: link.file, version: link.version } : null;
}

/** A Drive link's target when it is of the workspace `home` (its domain and
 *  its id); null for any other. */
export function driveTargetIn(url: string, home: { domain: string; workspace: string } | null): DriveTarget | null {
  if (home === null) return null;
  const link = driveDestinationOf(url);
  if (link === null || link.domain !== home.domain.trim().toLowerCase() || link.workspace !== home.workspace) return null;
  return { space: link.space, file: link.file, version: link.version };
}
