// What a view's `values` rule reads (docs/views.md, *Drawing a view*): a
// table cell's or a list item's number, its short text, and the largest,
// smallest and sum of the numbers in its column or list. Pure: the editor
// and the worker's pages read values with it, so they draw the same.

/** The most characters a cell's words may have to be its `data-value`. */
export const VALUE_MAX_CHARS = 32;

/** A cell or an item as a view reads it: its number (`--n`) and its short
 *  text (`data-value`), each null when it has none. */
export type ViewValue = { n: number | null; value: string | null };

// A number as people write one in a table: a sign, a currency sign, digits
// (grouped by commas in threes, or not), a decimal part, a percent sign.
const NUMBER = /^([+\-\u2212])?([$€£¥₹])?\s?(\d{1,3}(?:,\d{3})+|\d+)?(\.\d+)?(%)?$/;

/** What `words` (a cell's or an item's words, as shown) read as. */
export function viewValue(words: string): ViewValue {
  const text = words.replace(/\s+/g, " ").trim();
  const m = NUMBER.exec(text);
  let n: number | null = null;
  if (m && (m[3] !== undefined || m[4] !== undefined)) {
    const digits = `${m[3] ?? "0"}${m[4] ?? ""}`.replace(/,/g, "");
    const value = Number(digits);
    if (Number.isFinite(value)) n = m[1] === "-" || m[1] === "\u2212" ? -value : value;
  }
  return { n, value: text !== "" && text.length <= VALUE_MAX_CHARS ? text : null };
}

/** The numbers of one column or list: what each numeric cell also gets as
 *  `--max`, `--min` and `--sum`. Null when none is a number. */
export function valueSpan(values: readonly ViewValue[]): { max: number; min: number; sum: number } | null {
  let max = -Infinity;
  let min = Infinity;
  let sum = 0;
  let any = false;
  for (const { n } of values) {
    if (n === null) continue;
    any = true;
    if (n > max) max = n;
    if (n < min) min = n;
    sum += n;
  }
  return any ? { max, min, sum } : null;
}
