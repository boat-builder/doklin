// Unit tests for the order a column's text puts a table's rows in
// (src/tableSort.ts): numbers, dates and words, empty cells, ties. Run:
//
//   node verify-harness/table-sort.test.mjs
//
// (Compiles the module through vite, as people.test.mjs does.)
import { build } from "vite";
import { fileURLToPath } from "node:url";
import path from "node:path";
import assert from "node:assert";

const repoRoot = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const out = await build({
  configFile: false,
  logLevel: "warn",
  build: { write: false, target: "es2022", lib: { entry: path.join(repoRoot, "src/tableSort.ts"), formats: ["es"], fileName: "m" } },
});
const chunk = (Array.isArray(out) ? out[0] : out).output.find((o) => o.type === "chunk");
const { sortOrder } = await import(`data:text/javascript,${encodeURIComponent(chunk.code)}`);

let passed = 0;
// The texts in the order sorting puts them, A to Z unless `down`.
const sorted = (texts, down = false) => sortOrder(texts, down, 2026).map((from) => texts[from]);
const check = (name, got, want) => {
  assert.deepStrictEqual(got, want, name);
  passed++;
};

// Numbers: by value, whatever they are written with.
check("whole numbers", sorted(["10", "9", "100", "1"]), ["1", "9", "10", "100"]);
check("numbers, largest first", sorted(["10", "9", "100", "1"], true), ["100", "10", "9", "1"]);
check("thousands, decimals and signs", sorted(["1,200", "900.5", "-3", "+4"]), ["-3", "+4", "900.5", "1,200"]);
check("money and percent", sorted(["$12", "$1,000", "$7.50"]), ["$7.50", "$12", "$1,000"]);
check("percentages", sorted(["50%", "5%", "100 %"]), ["5%", "50%", "100 %"]);
check("a minus sign that is not a hyphen", sorted(["2", "−5", "0"]), ["−5", "0", "2"]);

// Dates: by day, however each is written.
check("dates as the app writes them", sorted(["December 5, 2026", "November 28, 2026", "January 2, 2027"]), [
  "November 28, 2026",
  "December 5, 2026",
  "January 2, 2027",
]);
check("a day and a short month", sorted(["12 Dec", "5 Dec", "19 Dec", "15 Dec"]), ["5 Dec", "12 Dec", "15 Dec", "19 Dec"]);
check("a short month and a day, latest first", sorted(["Dec 5", "Nov 30", "Dec 19"], true), ["Dec 19", "Dec 5", "Nov 30"]);
check("no year is this year", sorted(["1 Feb 2027", "3 Mar", "2 Jan 2026"]), ["2 Jan 2026", "3 Mar", "1 Feb 2027"]);
check("year first", sorted(["2026-12-05", "2026-02-11", "2025-12-31"]), ["2025-12-31", "2026-02-11", "2026-12-05"]);
check("the day first in numbers", sorted(["5/12/2026", "10/11/2026", "1/1/27"]), ["10/11/2026", "5/12/2026", "1/1/27"]);
check("ordinals and whole month names", sorted(["3rd March 2026", "21st February 2026"]), ["21st February 2026", "3rd March 2026"]);

// Words: as a person reads them.
check("case and accents aside", sorted(["banana", "Apple", "cherry", "Écru"]), ["Apple", "banana", "cherry", "Écru"]);
check("numbers inside words", sorted(["Task 10", "Task 9", "Task 1"]), ["Task 1", "Task 9", "Task 10"]);
check("words, Z to A", sorted(["Done", "At risk", "In review"], true), ["In review", "Done", "At risk"]);

// One reading for the whole column.
check("a number among words is a word", sorted(["10", "9", "n/a"]), ["9", "10", "n/a"]);
check("a day that does not exist is a word", sorted(["31 Feb", "1 Feb"]), ["1 Feb", "31 Feb"]);

// Empty cells last, either way round; equal rows keep their order.
check("empty cells last", sorted(["b", "", "a", " "]), ["a", "b", "", " "]);
check("empty cells last, Z to A", sorted(["b", "", "a"], true), ["b", "a", ""]);
check("empty cells among numbers", sorted(["3", "", "1"], true), ["3", "1", ""]);
check("equal rows keep their order", sortOrder(["x", "a", "x", "a"], false, 2026), [1, 3, 0, 2]);
check("equal rows keep their order, Z to A", sortOrder(["x", "a", "x", "a"], true, 2026), [0, 2, 1, 3]);
check("space around a cell's text is not part of it", sorted([" 2 ", "10", "1\n"]), ["1\n", " 2 ", "10"]);

console.log(`table-sort: ${passed} passed`);
