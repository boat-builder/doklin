// The real Editor holding a note with a custom view, for drive-views.mjs.
// ?doc=launch (views-note.md, the design's Launch plan) or ?doc=big (the
// same with a table of ?rows= rows under it), or the note in the hash;
// ?draw=launch draws views-note.view over it (else a view with nothing in
// it: the note is only folded), and ?values=backlog a values rule over the
// big table too, ?islands=1 the islands (ISLANDS) too, drawn in
// /island.html or the page ?island= names (none: no page); ?view=0 mounts
// it with its view not shown;
// ?theme=. window.__md is the live Markdown, window.__setView(shown) shows
// the view or the plain note, window.__doc() is the editor's document as
// JSON, window.__handle the editor's handle. window.__pick(selector) is
// what a selector picks in the drawn editor, and what the view's matcher
// picks in the structure; window.__outlines() the structure read off the
// editor's document and off the Markdown.
import { StrictMode, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import type { Node as ProseNode } from "@milkdown/kit/prose/model";
import Editor, { type EditorHandle } from "../src/Editor";
import { noteHeadSlots } from "../src/noteHead";
import { outlineOf } from "../src/viewDraw";
import { editorSelector } from "../src/viewEditorCss";
import { noteOutline } from "../src/viewFit";
import { readSelectors, selectAll, type ViewNode } from "../src/viewSelector";
import NOTE from "./views-note.md?raw";
import LAUNCH from "./views-note.view?raw";
import "../src/App.css";
import "./harness.css";

declare global {
  interface Window {
    __md: string;
    __in: string;
    __setView: (shown: boolean) => void;
    __doc: () => unknown;
    __handle: { current: EditorHandle | null };
    __ready: boolean;
    __pick: (selector: string) => { want: string[]; got: string[]; css: string } | string;
    __outlines: () => { editor: string; markdown: string };
  }
}

// A view with nothing in it: the note is only folded while it is shown.
const EMPTY = '<view v="1">\n</view>\n';
const params = new URLSearchParams(location.search);
document.documentElement.dataset.theme = params.get("theme") ?? "light";

function bigTable(rows: number): string {
  const head = "| # | Name | Owner | Status | Points | Note | A | B | C | D | E | F |\n| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |\n";
  let body = "";
  for (let i = 1; i <= rows; i++) body += `| ${i} | Item ${i} | Person ${i % 7} | ${i % 3 ? "Open" : "Done"} | ${(i * 37) % 100} | Some words here | a | b | c | d | e | f |\n`;
  return head + body;
}

const doc =
  params.get("doc") === "big"
    ? `${NOTE}\n## Backlog\n\n<!-- part: backlog -->\n${bigTable(Number(params.get("rows") ?? 1000))}`
    : location.hash.length > 1
      ? decodeURIComponent(location.hash.slice(1))
      : NOTE;
// ?values=name: a values rule over the block of that name, too.
const values = params.get("values");
// Islands: bars above the weekly table (a bar's click puts the caret in
// its cell), the stats list's items instead of the list, the questions'
// words below their section, and the big table's rows counted (?doc=big).
// Each writes what it was told on its body's data, for the driver to read.
const ISLANDS = `
<island for=".weekly" place="above">
<style>.bar { height: 18px; margin: 2px 0; background: var(--accent); color: var(--on-fill); font: 12px var(--font-ui); cursor: pointer; }</style>
<div id="bars"></div>
<script>
doklin.ready(({ data, width }) => {
  const bars = document.getElementById("bars");
  bars.replaceChildren();
  const most = Math.max(...data.rows.map((row) => Number(row[1]) || 0), 1);
  data.rows.forEach((row, i) => {
    const bar = document.createElement("div");
    bar.className = "bar";
    bar.textContent = row[0] + ": " + row[1];
    bar.style.width = Math.round(((Number(row[1]) || 0) / most) * (width - 10)) + "px";
    bar.addEventListener("click", () => doklin.select({ row: i, column: 1 }));
    bars.append(bar);
  });
  document.body.dataset.calls = String(Number(document.body.dataset.calls || 0) + 1);
  document.body.dataset.said = JSON.stringify({ data, width, text1: getComputedStyle(document.documentElement).getPropertyValue("--text-1").trim() });
});
</script>
</island>
<island for=".stats" place="instead">
<ul id="items"></ul>
<script>
const list = document.getElementById("items");
list.addEventListener("click", () => doklin.select({ item: 1 }));
doklin.ready(({ data }) => {
  list.replaceChildren(...data.items.map((item) => Object.assign(document.createElement("li"), { textContent: String(item) })));
  document.body.dataset.calls = String(Number(document.body.dataset.calls || 0) + 1);
  document.body.dataset.said = JSON.stringify({ data });
});
</script>
</island>
<island for=".backlog" place="below">
<p id="count"></p>
<script>
doklin.ready(({ data }) => {
  document.getElementById("count").textContent = data.rows.length + " rows";
  document.body.dataset.calls = String(Number(document.body.dataset.calls || 0) + 1);
});
</script>
</island>
<island for="section.faq" place="below">
<p id="words"></p>
<script>
doklin.ready(({ data }) => {
  document.getElementById("words").textContent = data.heading + " (" + data.text.split(" ").length + " words)";
  document.body.dataset.calls = String(Number(document.body.dataset.calls || 0) + 1);
  document.body.dataset.said = JSON.stringify({ data });
});
</script>
</island>
`;
const withValues = values ? LAUNCH.replace("</view>", `<values for=".${values}"/>\n</view>`) : LAUNCH;
const VIEW = params.get("draw") !== "launch" ? EMPTY : params.get("islands") ? withValues.replace("</view>", `${ISLANDS}</view>`) : withValues;
const ISLAND_PAGE = params.get("island") === "none" ? undefined : (params.get("island") ?? "/island.html");
window.__in = doc;
window.__md = doc;
window.__ready = false;

function Page() {
  const [shown, setShown] = useState(params.get("view") !== "0");
  const ref = useRef<EditorHandle>(null);
  // The note's title, as the app draws it there; no tags, as the outline
  // read off the Markdown has none.
  const [head] = useState(() => {
    const slots = noteHeadSlots();
    slots.title.textContent = "Launch plan";
    return slots;
  });
  window.__setView = setShown;
  window.__doc = () => ref.current?.document();
  window.__handle = ref;
  return (
    <div style={{ display: "flex", height: "100vh" }}>
      <section className="editor-pane" style={{ flex: 1 }}>
        <div className="editor-wrap">
          <Editor
            ref={ref}
            initialMarkdown={doc}
            onChange={(md) => {
              window.__md = md;
            }}
            onReady={() => {
              window.__ready = true;
            }}
            view={{ text: VIEW, shown }}
            islandPage={ISLAND_PAGE}
            head={head}
          />
        </div>
      </section>
    </div>
  );
}

/* ---------- What a selector picks ---------- */

type Desc = { node?: ProseNode; mark?: unknown; dom: Node; posBefore: number };
/** What the structure has inside a block: not a node of its own. */
const INLINE = new Set(["STRONG", "EM", "DEL", "CODE", "A", "IMG", "BR"]);
const descOf = (e: Node | null): Desc | undefined => (e as unknown as { pmViewDesc?: Desc } | null)?.pmViewDesc;

const editorRoot = () => document.querySelector(".ProseMirror") as HTMLElement;

/** A node of the structure as `kind@pos`: what it is, and where its node
 *  stands in the editor's document. */
const named = (tag: string, classes: string[], pos: number | undefined) => {
  const kind = classes.find((c) => ["note", "title", "tags", "table", "callout", "callout-body", "body"].includes(c));
  return `${tag}${kind ? "." + kind : ""}@${pos ?? "-"}`;
};

/** An element of the editor's DOM as the node of the structure it draws,
 *  told by ProseMirror's own record of what each element draws. */
function nameOf(e: Element): string {
  const root = editorRoot();
  if (e === root) return named("div", ["note"], undefined);
  for (const kind of ["title", "tags"]) if (e.classList.contains(`dk-note-${kind}`)) return named("div", [kind], undefined);
  let a: Element | null = e;
  while (a && a !== root) {
    const desc = descOf(a);
    if (desc?.mark || (desc?.node?.isInline && INLINE.has(e.tagName))) return `inline:${e.tagName}`;
    if (desc && !desc.node) return `widget:${e.tagName}.${e.className}`;
    if (desc?.node && (desc.dom === a || a !== e)) {
      const node = desc.node;
      const pos = desc.posBefore;
      const own = e === desc.dom;
      switch (node.type.name) {
        case "dk_lead":
          return named("header", [], pos);
        case "dk_section":
          return named("section", [], pos);
        case "dk_body":
          return named("div", ["body"], pos);
        case "dk_part":
          return `part-box@${pos}`;
        case "heading":
          return named(`h${node.attrs.level}`, [], pos);
        case "list_item":
          return e.tagName === "LI" ? named("li", [], pos) : `item-wrapper@${pos}`;
        case "table":
          return own ? named("div", ["table"], pos) : e.tagName === "TABLE" ? named("table", [], pos) : `table-inside:${e.tagName}@${pos}`;
        case "table_row":
        case "table_header_row":
          return named("tr", [], pos);
        case "table_cell":
          return named("td", [], pos);
        case "table_header":
          return named("th", [], pos);
        case "callout":
          return e.classList.contains("callout-body") ? named("div", ["callout-body"], pos) : own ? named("div", ["callout"], pos) : `callout-inside@${pos}`;
        case "bullet_list":
          return named("ul", [], pos);
        case "ordered_list":
          return named("ol", [], pos);
        case "blockquote":
          return named("blockquote", [], pos);
        case "hr":
          return named("hr", [], pos);
        case "code_block":
          return named(e.classList.contains("dk-v-figure") ? "figure" : "pre", [], pos);
        default:
          if (!own) return INLINE.has(e.tagName) ? `inline:${e.tagName}` : `inside:${e.tagName}@${pos}`;
          return named(e.parentElement?.closest("td, th") ? "cell-p" : "p", [], pos);
      }
    }
    a = a.parentElement;
  }
  return `outside:${e.tagName}`;
}

window.__pick = (selector) => {
  const read = readSelectors(selector, "style");
  if (!read.ok) return read.problem;
  const root = editorRoot();
  if (!root.id) return "the view is not drawn";
  const doc = descOf(root)!.node!;
  const want = selectAll(outlineOf(doc), read.list).map((n) => named(n.tag, n.classes, (n as ViewNode & { pos?: number }).pos));
  const css = read.list.map((c) => editorSelector(c, `#${root.id}`)).join(", ");
  // Words and marks inside a block are the structure's, and not in the
  // outline the matcher reads.
  const got = [...document.querySelectorAll(css)].map(nameOf).filter((n) => !n.startsWith("inline:"));
  return { want: want.sort(), got: got.sort(), css };
};

const tree = (n: ViewNode): string =>
  [n.tag, ...n.classes].join(".") +
  Object.entries(n.attrs)
    .map(([k, v]) => `[${k}=${v}]`)
    .join("") +
  (n.children.length ? `(${n.children.map(tree).join(",")})` : "");

window.__outlines = () => ({
  editor: tree(outlineOf(descOf(editorRoot())!.node!)),
  markdown: tree(noteOutline(window.__md, "").root),
});

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <Page />
  </StrictMode>,
);
