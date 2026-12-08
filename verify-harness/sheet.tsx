// Verification harness: mounts the REAL Editor with a host that keeps
// sheets (src/tableSheet.ts), so a table shown as a sheet can be driven by
// a browser without the app around it. The document is the URL's hash when
// it has one; ?rows=N&cols=M makes a table that size instead, and
// ?frozen=header,column has that table say what its sheet keeps in view;
// ?open=1 opens the note's first table as a sheet as the editor is made;
// ?ro=1 mounts it read-only. The buttons above the pane do what the app's
// bar does with the sheet itself; a tool of the bar's is asked for by its
// name, as the bar asks (window.__tool), and what the editor says the
// tools show is window.__sheet.tools.
// window.__md is the live markdown, window.__sheet what the editor last
// reported and what the host has open, and window.__opened the links
// followed. Not part of the app.
import { StrictMode, useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import Editor, { type EditorHandle } from "../src/Editor";
import type { SheetTools } from "../src/sheetTools";
import type { OpenSheet, SheetReport, SheetTable } from "../src/tableSheet";
import { tableSignature } from "../src/tableWidths";
import "../src/App.css";
import "./harness.css";

declare global {
  interface Window {
    __md: string;
    __sheet: { report: SheetReport | null; open: OpenSheet[]; shown: string | null; wrap: boolean; tools: SheetTools | null };
    __opened: { href: string; newTab: boolean }[];
    __tool: (name: string) => void;
  }
}

const query = new URLSearchParams(location.search);
const readOnly = query.get("ro") === "1";

const STATUS = ["In review", "Drafting", "At risk", "Done", "Not started"];
const LONG =
  "Blocked on the invoice export. Sam is asking the bank for a test file, and the answer decides whether this ships in December or moves to the January list.";

/** A table of `rows` rows under its header and `cols` columns, which says
 *  in its first header cell what of it a sheet keeps in view. */
function bigTable(rows: number, cols: number, frozen: string[]): string {
  const names = ["Task", "Owner", "Status", "Days", "Notes", "Ticket", "Area", "Reviewer", "Updated", "Sprint", "Risk", "Due"];
  const head = Array.from({ length: cols }, (_, c) => names[c] ?? `Column ${c + 1}`);
  const cell = (r: number, c: number): string => {
    switch (head[c]) {
      case "Task":
        return `Task number ${r + 1}`;
      case "Owner":
        return ["Maya", "Jonas", "Priya", "Sam"][r % 4];
      case "Status":
        return STATUS[r % STATUS.length];
      case "Days":
        return String((r % 6) + 1);
      case "Notes":
        return r % 9 === 2 ? LONG : r % 4 === 0 ? "Waiting on legal for the refund line" : "";
      default:
        return `${head[c].slice(0, 3).toUpperCase()}-${r + 1}`;
    }
  };
  const said = frozen.map((of) => ` <!-- freeze: ${of} -->`).join("");
  const lines = [`| ${head.map((name, c) => (c ? name : name + said)).join(" | ")} |`, `| ${head.map(() => "---").join(" | ")} |`];
  for (let r = 0; r < rows; r++) lines.push(`| ${head.map((_, c) => cell(r, c)).join(" | ")} |`);
  return lines.join("\n");
}

const rows = Number(query.get("rows") ?? 0);
const cols = Number(query.get("cols") ?? 12);
const frozen = (query.get("frozen") ?? "").split(",").filter(Boolean);
const DOC =
  location.hash.length > 1
    ? decodeURIComponent(location.hash.slice(1))
    : `# Launch plan\n\nEverything that has to be ready before the launch.\n\n## Tasks\n\n${bigTable(rows || 40, cols, frozen)}\n\nBelow the table.\n\n## People\n\n| Name | Role |\n| --- | --- |\n| Ada | Engineer |\n| Grace | Admiral |\n\nThe end.\n`;
window.__md = DOC;
window.__sheet = { report: null, open: [], shown: null, wrap: false, tools: null };
window.__opened = [];

/** The first table of a markdown document, as a sheet is asked for it. */
function firstTable(md: string): SheetTable | null {
  // A table inside a quote is one too.
  const lines = md.split("\n").map((line) => line.replace(/^(> ?)+/, ""));
  const at = lines.findIndex((line, i) => line.startsWith("|") && /^\|\s*:?-+/.test(lines[i + 1] ?? ""));
  if (at < 0) return null;
  const headers = lines[at]
    .slice(1, -1)
    .split("|")
    // What a header cell says of the table (colour, stripes, what a sheet
    // keeps in view) is none of its words.
    .map((text) => text.replace(/<!--.*?-->/g, "").trim());
  return { signature: tableSignature(headers.length, headers), nth: 0 };
}

function Harness() {
  const first = useMemo(() => (query.get("open") === "1" ? firstTable(DOC) : null), []);
  const [open, setOpen] = useState<OpenSheet[]>(first ? [{ id: "s1", table: first }] : []);
  const [shown, setShown] = useState<string | null>(first ? "s1" : null);
  const [wrap, setWrap] = useState(query.get("wrap") === "1");
  const [report, setReport] = useState<SheetReport | null>(null);
  const [tools, setTools] = useState<SheetTools | null>(null);
  const editor = useRef<EditorHandle>(null);
  const wrapEl = useRef<HTMLDivElement>(null);
  const next = useRef(first ? 2 : 1);
  // Where each view was scrolled to, as the app keeps it.
  const scrolls = useRef(new Map<string, { top: number; left: number }>());
  const reveal = useRef(false);
  window.__sheet = { report, open, shown, wrap, tools };
  window.__tool = (name) => editor.current?.sheetTool(name);

  const show = useCallback((id: string | null) => {
    const el = wrapEl.current;
    setShown((was) => {
      if (el) scrolls.current.set(was ?? "note", { top: el.scrollTop, left: el.scrollLeft });
      return id;
    });
  }, []);

  useLayoutEffect(() => {
    const el = wrapEl.current;
    const at = scrolls.current.get(shown ?? "note") ?? { top: 0, left: 0 };
    el?.scrollTo(at.left, at.top);
    if (reveal.current) editor.current?.revealSelection();
    reveal.current = false;
    // What the pane shows was changed from a button: the keys go back to
    // the editor, as they do in the app.
    editor.current?.focus();
  }, [shown]);

  const onReport = useCallback((said: SheetReport) => {
    setReport(said);
    // A table changed here is recognised by what it is now.
    setOpen((was) =>
      was.map((sheet) => {
        const facts = said.sheets.find((s) => s.id === sheet.id);
        return facts && (facts.table.signature !== sheet.table.signature || facts.table.nth !== sheet.table.nth)
          ? { ...sheet, table: facts.table }
          : sheet;
      }),
    );
  }, []);

  const facts = report?.sheets.find((s) => s.id === shown) ?? null;
  const summary = report?.summary ?? null;
  return (
    <div style={{ display: "flex", flexDirection: "column", height: "100vh" }}>
      <div id="bar" style={{ flex: "none", display: "flex", gap: 8, alignItems: "center", padding: "6px 10px", font: "13px sans-serif" }}>
        <button id="to-note" onClick={() => show(null)} disabled={!shown}>
          Note
        </button>
        {open.map((sheet) => (
          <button key={sheet.id} data-sheet={sheet.id} onClick={() => show(sheet.id)} disabled={shown === sheet.id}>
            Sheet {sheet.id}
          </button>
        ))}
        <button
          id="to-table"
          disabled={!shown}
          onClick={() => {
            editor.current?.returnToTable();
            reveal.current = true;
            show(null);
          }}
        >
          To the table
        </button>
        <button id="wrap" aria-pressed={wrap} onClick={() => setWrap((v) => !v)}>
          Wrap
        </button>
        <button id="fit" onClick={() => editor.current?.fitSheetColumns()}>
          Fit columns
        </button>
        <span id="facts">
          {facts ? (facts.found ? `${facts.heading || "Table"}: ${facts.rows} rows · ${facts.columns} columns` : "gone") : "note"}
        </span>
        <span id="summary">
          {summary ? `Count ${summary.count}${summary.numbers ? ` · Sum ${summary.sum} · Average ${summary.average}` : ""}` : ""}
        </span>
      </div>
      <div className="editor-pane" style={{ flex: "1 1 0", minHeight: 0, display: "flex", flexDirection: "column" }}>
        <div ref={wrapEl} className={`editor-wrap harness-editor-wrap ${readOnly ? "is-readonly" : ""} ${shown ? "is-sheet" : ""}`}>
          <Editor
            ref={editor}
            initialMarkdown={DOC}
            readOnly={readOnly}
            onChange={(md) => {
              window.__md = md;
            }}
            onOpenLink={(href, link) => {
              window.__opened.push({ href, newTab: link.newTab });
            }}
            sheets={{
              asked: { open, shown, wrap },
              onReport,
              onTools: setTools,
              onOpen: (table) => {
                const have = open.find((s) => s.table.signature === table.signature && s.table.nth === table.nth);
                const id = have?.id ?? `s${next.current++}`;
                if (!have) setOpen((was) => [...was, { id, table }]);
                show(id);
              },
              onLeave: () => {
                reveal.current = true;
                show(null);
              },
            }}
          />
        </div>
      </div>
    </div>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <Harness />
  </StrictMode>,
);
