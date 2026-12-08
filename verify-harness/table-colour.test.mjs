// Unit tests for the markers that colour a table in the note's markdown,
// and say what a sheet of it keeps in view (src/tableColour.ts): what is
// one, how one is written, and what a table's markers come to. Run:
//
//   node verify-harness/table-colour.test.mjs
//
// (Compiles the module through vite, as table-sort.test.mjs does.)
import { build } from "vite";
import { fileURLToPath } from "node:url";
import path from "node:path";
import assert from "node:assert";

const repoRoot = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const out = await build({
  configFile: false,
  logLevel: "warn",
  build: { write: false, target: "es2022", lib: { entry: path.join(repoRoot, "src/tableColour.ts"), formats: ["es"], fileName: "m" } },
});
const chunk = (Array.isArray(out) ? out[0] : out).output.find((o) => o.type === "chunk");
const { TABLE_COLOURS, FROZEN, NOT_FROZEN, colourNamed, frozenSaid, frozenWords, readMark, writeMark, tableColours, colourAt, striped } = await import(`data:text/javascript,${encodeURIComponent(chunk.code)}`);

let passed = 0;
const check = (name, got, want) => {
  assert.deepStrictEqual(got, want, name);
  passed++;
};

// What a marker is.
check("a row's colour", readMark("<!-- row: red -->", false), { kind: "row", colour: "red" });
check("a cell's colour", readMark("<!-- cell: green -->", false), { kind: "cell", colour: "green" });
check("a column's colour, in its header cell", readMark("<!-- column: yellow -->", true), { kind: "column", colour: "yellow" });
check("stripes, in the header row", readMark("<!-- table: striped -->", true), { kind: "table", striped: true });
check("any spacing", readMark("<!--row:teal-->", false), { kind: "row", colour: "teal" });
check("more spacing", readMark("  <!--   cell :   pink   -->  ", false), { kind: "cell", colour: "pink" });
check("any case", readMark("<!-- Row: RED -->", false), { kind: "row", colour: "red" });
check("gray is grey", readMark("<!-- row: gray -->", false), { kind: "row", colour: "grey" });
check("every colour of the palette", TABLE_COLOURS.map((colour) => readMark(`<!-- cell: ${colour} -->`, false)?.colour), [...TABLE_COLOURS]);
check("the header row can be coloured as a row", readMark("<!-- row: purple -->", true), { kind: "row", colour: "purple" });
check("what a sheet keeps in view, in the header row", FROZEN.map((of) => readMark(`<!-- freeze: ${of} -->`, true)), [{ kind: "freeze", of: "header" }, { kind: "freeze", of: "column" }]);
check("that too in any spacing and case", readMark("<!--FREEZE:Column-->", true), { kind: "freeze", of: "column" });

// What is not one: it stays in the text.
check("a colour the palette has not", readMark("<!-- row: blue -->", false), null);
check("a kind there is not", readMark("<!-- line: red -->", false), null);
check("a column's outside the header row", readMark("<!-- column: red -->", false), null);
check("the table's outside the header row", readMark("<!-- table: striped -->", false), null);
check("the table's with another word", readMark("<!-- table: red -->", true), null);
check("what is frozen, outside the header row", readMark("<!-- freeze: header -->", false), null);
check("something a sheet cannot keep in view", readMark("<!-- freeze: row -->", true), null);
check("a comment of a person's", readMark("<!-- check this row: red flags -->", false), null);
check("two in one comment", readMark("<!-- row: red cell: green -->", false), null);
check("a tag", readMark("<br>", false), null);
check("words", readMark("row: red", false), null);

// Written one way, and read back as it was.
check("a colour written", writeMark({ kind: "row", colour: "grey" }), "<!-- row: grey -->");
check("stripes written", writeMark({ kind: "table", striped: true }), "<!-- table: striped -->");
for (const html of ["<!-- row: red -->", "<!-- column: orange -->", "<!-- cell: green -->", "<!-- table: striped -->", "<!-- freeze: header -->", "<!-- freeze: column -->"]) {
  check(`${html} written as it is read`, writeMark(readMark(html, true)), html);
}

// What a table's markers come to.
const none = [];
const row = (colour) => ({ kind: "row", colour });
const column = (colour) => ({ kind: "column", colour });
const cell = (colour) => ({ kind: "cell", colour });
const stripes = { kind: "table", striped: true };
const colours = tableColours([
  [[stripes], none, [column("yellow")]],
  [[row("red")], none, none],
  [none, none, [cell("green")]],
  [none, [row("teal")], [cell("pink")]],
  [none, none, none],
]);
check("stripes", colours.striped, true);
check("columns", colours.columns, [null, null, "yellow"]);
check("rows, wherever in the row the marker is", colours.rows, [null, "red", null, "teal", null]);
check("cells", colours.cells[2], [null, null, "green"]);
const drawn = (r) => [0, 1, 2].map((c) => colourAt(colours, r, c));
check("a row's colour is over its column's", drawn(1), ["red", "red", "red"]);
check("a cell's colour is over its column's", drawn(2), [null, null, "green"]);
check("a cell's colour is over its row's", drawn(3), ["teal", "teal", "pink"]);
check("a column's colour where nothing else is said", drawn(4), [null, null, "yellow"]);
check("a column's header cell is of its column", drawn(0), [null, null, "yellow"]);
check("stripes: every second row under the header row", [0, 1, 2, 3, 4].map((r) => striped(colours, r)), [false, false, true, false, true]);
check("a name in any case, and gray", ["Red", "GRAY", "blue", null, undefined].map(colourNamed), ["red", "grey", null, null, null]);

const twice = tableColours([
  [[column("red"), column("green")], [row("grey")]],
  [[row("red"), cell("orange"), row("green"), cell("pink")], [row("purple")]],
]);
check("the first of two stands: a column's", twice.columns, ["red", null]);
check("the first of two stands: a row's, in reading order", twice.rows, ["grey", "red"]);
check("the first of two stands: a cell's", twice.cells[1], ["orange", null]);
check("no stripes unless said", [twice.striped, striped(twice, 2)], [false, false]);
check("a header row coloured as a row", [0, 1].map((c) => colourAt(twice, 0, c)), ["grey", "grey"]);

const ragged = tableColours([[none, none, none], [[cell("red")]]]);
check("a row short of cells", [ragged.columns.length, ragged.cells[1], colourAt(ragged, 1, 2)], [3, ["red"], null]);
check("no table", tableColours([]), { striped: false, frozen: { header: false, column: false }, columns: [], rows: [], cells: [] });

// What a sheet keeps in view.
check("nothing frozen unless said", [colours.frozen, twice.frozen], [NOT_FROZEN, NOT_FROZEN]);
const kept = tableColours([[[stripes, { kind: "freeze", of: "column" }], [{ kind: "freeze", of: "header" }]], [none, none]]);
check("frozen, whichever header cell says so", kept.frozen, { header: true, column: true });
check("as an element says it, and read back", [frozenWords(kept.frozen), frozenWords(NOT_FROZEN), frozenSaid("column"), frozenSaid("header column"), frozenSaid(null), frozenSaid({ header: true })], ["header column", null, { header: false, column: true }, { header: true, column: true }, NOT_FROZEN, { header: true, column: false }]);

console.log(`${passed} passed`);
