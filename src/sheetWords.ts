// What a sheet is called and what is said of it, wherever its bar is drawn:
// the Mac's and the browser's (SheetBar.tsx, the tab strip) and an iPad's
// (ios-editor/sheet.ts, which sends the app these words).

import type { SheetFacts, SheetSummary } from "./tableSheet";

/** What a sheet's tab and its bar call it: the heading its table is under. */
export const sheetLabel = (sheet: Pick<SheetFacts, "heading">): string => sheet.heading || "Table";

const count = (n: number, one: string) => `${n.toLocaleString("en-US")} ${one}${n === 1 ? "" : "s"}`;

/** "40 rows · 12 columns": the rows under the header. */
export const sheetSize = (sheet: Pick<SheetFacts, "rows" | "columns">): string =>
  `${count(sheet.rows, "row")} · ${count(sheet.columns, "column")}`;

const number = (n: number) => n.toLocaleString("en-US", { maximumFractionDigits: 2 });

/** "Count 6 · Sum 17 · Average 2.83": the cells that hold something, and
 *  what the numbers among them come to. */
export const summaryText = (summary: SheetSummary): string =>
  `Count ${number(summary.count)}${summary.numbers > 0 ? ` · Sum ${number(summary.sum)} · Average ${number(summary.average)}` : ""}`;
