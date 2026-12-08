// The app's record of tables open as sheets. The editor's side of a sheet
// is tableSheet.ts; this is what App.tsx, the tab strip and a sheet's bar
// keep and read.
//
// A sheet is one of a note's tables shown in a tab of its own. Its tab
// stands right after its note's in the strip, but it is not a tab of the
// document machinery (tabs.ts): nothing is loaded, watched or saved for
// it, and the active tab stays the note's. What a sheet is, is a view: each
// editor on screen shows its note, or one of that note's sheets.
//
// Nothing here is stored: a window comes back with its notes, and no
// sheets. The one thing kept, on the device, is whether sheets wrap.

import { useSyncExternalStore } from "react";
import type { SheetTools } from "./sheetTools";
import type { SheetFacts, SheetSummary, SheetTable } from "./tableSheet";

export type Sheet = {
  id: string;
  /** The tab of the note the table is in. */
  tabId: string;
  /** What the table is recognised by, as the note's editor last said. */
  table: SheetTable;
  /** The heading the table is under, "" for none: the tab's name. Kept
   *  from when the table was last found. */
  heading: string;
  /** Whether the note still holds the table, and its size when it does. */
  found: boolean;
  rows: number;
  columns: number;
};

/* ---------- Which view an editor shows ----------
   An editor is known by the key its note's scroll is kept under: its tab's
   id, or `mirror:<tab id>` for the read-only second view of the note in a
   split. Each shows the note, or the sheet named here for its key. Keyed
   by the note and not by the side of the split, so a view goes where its
   note goes when panes trade places or roles. */

export type SheetsShown = Readonly<Record<string, string>>;

const MIRROR = "mirror:";

/** The key of a note's second, read-only view in a split. */
export const mirrorKey = (tabId: string): string => `${MIRROR}${tabId}`;

/** The tab whose note an editor shows. */
export const tabOfKey = (noteKey: string): string => (noteKey.startsWith(MIRROR) ? noteKey.slice(MIRROR.length) : noteKey);

/** The sheet the editor known by `noteKey` shows; null for the note. A
 *  sheet of another note, or one that is closed, is not shown. */
export function sheetShownAt(sheets: readonly Sheet[], shown: SheetsShown, noteKey: string): Sheet | null {
  const id = shown[noteKey];
  if (!id) return null;
  const tabId = tabOfKey(noteKey);
  return sheets.find((sheet) => sheet.id === id && sheet.tabId === tabId) ?? null;
}

/** `shown` with the editor known by `noteKey` on `sheetId`, or on its note. */
export function withShown(shown: SheetsShown, noteKey: string, sheetId: string | null): SheetsShown {
  if ((shown[noteKey] ?? null) === sheetId) return shown;
  const next = { ...shown };
  if (sheetId) next[noteKey] = sheetId;
  else delete next[noteKey];
  return next;
}

/** Where a sheet's scroll is kept: each editor's own, as a note's is. */
export const sheetScrollKey = (noteKey: string, sheetId: string): string =>
  `${noteKey.startsWith(MIRROR) ? MIRROR : ""}sheet:${sheetId}`;

/* ---------- What the editor says of them ---------- */

/** The sheets with what an editor found of them taken in; the same list
 *  when nothing is new. A table that is gone keeps the name it had. */
export function withFacts(sheets: Sheet[], facts: readonly SheetFacts[]): Sheet[] {
  let changed = false;
  const next = sheets.map((sheet) => {
    const said = facts.find((f) => f.id === sheet.id);
    if (!said) return sheet;
    const now: Sheet = said.found
      ? { ...sheet, found: true, table: said.table, heading: said.heading, rows: said.rows, columns: said.columns }
      : { ...sheet, found: false };
    const same =
      now.found === sheet.found &&
      now.heading === sheet.heading &&
      now.rows === sheet.rows &&
      now.columns === sheet.columns &&
      now.table.signature === sheet.table.signature &&
      now.table.nth === sheet.table.nth;
    if (same) return sheet;
    changed = true;
    return now;
  });
  return changed ? next : sheets;
}

/* ---------- The selected cells' summary ----------
   Said by an editor on every change of its selection, and read by that
   editor's bar alone: kept beside the app's state, so dragging across
   cells draws the bar again and nothing else. */

const summaries = new Map<string, SheetSummary>();
const listeners = new Set<() => void>();

export function setSheetSummary(noteKey: string, summary: SheetSummary | null): void {
  const was = summaries.get(noteKey) ?? null;
  if (
    was === summary ||
    (was && summary && was.count === summary.count && was.numbers === summary.numbers && was.sum === summary.sum)
  ) {
    return;
  }
  if (summary) summaries.set(noteKey, summary);
  else summaries.delete(noteKey);
  for (const listener of listeners) listener();
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};

/** The summary the editor known by `noteKey` last gave; null when it has
 *  not several cells selected. */
export const useSheetSummary = (noteKey: string): SheetSummary | null =>
  useSyncExternalStore(subscribe, () => summaries.get(noteKey) ?? null);

/* ---------- The tools of the sheet shown ----------
   What a sheet's bar shows of its table (sheetTools.ts: the colour of what
   is selected, the stripes, what is frozen, the comments): said by an
   editor whenever that changes, and read by that editor's bar alone, as
   the summary is. */

const tools = new Map<string, SheetTools>();

export function setSheetTools(noteKey: string, said: SheetTools | null): void {
  if ((tools.get(noteKey) ?? null) === said) return;
  if (said) tools.set(noteKey, said);
  else tools.delete(noteKey);
  for (const listener of listeners) listener();
}

/** The tools the editor known by `noteKey` last said; null while it shows
 *  its note. */
export const useSheetTools = (noteKey: string): SheetTools | null =>
  useSyncExternalStore(subscribe, () => tools.get(noteKey) ?? null);

/* ---------- Wrap ---------- */

const WRAP_STORAGE_KEY = "doklin:sheet-wrap";

/** Whether sheets show all a cell holds on as many lines as it takes: one
 *  choice for every sheet on this device, and nothing of the note's. */
export function readStoredSheetWrap(): boolean {
  try {
    return localStorage.getItem(WRAP_STORAGE_KEY) === "1";
  } catch {
    return false;
  }
}

export function writeStoredSheetWrap(wrap: boolean): void {
  try {
    localStorage.setItem(WRAP_STORAGE_KEY, wrap ? "1" : "0");
  } catch {
    // ignore
  }
}
