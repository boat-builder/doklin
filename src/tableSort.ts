// The order a column's text puts a table's rows in (tableCommands.ts).
//
// A column is read as numbers when every cell that holds something is one,
// as dates when every one is a date, and as words otherwise: one reading
// for the whole column, so no two cells are ever compared two ways. Words
// are compared as a person would ("Task 9" before "Task 10", case and
// accents aside). Empty cells go last either way round, as a spreadsheet
// puts them, and rows that compare equal keep the order they were in.
//
// A number may have a sign, a currency sign, commas between its thousands
// and a percent sign. A date is one the app writes ("November 28, 2026") or
// reads (src/docDates.ts): a month's name with a day on either side, the day
// first in numbers (`dd/mm`, `dd-mm`, with or without a year), or
// `yyyy-mm-dd`. A date with no year is this year's.
//
// Pure, so it is tested without an editor (verify-harness/table-sort.test.mjs).

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const MONTH_NAMES = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];

const NUMBER = /^([-+−])?[$€£¥₹]?([-+−])?(\d{1,3}(?:,\d{3})+|\d+)(\.\d+)?\s?%?$/;

function numberOf(text: string): number | null {
  const found = NUMBER.exec(text);
  if (!found) return null;
  const value = Number(found[3].replace(/,/g, "") + (found[4] ?? ""));
  const sign = found[1] ?? found[2];
  return sign === "-" || sign === "−" ? -value : value;
}

/** The month a name means, counted from 1; 0 for anything else. */
function monthNamed(word: string): number {
  const w = word.toLowerCase();
  return (w.length === 3 ? MONTHS.indexOf(w) : MONTH_NAMES.indexOf(w)) + 1;
}

/** A day as one number that orders it; null when there is no such day. */
function day(year: number, month: number, date: number): number | null {
  if (month < 1 || month > 12 || date < 1 || date > new Date(year, month, 0).getDate()) return null;
  return Date.UTC(year, month - 1, date);
}

const fullYear = (written: string | undefined, thisYear: number): number =>
  written === undefined ? thisYear : written.length === 2 ? 2000 + Number(written) : Number(written);

function dateOf(text: string, thisYear: number): number | null {
  const iso = /^(\d{4})-(\d{1,2})-(\d{1,2})(?:[T ].*)?$/.exec(text);
  if (iso) return day(Number(iso[1]), Number(iso[2]), Number(iso[3]));
  const named = /^([a-z]+)\.? (\d{1,2})(?:st|nd|rd|th)?(?:,? (\d{4}))?$/i.exec(text);
  if (named) return day(fullYear(named[3], thisYear), monthNamed(named[1]), Number(named[2]));
  const dayFirst = /^(\d{1,2})(?:st|nd|rd|th)? ([a-z]+)\.?(?:,? (\d{4}))?$/i.exec(text);
  if (dayFirst) return day(fullYear(dayFirst[3], thisYear), monthNamed(dayFirst[2]), Number(dayFirst[1]));
  const numbers = /^(\d{1,2})([/-])(\d{1,2})(?:\2(\d{2}|\d{4}))?$/.exec(text);
  if (numbers) return day(fullYear(numbers[4], thisYear), Number(numbers[3]), Number(numbers[1]));
  return null;
}

/** What every cell with something in it is read as, when all of them can
 *  be; null when one cannot. */
function readAll(texts: string[], read: (text: string) => number | null): (number | null)[] | null {
  const values: (number | null)[] = [];
  for (const text of texts) {
    const value = text === "" ? null : read(text);
    if (text !== "" && value === null) return null;
    values.push(value);
  }
  return values;
}

const words = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });

/** The rows' new order for a column holding `texts`, top to bottom: each
 *  entry is where that row is now. */
export function sortOrder(texts: string[], descending: boolean, thisYear: number): number[] {
  const cells = texts.map((text) => text.replace(/\s+/g, " ").trim());
  const values = readAll(cells, numberOf) ?? readAll(cells, (text) => dateOf(text, thisYear));
  const compare = values
    ? (a: number, b: number) => (values[a] as number) - (values[b] as number)
    : (a: number, b: number) => words.compare(cells[a], cells[b]);
  const direction = descending ? -1 : 1;
  return cells
    .map((_, row) => row)
    .sort((a, b) => {
      if (cells[a] === "" || cells[b] === "") return Number(cells[a] === "") - Number(cells[b] === "") || a - b;
      return direction * compare(a, b) || a - b;
    });
}
