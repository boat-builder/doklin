// SPIKE (custom views, never merged): a note's custom view drawn over its
// own editor.
//
// The view is attributes and widgets on the document's own nodes: the
// part names as classes, tabs, toggles, the numbers a stylesheet reads,
// and islands. Its stylesheet is put in the page rewritten to begin at
// this editor (viewFormat.ts). Nothing is drawn in a second page.
//
// What a rule points at is found in an outline of the note (`outlineOf`):
// plain elements for its structure, made only when an edit adds, removes
// or retypes a block. Typing maps what was found, and walks nothing.

import type { Node as ProseNode } from "@milkdown/kit/prose/model";
import { Plugin, PluginKey, TextSelection, type EditorState, type Transaction } from "@milkdown/kit/prose/state";
import { Decoration, DecorationSet, type EditorView } from "@milkdown/kit/prose/view";
import { $prose } from "@milkdown/kit/utils";
import { cellNumber, parseView, type ParsedView, type ViewRule } from "./viewFormat";
import { BODY, LEAD, PART, SECTION, foldKey, setFolded } from "./viewSections";
import { feedIslands, islandWidget, rememberIslands, type IslandHost } from "./viewIslands";

type Found = { key: string; pos: number };
type Matches = {
  tabs: (Found & { kids: number[] })[];
  toggles: (Found & { closed: boolean })[];
  values: Found[];
  islands: (Found & { rule: Extract<ViewRule, { kind: "island" }> })[];
};
const NONE: Matches = { tabs: [], toggles: [], values: [], islands: [] };

type DrawState = {
  text: string | null;
  view: ParsedView | null;
  /** Why the view is not drawn, as a sentence. */
  refused: string | null;
  on: boolean;
  matches: Matches;
  tabs: Record<string, number>;
  toggles: Record<string, boolean>;
  decos: DecorationSet;
};

export const drawKey = new PluginKey<DrawState>("dk-view-draw");

let editors = 0;

/* ---------- The note's outline, for the rules ---------- */

type Shadow = HTMLElement & { at?: number; node?: ProseNode };

const TAGS: Record<string, string> = {
  [LEAD]: "header",
  [SECTION]: "section",
  [BODY]: "div",
  paragraph: "p",
  bullet_list: "ul",
  ordered_list: "ol",
  list_item: "li",
  blockquote: "blockquote",
  callout: "div",
  code_block: "pre",
  table: "div",
  hr: "hr",
};

/** The note's structure as plain elements, so a rule's `for` is an ordinary
 *  selector. Tables are one element each: their rows are read from the
 *  document where a rule needs them. */
export function outlineOf(doc: ProseNode): HTMLElement {
  const note = document.createElement("div");
  note.className = "note";
  const walk = (node: ProseNode, pos: number, parent: HTMLElement, extra: string) => {
    const name = node.type.name;
    if (name === PART) {
      node.forEach((child, offset) => walk(child, pos + 1 + offset, parent, `${extra} ${node.attrs.name}`));
      return;
    }
    const tag = name === "heading" ? `h${node.attrs.level}` : (TAGS[name] ?? "div");
    const e = document.createElement(tag) as Shadow;
    let cls = extra;
    if (name === SECTION) cls += ` level-${node.attrs.level} ${node.attrs.part}`;
    if (name === BODY) cls += " body";
    if (name === "table") cls += " table";
    if (name === "callout") cls += ` callout ${node.attrs.kind}`;
    if (cls.trim()) e.className = cls.trim();
    e.at = pos;
    e.node = node;
    parent.append(e);
    if (name === "table" || node.isTextblock || node.isLeaf) {
      if (node.isTextblock) e.textContent = node.textContent;
      return;
    }
    node.forEach((child, offset) => walk(child, pos + 1 + offset, e, ""));
  };
  doc.forEach((child, offset) => walk(child, offset, note, ""));
  return note;
}

function matchesOf(doc: ProseNode, view: ParsedView): Matches {
  const outline = outlineOf(doc);
  const m: Matches = { tabs: [], toggles: [], values: [], islands: [] };
  view.rules.forEach((rule, r) => {
    let hits: Shadow[];
    try {
      hits = [...outline.querySelectorAll(rule.for)] as Shadow[];
    } catch {
      return;
    }
    hits.forEach((el, k) => {
      if (el.at === undefined || !el.node) return;
      const key = `${r}:${k}`;
      const kind = el.node.type.name;
      if (rule.kind === "tabs" && kind === SECTION) {
        const kids: number[] = [];
        const head = el.node.child(0);
        const bodyStart = el.at + 1 + head.nodeSize;
        el.node.child(1).forEach((child, offset) => {
          if (child.type.name === SECTION) kids.push(bodyStart + 1 + offset);
        });
        m.tabs.push({ key, pos: el.at, kids });
      }
      if (rule.kind === "toggle" && kind === SECTION) m.toggles.push({ key, pos: el.at, closed: rule.start === "closed" });
      if (rule.kind === "values" && kind === "table") m.values.push({ key, pos: el.at });
      if (rule.kind === "island") m.islands.push({ key, pos: el.at, rule });
    });
  });
  return m;
}

/* ---------- Following the caret ---------- */

const inside = (doc: ProseNode, pos: number, head: number) => {
  const node = doc.nodeAt(pos);
  return !!node && head > pos && head < pos + node.nodeSize;
};
const isOpen = (st: DrawState, t: Matches["toggles"][number]) => st.toggles[t.key] ?? !t.closed;

/** Nothing the caret is in stays hidden: a tab it lands in is shown, a
 *  closed section it lands under is opened. */
function follow(st: DrawState, state: EditorState): DrawState {
  const head = state.selection.head;
  let next = st;
  for (const t of st.matches.tabs) {
    const i = t.kids.findIndex((k) => inside(state.doc, k, head));
    if (i >= 0 && (st.tabs[t.key] ?? 0) !== i) next = { ...next, tabs: { ...next.tabs, [t.key]: i } };
  }
  for (const t of st.matches.toggles) {
    const node = state.doc.nodeAt(t.pos);
    if (!node) continue;
    const bodyAt = t.pos + 1 + node.child(0).nodeSize;
    if (head > bodyAt && inside(state.doc, t.pos, head) && !isOpen(next, t)) next = { ...next, toggles: { ...next.toggles, [t.key]: true } };
  }
  return next;
}

/* ---------- The decorations ---------- */

function decorate(st: DrawState, state: EditorState, host: IslandHost): DecorationSet {
  if (!st.on || !st.view) return DecorationSet.empty;
  const doc = state.doc;
  const decos: Decoration[] = [];
  const node = (pos: number, attrs: Record<string, string>) => {
    const n = doc.nodeAt(pos);
    if (n) decos.push(Decoration.node(pos, pos + n.nodeSize, attrs));
  };
  // Part names: a class on the block, and on the section a named heading opens.
  doc.descendants((n, pos) => {
    if (n.type.name === "table") return false;
    if (n.type.name === PART && n.firstChild) node(pos + 1, { class: n.attrs.name });
    return n.isBlock && !n.isTextblock;
  });

  for (const t of st.matches.tabs) {
    const holder = doc.nodeAt(t.pos);
    if (!holder || holder.type.name !== SECTION) continue;
    node(t.pos, { "data-tabs": "" });
    const active = Math.max(0, Math.min(st.tabs[t.key] ?? 0, t.kids.length - 1));
    if (t.kids[active] !== undefined) node(t.kids[active], { "data-active": "" });
    const bodyEnd = t.pos + holder.nodeSize - 2;
    decos.push(Decoration.widget(bodyEnd, (view) => addTabButton(view, t.key), { side: 1, key: `add:${t.key}`, ignoreSelection: true }));
  }
  for (const t of st.matches.toggles) node(t.pos, isOpen(st, t) ? { "data-toggle": "", "data-open": "" } : { "data-toggle": "" });
  for (const v of st.matches.values) {
    const table = doc.nodeAt(v.pos);
    if (!table || table.type.name !== "table") continue;
    // Each number of a column knows itself and the column's largest,
    // smallest and sum. Rows are walked, never cells looked up one by one.
    const rows: { pos: number; cells: { pos: number; size: number; n: number | null }[] }[] = [];
    const names: string[] = [];
    table.forEach((row, rowOffset, r) => {
      const rowPos = v.pos + 1 + rowOffset;
      const cells: { pos: number; size: number; n: number | null }[] = [];
      row.forEach((cell, cellOffset) => {
        if (r === 0) names.push(cell.textContent.trim());
        cells.push({ pos: rowPos + 1 + cellOffset, size: cell.nodeSize, n: r === 0 ? null : cellNumber(cell.textContent) });
      });
      rows.push({ pos: rowPos, cells });
    });
    names.forEach((name, c) => {
      const numbers = rows.map((r) => r.cells[c]?.n).filter((x): x is number => typeof x === "number");
      if (!numbers.length) return;
      const max = Math.max(...numbers);
      const min = Math.min(...numbers);
      const sum = numbers.reduce((a, b) => a + b, 0);
      for (const r of rows) {
        const cell = r.cells[c];
        if (cell && typeof cell.n === "number") {
          decos.push(Decoration.node(cell.pos, cell.pos + cell.size, { style: `--n:${cell.n};--max:${max};--min:${min};--sum:${sum}`, "data-col": name }));
        }
      }
    });
  }
  for (const i of st.matches.islands) {
    const n = doc.nodeAt(i.pos);
    if (!n) continue;
    const at = i.rule.place === "below" ? i.pos + n.nodeSize : i.pos;
    decos.push(islandWidget(host, at, i.key, i.rule, i.pos));
    if (i.rule.place === "instead") node(i.pos, { "data-island-source": "" });
  }
  return DecorationSet.create(doc, decos);
}

function addTabButton(view: EditorView, key: string): HTMLElement {
  const add = document.createElement("button");
  add.className = "dk-add-tab";
  add.type = "button";
  add.contentEditable = "false";
  add.textContent = "+";
  add.title = "Add a tab";
  add.setAttribute("aria-label", "Add a tab");
  add.addEventListener("mousedown", (event) => {
    event.preventDefault();
    const st = drawKey.getState(view.state);
    const t = st?.matches.tabs.find((x) => x.key === key);
    const holder = t && view.state.doc.nodeAt(t.pos);
    if (!t || !holder) return;
    // A new tab is a new heading at the end of the holder's body.
    const level = Math.min(6, Number(holder.attrs.level) + 1);
    const at = t.pos + holder.nodeSize - 2;
    const schema = view.state.schema;
    const heading = schema.nodes.heading.create({ level }, schema.text("New tab"));
    const tr = view.state.tr.insert(at, [heading, schema.nodes.paragraph.create()]);
    tr.setSelection(TextSelection.create(tr.doc, at + 1, at + 1 + "New tab".length));
    view.dispatch(tr.scrollIntoView());
    view.focus();
  });
  return add;
}

/* ---------- The plugin ---------- */

type Meta = { text?: string | null; on?: boolean; tabs?: Record<string, number>; toggles?: Record<string, boolean> };

function structural(tr: Transaction): boolean {
  for (let i = 0; i < tr.steps.length; i++) {
    const json = tr.steps[i].toJSON() as { stepType: string; slice?: { content?: { type: string }[]; openStart?: number } };
    if (json.stepType === "addMark" || json.stepType === "removeMark") continue;
    if (json.stepType !== "replace") return true;
    const blocks = json.slice?.content?.some((n) => tr.docs[i].type.schema.nodes[n.type]?.isBlock) ?? false;
    if (blocks || json.slice?.openStart) return true;
    const { from, to } = tr.steps[i] as unknown as { from: number; to: number };
    const $from = tr.docs[i].resolve(from);
    if (!$from.parent.isTextblock || !$from.sameParent(tr.docs[i].resolve(to))) return true;
  }
  return false;
}

/** Whether a transaction changed anything inside one of these tables. */
function touches(tr: Transaction, found: Found[], before: EditorState): boolean {
  if (!found.length) return false;
  for (let i = 0; i < tr.steps.length; i++) {
    const { from, to } = tr.steps[i] as unknown as { from?: number; to?: number };
    if (from === undefined) continue;
    for (const f of found) {
      const pos = tr.mapping.slice(0, i).map(f.pos);
      const node = tr.docs[i].nodeAt(pos);
      if (node && from >= pos && (to ?? from) <= pos + node.nodeSize) return true;
    }
  }
  void before;
  return false;
}

export function viewDrawPlugin(host: IslandHost) {
  const id = String(++editors);
  return $prose(
    () =>
      new Plugin<DrawState>({
        key: drawKey,
        state: {
          init: () => ({ text: null, view: null, refused: null, on: false, matches: NONE, tabs: {}, toggles: {}, decos: DecorationSet.empty }),
          apply(tr, st, old, state) {
            const meta = tr.getMeta(drawKey) as Meta | undefined;
            const folded = foldKey.getState(state)?.on ?? false;
            let next = st;
            let redraw = false;
            if (meta) {
              next = { ...next, ...meta } as DrawState;
              if ("text" in meta && meta.text !== st.text) {
                const parsed = meta.text ? parseView(meta.text, `#dk-view-${id}`) : null;
                const refused = parsed?.errors.length ? parsed.errors[0] : null;
                next = { ...next, view: parsed && !refused ? parsed : null, refused };
              }
              redraw = true;
            }
            const drawn = next.on && next.view && folded;
            if (drawn && (redraw || (tr.docChanged && structural(tr)) || (meta && "on" in meta) || tr.getMeta(foldKey))) {
              next = { ...next, matches: matchesOf(state.doc, next.view!) };
              redraw = true;
            } else if (drawn && tr.docChanged) {
              const map = <T extends Found>(f: T): T => ({ ...f, pos: tr.mapping.map(f.pos) });
              const valuesTouched = touches(tr, st.matches.values, old);
              next = {
                ...next,
                matches: {
                  tabs: next.matches.tabs.map((t) => ({ ...map(t), kids: t.kids.map((k) => tr.mapping.map(k)) })),
                  toggles: next.matches.toggles.map(map),
                  values: next.matches.values.map(map),
                  islands: next.matches.islands.map(map),
                },
              };
              if (valuesTouched) redraw = true;
            }
            if (drawn && (tr.selectionSet || tr.docChanged || redraw)) {
              const followed = follow(next, state);
              if (followed !== next) {
                next = followed;
                redraw = true;
              }
            }
            if (!drawn) return next.decos === DecorationSet.empty ? next : { ...next, decos: DecorationSet.empty };
            const decos = redraw ? decorate(next, state, host) : next.decos.map(tr.mapping, tr.doc);
            return { ...next, decos };
          },
        },
        props: {
          decorations: (state) => drawKey.getState(state)?.decos,
          attributes: (state): Record<string, string> => {
            const st = drawKey.getState(state);
            return st?.on && st.view && foldKey.getState(state)?.on ? { id: `dk-view-${id}`, class: "dk-viewed" } : {};
          },
          handleDOMEvents: {
            mousedown(view, event) {
              // The chevron opens and closes a section; a press on the
              // heading's words edits them.
              const target = event.target as HTMLElement | null;
              const h = target?.closest?.("[data-toggle] > :first-child") as HTMLElement | null;
              if (!h || event.clientX - h.getBoundingClientRect().left > 26) return false;
              const st = drawKey.getState(view.state);
              if (!st) return false;
              const section = h.parentElement!;
              const pos = view.posAtDOM(section, 0) - 1;
              const t = st.matches.toggles.find((x) => x.pos === pos);
              if (!t) return false;
              event.preventDefault();
              const open = !isOpen(st, t);
              const tr = view.state.tr.setMeta(drawKey, { toggles: { ...st.toggles, [t.key]: open } } satisfies Meta);
              const node = view.state.doc.nodeAt(t.pos)!;
              const bodyAt = t.pos + 1 + node.child(0).nodeSize;
              const head = view.state.selection.head;
              if (!open && head > bodyAt && head < t.pos + node.nodeSize) tr.setSelection(TextSelection.near(tr.doc.resolve(bodyAt - 1), -1));
              view.dispatch(tr);
              return true;
            },
          },
        },
        view(editor) {
          // SPIKE: the harness reaches the editor's view to select by position.
          if (import.meta.env.DEV) (window as unknown as { __pm: unknown }).__pm = { view: editor, TextSelection };
          const style = document.createElement("style");
          style.dataset.dkView = id;
          document.head.append(style);
          const paint = () => {
            const st = drawKey.getState(editor.state);
            const drawn = !!(st?.on && st.view && foldKey.getState(editor.state)?.on);
            const css = drawn ? st!.view!.css : "";
            if (style.textContent !== css) style.textContent = css;
            const host = editor.dom.parentElement;
            if (host && host.classList.contains("dk-viewed-host") !== drawn) host.classList.toggle("dk-viewed-host", drawn);
            if (drawn) {
              rememberIslands(st!.matches.islands);
              feedIslands(editor, st!.matches.islands);
            }
          };
          paint();
          return {
            update: paint,
            destroy: () => style.remove(),
          };
        },
      }),
  );
}

/** Show the note with its view, or plain. `text` is the view file's, null for none. */
export function showView(view: EditorView, text: string | null, on: boolean): string | null {
  const parsed = text ? parseView(text, ".x") : null;
  const refused = parsed?.errors[0] ?? null;
  const draw = on && !!text && !refused;
  setFolded(view, draw);
  view.dispatch(view.state.tr.setMeta(drawKey, { text, on } satisfies Meta));
  return refused;
}
