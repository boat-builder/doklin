// SPIKE (custom views, never merged): islands, the one place a view's
// script runs.
//
// An island is a frame beside the block it reads. The frame is a page of
// the app's own (`IslandHost.page`: /app/island in a browser), served with
// a policy that seals it: sandboxed, so it runs under an origin that is
// nobody's, with no storage and no sign-in, and allowed to load or send
// nothing. The page around it decides where the frame may go: a browser's
// `frame-src 'self'` keeps it from navigating itself away with the block's
// data. Never srcdoc: a srcdoc frame is held to the page's own policy,
// which lets no script written into it run.
//
// The frame is told the view's markup, style and script once, then the
// block's data whenever it changes. It says back only a height, or a place
// in the data to put the caret.

import type { Node as ProseNode } from "@milkdown/kit/prose/model";
import { TextSelection } from "@milkdown/kit/prose/state";
import { Decoration, type EditorView } from "@milkdown/kit/prose/view";
import { cellNumber, type ViewRule } from "./viewFormat";

export type IslandHost = {
  /** The address of the sealed page an island is drawn in. */
  page: string;
};

type IslandRule = Extract<ViewRule, { kind: "island" }>;

/** The tokens an island is handed, so it follows light, paper and dark. */
const TOKENS = ["--text-1", "--text-2", "--text-3", "--accent", "--accent-wash", "--link", "--sheet", "--raised", "--sunken", "--border", "--dg-ink", "--dg-ink-2", "--dg-grid", "--dg-cat-1", "--dg-cat-2", "--dg-cat-3", "--dg-cat-4"];

type Entry = { frame: HTMLIFrameElement; box: HTMLElement; ready: boolean; sent: string; source: number };
const islands = new Map<string, Entry>();

/** A block's data as an island hears it: a table's columns and rows, a
 *  number wherever a cell holds only one; anything else, its text. */
export function blockData(node: ProseNode): unknown {
  if (node.type.name === "table") {
    const rows: (string | number)[][] = [];
    node.forEach((row) => {
      const cells: (string | number)[] = [];
      row.forEach((cell) => {
        const text = cell.textContent.trim();
        cells.push(cellNumber(text) ?? text);
      });
      rows.push(cells);
    });
    return { columns: rows[0]?.map(String) ?? [], rows: rows.slice(1) };
  }
  return { text: node.textContent };
}

const stamp = (text: string): string => {
  let h = 0;
  for (let i = 0; i < text.length; i++) h = (h * 31 + text.charCodeAt(i)) | 0;
  return h.toString(36);
};

export function islandWidget(host: IslandHost, at: number, key: string, rule: IslandRule, source: number): Decoration {
  return Decoration.widget(
    at,
    (view) => {
      const box = document.createElement("div");
      box.className = "dk-island";
      box.contentEditable = "false";
      const frame = document.createElement("iframe");
      frame.setAttribute("sandbox", "allow-scripts");
      frame.setAttribute("title", "A drawing made from this note's data");
      frame.setAttribute("referrerpolicy", "no-referrer");
      frame.src = host.page;
      box.append(frame);
      islands.set(key, { frame, box, ready: false, sent: "", source });
      watch(view);
      setTimeout(() => {
        const e = islands.get(key);
        if (e && !e.ready && box.isConnected) box.dataset.failed = "This drawing could not start here.";
      }, 4000);
      return box;
    },
    { side: -1, key: `island:${key}:${stamp(rule.style + rule.markup + rule.script)}`, ignoreSelection: true, stopEvent: () => true, rule } as never,
  );
}

const watching = new WeakSet<EditorView>();

function watch(view: EditorView) {
  if (watching.has(view)) return;
  watching.add(view);
  addEventListener("message", (event) => hear(view, event));
}

function themeOf(dom: HTMLElement): Record<string, string> {
  const style = getComputedStyle(dom);
  return Object.fromEntries(TOKENS.map((t) => [t, style.getPropertyValue(t).trim()]));
}

/** Tell each island its block's data again, where it changed. */
export function feedIslands(view: EditorView, found: { key: string; pos: number; rule: IslandRule }[]): void {
  for (const f of found) {
    const entry = islands.get(f.key);
    if (!entry?.ready) continue;
    const node = view.state.doc.nodeAt(f.pos);
    if (!node) continue;
    entry.source = f.pos;
    const payload = { data: blockData(node), theme: themeOf(view.dom), scheme: getComputedStyle(view.dom).colorScheme, width: entry.box.clientWidth };
    const text = JSON.stringify(payload);
    if (text === entry.sent) continue;
    entry.sent = text;
    entry.frame.contentWindow?.postMessage({ doklin: "island", type: "data", payload }, "*");
  }
}

function hear(view: EditorView, event: MessageEvent) {
  const message = event.data as { doklin?: string; type?: string; height?: number; row?: number; column?: number } | null;
  if (!message || message.doklin !== "island") return;
  const found = [...islands].find(([, e]) => e.frame.contentWindow === event.source);
  if (!found) return;
  const [key, entry] = found;
  if (message.type === "ready") {
    // The page is up: give it the view's markup, style and script.
    const rule = ruleOf(view, key);
    if (!rule) return;
    entry.ready = true;
    entry.sent = "";
    entry.frame.contentWindow?.postMessage({ doklin: "island", type: "start", style: rule.style, markup: rule.markup, script: rule.script }, "*");
    view.dispatch(view.state.tr.setMeta("dk-island-feed", true));
  } else if (message.type === "height") {
    entry.frame.style.height = `${Math.max(40, Math.min(Number(message.height) || 0, 900))}px`;
  } else if (message.type === "select") {
    // The caret goes to the cell the drawing was made from.
    const node = view.state.doc.nodeAt(entry.source);
    if (!node || node.type.name !== "table") return;
    const row = Number(message.row) + 1;
    const column = Number(message.column);
    if (!(row >= 1 && row < node.childCount)) return;
    let pos = entry.source + 1;
    for (let r = 0; r < row; r++) pos += node.child(r).nodeSize;
    const rowNode = node.child(row);
    if (!(column >= 0 && column < rowNode.childCount)) return;
    pos += 1;
    for (let c = 0; c < column; c++) pos += rowNode.child(c).nodeSize;
    view.dispatch(view.state.tr.setSelection(TextSelection.near(view.state.doc.resolve(pos + 2))).scrollIntoView());
    view.focus();
  }
}

function ruleOf(_view: EditorView, key: string): IslandRule | null {
  return rules.get(key) ?? null;
}

const rules = new Map<string, IslandRule>();
/** Islands drawn now, by key, for the page's "ready". */
export function rememberIslands(found: { key: string; rule: IslandRule }[]): void {
  rules.clear();
  for (const f of found) rules.set(f.key, f.rule);
}
