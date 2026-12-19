// The Drive's marks as paths, 16 by 16, drawn in lines: what DriveIcons.tsx
// draws, and what a Drive link's chip in a note is marked with
// (driveLinkChip.ts), which is no React.

import type { DriveKind } from "./drive";

export const DRIVE_ICON_PATHS = {
  file: "M4 2h5l3 3v9H4z M9 2v3h3",
  drive: "M2.5 4h11v8h-11z M2.5 9.5h11 M11 11h.5",
  folder: "M2 4.5h4l1.5 1.5H14v6.5H2z",
  image: "M2.5 3.5h11v9h-11z M2.5 10l3-3 3 3 2-2 3 3",
  up: "M8 11V3 M5 6l3-3 3 3 M3 13h10",
  down: "M8 3v8 M5 8l3 3 3-3 M3 13h10",
  people:
    "M6 7a2 2 0 100-4 2 2 0 000 4z M2.5 13c0-2 1.5-3.5 3.5-3.5s3.5 1.5 3.5 3.5 M11 7.2a1.8 1.8 0 000-3.6 M11.5 9.6c1.3.4 2 1.7 2 3.4",
  trash: "M3 4.5h10 M6 4.5V3h4v1.5 M4.5 4.5l.5 8.5h6l.5-8.5",
  grid: "M3 3h4v4H3z M9 3h4v4H9z M3 9h4v4H3z M9 9h4v4H9z",
  list: "M3 4h10 M3 8h10 M3 12h10",
  lock: "M4 7.5h8v6H4z M5.5 7.5V5.5a2.5 2.5 0 015 0v2",
  chev: "M6 4l4 4-4 4",
  x: "M4 4l8 8 M12 4l-8 8",
  me: "M8 8a2.5 2.5 0 100-5 2.5 2.5 0 000 5z M3 13.5c0-2.5 2-4 5-4s5 1.5 5 4",
  lib: "M3.5 3v10 M6.5 3v10 M9.5 3.5l3 9.5",
  refresh: "M13 8a5 5 0 11-1.5-3.5 M13 3v2.5h-2.5",
  video: "M2.5 4h8v8h-8z M10.5 7l3-2v6l-3-2",
  audio: "M6 11.5V3.5l6-1v8 M6 11.5a1.75 1.75 0 11-3.5 0 1.75 1.75 0 013.5 0z M12 10.5a1.75 1.75 0 11-3.5 0 1.75 1.75 0 013.5 0z",
  text: "M4 2h5l3 3v9H4z M9 2v3h3 M6 8h4 M6 10.5h4",
  sheet: "M2.5 3.5h11v9h-11z M2.5 6.5h11 M2.5 9.5h11 M6.5 3.5v9",
  slides: "M2.5 3.5h11v7h-11z M8 10.5v3 M5.5 13.5h5",
  archive: "M3 3h10v3H3z M4 6v7h8V6 M6.5 8.5h3",
  font: "M4 13L8 3l4 10 M5.5 9.5h5",
  design: "M3 13l1-4 7-7 3 3-7 7z M9.5 3.5l3 3",
  vector: "M3.5 12.5c0-5 4-9 9-9 M2.5 11.5h2v2h-2z M11.5 2.5h2v2h-2z",
  play: "M5.5 3.5v9l7-4.5z",
  pause: "M5.5 3.5v9 M10.5 3.5v9",
  check: "M3.5 8.5l3 3 6-7",
  link: "M6.6 9.4l2.8-2.8 M7.2 4.6l.9-.9a2.6 2.6 0 013.7 3.7l-.9.9 M8.8 11.4l-.9.9a2.6 2.6 0 01-3.7-3.7l.9-.9",
  doc: "M4 2h5l3 3v9H4z M9 2v3h3 M6 8.5h4 M6 11h2.5",
  expand: "M9.5 3H13v3.5 M13 3L9 7 M6.5 13H3V9.5 M3 13l4-4",
  full: "M3 6V3h3 M10 3h3v3 M13 10v3h-3 M6 13H3v-3",
  sound: "M2.5 6h2.5l3.5-3v10L5 10H2.5z M11 5.5a3.5 3.5 0 010 5",
  muted: "M2.5 6h2.5l3.5-3v10L5 10H2.5z M11 6l3 4 M14 6l-3 4",
  back: "M10 4L6 8l4 4",
  search: "M7 11.5a4.5 4.5 0 100-9 4.5 4.5 0 000 9z M10.5 10.5L14 14",
  caret: "M4 6l4 4 4-4",
  // A kind's mark in a note (*Files in notes*): where one differs from the
  // Drive's own above.
  noteVector: "M3.5 11C3.5 7 7 3.5 11 3.5 M2 11h3v3H2z M11 2h3v3h-3z",
  notePdf: "M4 2h5l3 3v9H4z M9 2v3h3 M6 8.5h4 M6 11h4",
  noteVideo: "M2.5 4h11v8h-11z M6.8 6.2v3.6l3-1.8z",
  noteAudio: "M3 6.5v3 M5.5 4.5v7 M8 3v10 M10.5 5.5v5 M13 7v2",
  noteDesign: "M8 2.5l5.5 3-5.5 3-5.5-3z M2.5 8.5l5.5 3 5.5-3 M2.5 11l5.5 3 5.5-3",
  noteText: "M3 4h10 M3 7h10 M3 10h10 M3 13h6",
  noteSlides: "M2.5 3.5h11v7h-11z M8 10.5v2.5 M5.5 13.5h5",
  noteArchive: "M2.5 3.5h11v3h-11z M3.5 6.5v6.5h9V6.5 M6.5 9h3",
} as const;

export type DriveIconName = keyof typeof DRIVE_ICON_PATHS;

/** The icon a kind is shown by (the kind is the worker's, rule 8). */
const KIND_ICON: Record<DriveKind, DriveIconName> = {
  image: "image",
  vector: "vector",
  pdf: "text",
  video: "video",
  audio: "audio",
  design: "design",
  text: "text",
  sheet: "sheet",
  slides: "slides",
  archive: "archive",
  font: "font",
  file: "file",
};

export const kindIcon = (kind: DriveKind): DriveIconName => KIND_ICON[kind] ?? "file";

/** The icon a kind is shown by in a note: its chip, its block's tile, the
 *  picker's rows (docs/drive-plan.md, *Files in notes*). One per kind. */
const NOTE_KIND_ICON: Record<DriveKind, DriveIconName> = {
  image: "image",
  vector: "noteVector",
  pdf: "notePdf",
  video: "noteVideo",
  audio: "noteAudio",
  design: "noteDesign",
  text: "noteText",
  sheet: "sheet",
  slides: "noteSlides",
  archive: "noteArchive",
  font: "font",
  file: "file",
};

export const noteKindIcon = (kind: DriveKind): DriveIconName => NOTE_KIND_ICON[kind] ?? "file";
