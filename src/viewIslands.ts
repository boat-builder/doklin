// A custom view's islands in the editor (docs/views.md, *Islands*;
// docs/architecture.md, *Custom views in the editor*): the one place a
// view's script runs.
//
// An island is a frame beside the block it reads, above it, below it or
// instead of it, drawn by viewDraw.ts as a widget. The frame is the app's
// own sealed page (public/island.html, at `Editor`'s `islandPage`), never
// srcdoc: sandboxed (`allow-scripts` alone), so it runs under an origin that
// is nobody's, and held by its own policy to load and send nothing. Where it
// may navigate to is the page around it's to say (`frame-src`: the
// browser's /app, the Mac's index.html), so it cannot carry its block's data
// away. It is told the view's markup, style and script once, then the
// block's data and the theme whenever they change. It says back only that
// it is ready, its height, and a place in its block to put the caret (only
// while it has the focus and a person's click or key is fresh).
//
// What is fed is read only when the block changed (a node ProseMirror kept
// is the same object), at most every FEED_MS: typing in a long table costs
// no more than it does plain.

import type { Node as ProseNode } from "@milkdown/kit/prose/model";
import { TextSelection } from "@milkdown/kit/prose/state";
import { Decoration, type EditorView } from "@milkdown/kit/prose/view";
import { ISLAND_CLASS } from "./viewEditorCss";
import type { ViewRule } from "./viewFile";
import { SECTION } from "./viewSections";
import { viewValue } from "./viewValues";
import { VIEW_TOKENS } from "./viewTokens";

export type IslandRule = Extract<ViewRule, { kind: "island" }>;

/** The attribute on a block an island stands in for, while it is hidden. */
export const ISLAND_SOURCE = "data-dk-island-source";

/** The tallest an island is drawn; past it, it scrolls inside. */
const MAX_HEIGHT = 2000;
/** How long an island has to say it is ready before it is given up. */
const START_MS = 4000;
/** The least time between two feeds of an island's data. */
const FEED_MS = 100;

/** A block's data as an island hears it (docs/views.md, *Islands*). A cell
 *  or an item is a number where it holds only one, as `values` reads it. */
export type IslandData =
  | { kind: "table"; columns: string[]; rows: (string | number)[][] }
  | { kind: "list"; ordered: boolean; items: (string | number)[]; checked: (boolean | null)[] }
  | { kind: "section"; heading: string; text: string }
  | { kind: "code"; language: string; text: string }
  | { kind: "text"; text: string };

const valueOf = (words: string): string | number => {
  const text = words.replace(/\s+/g, " ").trim();
  return viewValue(text).n ?? text;
};
const textOf = (node: ProseNode) => node.textBetween(0, node.content.size, "\n\n", " ").trim();

/** The data of the block (or section) `node`. */
export function islandData(node: ProseNode): IslandData {
  switch (node.type.name) {
    case "table": {
      const rows: (string | number)[][] = [];
      let columns: string[] = [];
      node.forEach((row) => {
        if (row.type.name === "table_header_row") {
          columns = [];
          row.forEach((cell) => columns.push(cell.textContent.replace(/\s+/g, " ").trim()));
        } else {
          const cells: (string | number)[] = [];
          row.forEach((cell) => cells.push(valueOf(cell.textContent)));
          rows.push(cells);
        }
      });
      return { kind: "table", columns, rows };
    }
    case "bullet_list":
    case "ordered_list": {
      const items: (string | number)[] = [];
      const checked: (boolean | null)[] = [];
      node.forEach((item) => {
        items.push(valueOf(item.firstChild?.textContent ?? ""));
        const c = item.attrs.checked;
        checked.push(c === null || c === undefined ? null : !!c);
      });
      return { kind: "list", ordered: node.type.name === "ordered_list", items, checked };
    }
    case "code_block":
      return { kind: "code", language: String(node.attrs.language ?? ""), text: node.textContent };
    case SECTION:
      return { kind: "section", heading: node.child(0).textContent.trim(), text: textOf(node.child(1)) };
    default:
      return { kind: "text", text: textOf(node) };
  }
}

/** Where a caret goes for a place an island names: a table's cell, a
 *  list's item, else the block's start. Null where it names none of it. */
function placeIn(node: ProseNode, pos: number, said: { row?: unknown; column?: unknown; item?: unknown }): number | null {
  const whole = (v: unknown) => (typeof v === "number" && Number.isInteger(v) && v >= 0 ? v : null);
  if (node.type.name === "table") {
    const row = whole(said.row);
    const column = whole(said.column);
    if (row === null || column === null) return pos + 1;
    const header = node.firstChild?.type.name === "table_header_row" ? 1 : 0;
    if (row + header >= node.childCount) return null;
    let at = pos + 1;
    for (let r = 0; r < row + header; r++) at += node.child(r).nodeSize;
    const tr = node.child(row + header);
    if (column >= tr.childCount) return null;
    at += 1;
    for (let c = 0; c < column; c++) at += tr.child(c).nodeSize;
    return at + 1;
  }
  if (node.type.name === "bullet_list" || node.type.name === "ordered_list") {
    const item = whole(said.item);
    if (item === null) return pos + 1;
    if (item >= node.childCount) return null;
    let at = pos + 1;
    for (let i = 0; i < item; i++) at += node.child(i).nodeSize;
    return at + 1;
  }
  return pos + 1;
}

/* ---------- The frames of one editor ---------- */

type Entry = {
  /** The island's key in the drawing (viewDraw.ts `Matches`). */
  key: string;
  rule: IslandRule;
  box: HTMLElement;
  frame: HTMLIFrameElement;
  started: boolean;
  /** The block last fed, and the theme's count then: fed again when
   *  either changes. */
  fed: ProseNode | null;
  theme: number;
};

/** The block each island reads, by its key, as the drawing has them now. */
export type IslandAt = { key: string; pos: number };

const registries = new WeakMap<EditorView, Islands>();
/** The editor each box was drawn in, for its widget's `destroy`. */
const boxes = new WeakMap<HTMLElement, EditorView>();

class Islands {
  private entries = new Set<Entry>();
  /** The height each island last had, so a frame drawn again starts there. */
  private heights = new Map<string, number>();
  private placed: IslandAt[] = [];
  private timer = 0;
  /** The theme's values here, read once for each change of theme. */
  private themed: { values: Record<string, string>; scheme: string } | null = null;
  private themes = 0;
  private watcher: MutationObserver;

  constructor(private view: EditorView) {
    addEventListener("message", this.hear);
    // The theme is the page root's `data-theme` (App.tsx; "system" sets it
    // as the device's appearance changes).
    this.watcher = new MutationObserver(this.retheme);
    this.watcher.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
  }

  /** The box and frame of the island `key` of `rule`, made as it is drawn. */
  box(key: string, rule: IslandRule, page: string | undefined): HTMLElement {
    const box = document.createElement("div");
    box.className = ISLAND_CLASS;
    box.contentEditable = "false";
    const frame = document.createElement("iframe");
    frame.setAttribute("sandbox", "allow-scripts");
    frame.setAttribute("referrerpolicy", "no-referrer");
    frame.setAttribute("title", "A drawing made from the note");
    frame.setAttribute("scrolling", "auto");
    frame.style.height = `${this.heights.get(key) ?? 0}px`;
    box.append(frame);
    const entry: Entry = { key, rule, box, frame, started: false, fed: null, theme: -1 };
    this.entries.add(entry);
    boxes.set(box, this.view);
    if (!page) {
      box.dataset.failed = "This drawing can't be shown here.";
      return box;
    }
    frame.src = page;
    setTimeout(() => {
      if (!entry.started && this.entries.has(entry)) box.dataset.failed = "This drawing could not start.";
    }, START_MS);
    return box;
  }

  /** A frame taken out of the note (its widget gone). */
  drop(box: HTMLElement): void {
    for (const e of this.entries) if (e.box === box) this.entries.delete(e);
  }

  /** The islands drawn now and where their blocks are: those whose block
   *  changed are fed again, soon. */
  follow(placed: IslandAt[]): void {
    this.placed = placed;
    const doc = this.view.state.doc;
    for (const e of this.entries) {
      const at = e.started && placed.find((p) => p.key === e.key);
      if (at && doc.nodeAt(at.pos) !== e.fed) {
        this.soon();
        return;
      }
    }
  }

  destroy(): void {
    removeEventListener("message", this.hear);
    this.watcher.disconnect();
    clearTimeout(this.timer);
    this.entries.clear();
  }

  private soon() {
    if (!this.timer) this.timer = window.setTimeout(() => this.feed(), FEED_MS);
  }

  private retheme = () => {
    this.themed = null;
    this.themes++;
    this.soon();
  };

  /** The tokens' values here, as the island's root takes them. */
  private theme(): { values: Record<string, string>; scheme: string } {
    if (!this.themed) {
      const style = getComputedStyle(this.view.dom);
      this.themed = { values: Object.fromEntries(VIEW_TOKENS.map((t) => [t, style.getPropertyValue(t).trim()])), scheme: style.colorScheme };
    }
    return this.themed;
  }

  /** Each started island whose block or theme changed, told again. */
  private feed() {
    this.timer = 0;
    const doc = this.view.state.doc;
    const theme = this.theme();
    for (const e of this.entries) {
      if (!e.started) continue;
      const at = this.placed.find((p) => p.key === e.key);
      const node = at && doc.nodeAt(at.pos);
      if (!node || (node === e.fed && e.theme === this.themes)) continue;
      e.fed = node;
      e.theme = this.themes;
      e.frame.contentWindow?.postMessage({ doklin: "island", type: "data", data: islandData(node), theme: theme.values, scheme: theme.scheme }, "*");
    }
  }

  private hear = (event: MessageEvent) => {
    const said = event.data as { doklin?: unknown; type?: unknown; height?: unknown; row?: unknown; column?: unknown; item?: unknown } | null;
    if (!said || typeof said !== "object" || said.doklin !== "island") return;
    let entry: Entry | undefined;
    for (const e of this.entries) if (e.frame.contentWindow === event.source) entry = e;
    if (!entry) return;
    if (said.type === "ready") {
      // The page is up (again, where the frame was moved and so loaded
      // again): it is given the view's markup, style and script, then its
      // block's data. A page that has started takes no second start.
      entry.started = true;
      delete entry.box.dataset.failed;
      const { style, markup, script } = entry.rule;
      entry.frame.contentWindow?.postMessage({ doklin: "island", type: "start", style, markup, script }, "*");
      entry.fed = null;
      this.feed();
    } else if (said.type === "unsupported") {
      entry.box.dataset.failed = "This drawing needs a newer system to be shown.";
    } else if (said.type === "height") {
      const height = Math.max(0, Math.min(MAX_HEIGHT, Math.ceil(Number(said.height) || 0)));
      this.heights.set(entry.key, height);
      entry.frame.style.height = `${height}px`;
    } else if (said.type === "select") {
      // Only while the person's own click or key in the drawing is fresh:
      // the frame has the focus, and its activation is its page's too,
      // which no script makes. Typing in the note is a key too, but there.
      if (document.activeElement !== entry.frame || !navigator.userActivation?.isActive || !this.view.editable) return;
      const at = this.placed.find((p) => p.key === entry.key);
      const node = at && this.view.state.doc.nodeAt(at.pos);
      const place = node && placeIn(node, at.pos, said);
      if (place === null || place === undefined) return;
      const { state } = this.view;
      this.view.dispatch(state.tr.setSelection(TextSelection.near(state.doc.resolve(place))).scrollIntoView());
      this.view.focus();
    }
  };
}

const islandsOf = (view: EditorView): Islands => {
  let islands = registries.get(view);
  if (!islands) registries.set(view, (islands = new Islands(view)));
  return islands;
};

/** Tell the islands of `view` where their blocks are now. */
export function followIslands(view: EditorView, placed: IslandAt[]): void {
  if (placed.length || registries.has(view)) islandsOf(view).follow(placed);
}

/** The islands of `view` taken away: it is going. */
export function dropIslands(view: EditorView): void {
  registries.get(view)?.destroy();
  registries.delete(view);
}

/** A short stamp of an island's own text: a new one draws a new frame. */
const stamp = (text: string): string => {
  let h = 0;
  for (let i = 0; i < text.length; i++) h = (h * 31 + text.charCodeAt(i)) | 0;
  return (h >>> 0).toString(36);
};

/** The widget an island is drawn as, at `at` (`side`: which way it keeps
 *  to its block as the note changes around it). */
export function islandWidget(at: number, side: number, key: string, rule: IslandRule, page: () => string | undefined): Decoration {
  return Decoration.widget(at, (view) => islandsOf(view).box(key, rule, page()), {
    side,
    key: `island:${key}:${stamp(rule.style + "\0" + rule.markup + "\0" + rule.script)}`,
    ignoreSelection: true,
    // What happens in the frame is the frame's.
    stopEvent: () => true,
    destroy: (box) => {
      const view = boxes.get(box as HTMLElement);
      if (view) registries.get(view)?.drop(box as HTMLElement);
    },
  });
}
