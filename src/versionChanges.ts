// What putting an old version back would change, shown in the version itself
// (VersionPreview.tsx, *Show changes*): the version as it was, with the
// blocks and the words that would come back marked, and in their places the
// ones of the document as it is now that would go away.
//
// It is one document to read, woven of both: every block of the old version
// in its order, and after the ones a run of today's replaced, that run. So a
// diagram, a table or a picture that would go is drawn as it is now, by the
// same editor. A paragraph that says nearly the same on both sides is one
// paragraph, its words woven the same way; a list, a quote or a table is
// woven item by item. Nothing of it is ever written: the editor is
// read-only, and a restore puts the version's own text back.
//
// The iPhone marks a version the same way, by its own blocks
// (ios/DoklinKit/Sources/DoklinKit/Markdown/VersionChanges.swift): change
// both.

import { parserCtx } from "@milkdown/kit/core";
import type { Ctx } from "@milkdown/kit/ctx";
import { Fragment, type Node as ProseNode } from "@milkdown/kit/prose/model";
import { Plugin, PluginKey } from "@milkdown/kit/prose/state";
import { Decoration, DecorationSet, type EditorView } from "@milkdown/kit/prose/view";
import { $prose } from "@milkdown/kit/utils";
import { hunksOf } from "./diff";
import { PART } from "./viewSections";

/** What a place in the woven document is: of the old version alone, so a
 *  restore brings it back, or of the document now alone, so it goes away. */
export type Fate = "back" | "gone";
/** `block`: whole blocks, `joined` to one of the same fate right above. */
export type Span = { from: number; to: number; fate: Fate; block: boolean; joined: boolean };
export type Woven = { doc: ProseNode; spans: Span[] };

/** What the reader is told of a comparison: the same words on both sides,
 *  changes marked, or too many of them to mark. */
export type Changes = "none" | "marked" | "too-many";

/** Attrs a reader never sees, by node: spellings of the Markdown, and what
 *  the editor works out of a note's words and its order. */
const UNSEEN: Record<string, string[]> = {
  heading: ["id"],
  list_item: ["label", "spread"],
  bullet_list: ["spread", "marker"],
  ordered_list: ["spread", "delimiter"],
  callout: ["marker", "gap"],
  table: ["aligned"],
  table_header: ["colwidth"],
  table_cell: ["colwidth"],
};

/** How alike two blocks must be to be one block that changed: the share of
 *  their words both have. */
const ALIKE = 0.5;
/** A run of this many blocks against that many is not searched for pairs. */
const MOST_PAIRS = 400;

const attrsSeen = (node: ProseNode): string => {
  const unseen = UNSEEN[node.type.name] ?? [];
  return JSON.stringify(Object.entries(node.attrs).filter(([name]) => !unseen.includes(name)));
};

/** What a block shows, as one string: two that show the same are the same. */
const keys = new WeakMap<ProseNode, string>();
function keyOf(node: ProseNode): string {
  let key = keys.get(node);
  if (key === undefined) {
    const marks = node.marks.map((m) => `${m.type.name}${JSON.stringify(m.attrs)}`).join("");
    const inside: string[] = [];
    node.forEach((child) => inside.push(keyOf(child)));
    key = `${node.type.name}${attrsSeen(node)}${marks}(${node.isText ? JSON.stringify(node.text) : inside.join()})`;
    keys.set(node, key);
  }
  return key;
}

/** A block's children. A named block's part (viewSections.ts) is the block:
 *  the plain note doesn't show its name. */
function childrenOf(node: ProseNode): ProseNode[] {
  const out: ProseNode[] = [];
  node.forEach((child) => out.push(child.type.name === PART && child.firstChild ? child.firstChild : child));
  return out;
}

const words = (node: ProseNode): string[] => node.textBetween(0, node.content.size, " ", " ").match(/[\p{L}\p{N}]+/gu) ?? [];

/** The share of two blocks' words both have: 0 to 1. */
function alike(a: ProseNode, b: ProseNode): number {
  if (a.type !== b.type || a.isAtom || a.type.spec.code || attrsSeen(a) !== attrsSeen(b)) return 0;
  const [mine, theirs] = [words(a), words(b)];
  if (mine.length + theirs.length === 0) return 0;
  const left = new Map<string, number>();
  for (const w of mine) left.set(w, (left.get(w) ?? 0) + 1);
  let both = 0;
  for (const w of theirs) {
    const n = left.get(w) ?? 0;
    if (n > 0) {
      both += 1;
      left.set(w, n - 1);
    }
  }
  return (2 * both) / (mine.length + theirs.length);
}

/** Which of `b` each of `a` turned into, in order, so that together they
 *  are the most alike: the indexes of `b`, or -1. */
function pairs(a: ProseNode[], b: ProseNode[]): number[] {
  const none = a.map(() => -1);
  if (a.length * b.length > MOST_PAIRS) return none;
  const score = a.map((x) => b.map((y) => alike(x, y)));
  const best = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0));
  for (let i = a.length - 1; i >= 0; i -= 1) {
    for (let j = b.length - 1; j >= 0; j -= 1) {
      const pair = score[i][j] >= ALIKE ? score[i][j] + best[i + 1][j + 1] : 0;
      best[i][j] = Math.max(pair, best[i + 1][j], best[i][j + 1]);
    }
  }
  for (let i = 0, j = 0; i < a.length && j < b.length; ) {
    if (score[i][j] >= ALIKE && best[i][j] === score[i][j] + best[i + 1][j + 1]) none[i++] = j++;
    else if (best[i][j] === best[i + 1][j]) i += 1;
    else j += 1;
  }
  return none;
}

/** Blocks or words put one after another, with what becomes of each. */
class Weaving {
  readonly nodes: ProseNode[] = [];
  readonly spans: Span[] = [];
  /** `at`: where the first of them will stand. */
  constructor(private at: number, private readonly block: boolean) {}

  /** Where the next one will stand. */
  get end(): number {
    return this.at;
  }

  put(node: ProseNode, fate: Fate | null = null, inside: Span[] = []): void {
    const to = this.at + node.nodeSize;
    if (fate) {
      const last = this.spans[this.spans.length - 1];
      const joined = last !== undefined && last.to === this.at && last.fate === fate;
      if (joined && !this.block) last.to = to;
      else this.spans.push({ from: this.at, to, fate, block: this.block, joined });
    }
    this.spans.push(...inside);
    this.nodes.push(node);
    this.at = to;
  }
}

/** A block's inline content as words, spaces, signs and things, each a node
 *  with its marks. */
function pieces(node: ProseNode): ProseNode[] {
  const out: ProseNode[] = [];
  node.forEach((child) => {
    if (!child.isText) out.push(child);
    else for (const word of child.text!.match(/[\p{L}\p{N}]+|\s+|[^\p{L}\p{N}\s]/gu) ?? []) out.push(child.type.schema.text(word, child.marks));
  });
  return out;
}

const isSpace = (node: ProseNode) => node.isText && /^\s+$/.test(node.text!);

/** Two versions of one block of words, woven: what goes, then what comes
 *  back in its place. Changes with nothing but a space between them are one
 *  change, which reads as words replaced and not as a word at a time. */
function weaveWords(then: ProseNode, now: ProseNode, at: number): Weaving | null {
  const [a, b] = [pieces(then), pieces(now)];
  const found = hunksOf(a.map(keyOf), b.map(keyOf));
  if (!found) return null;
  const hunks: typeof found = [];
  for (const h of found) {
    const last = hunks[hunks.length - 1];
    if (last && a.slice(last.at + last.len, h.at).every(isSpace)) {
      last.len = h.at + h.len - last.at;
      last.put = h.from + h.put - last.from;
      // One change made of two can take in what both sides end with.
      while (last.len > 0 && last.put > 0 && keyOf(a[last.at + last.len - 1]) === keyOf(b[last.from + last.put - 1])) {
        last.len -= 1;
        last.put -= 1;
      }
    } else hunks.push({ ...h });
  }
  const out = new Weaving(at, false);
  let i = 0;
  for (const h of hunks) {
    for (; i < h.at; i += 1) out.put(a[i]);
    for (const piece of b.slice(h.from, h.from + h.put)) out.put(piece, "gone");
    for (; i < h.at + h.len; i += 1) out.put(a[i], "back");
  }
  for (; i < a.length; i += 1) out.put(a[i]);
  return out;
}

/** Two versions of one block: as one, with what changed inside it marked;
 *  null when it has to be the two whole blocks. */
function weaveBlock(then: ProseNode, now: ProseNode, at: number): { node: ProseNode; spans: Span[] } | null {
  const role = then.type.spec.tableRole as string | undefined;
  const [a, b] = [childrenOf(then), childrenOf(now)];
  const inside = then.inlineContent
    ? weaveWords(then, now, at + 1)
    : role === undefined || role === "table"
      ? weaveBlocks(a, b, at + 1)
      : weaveEach(a, b, at + 1);
  if (!inside) return null;
  const content = Fragment.fromArray(inside.nodes);
  if (!then.type.validContent(content)) return null;
  // A table's rows are all as long as each other.
  if (role === "table" && new Set(inside.nodes.map((row) => row.childCount)).size > 1) return null;
  return { node: then.copy(content), spans: inside.spans };
}

/** The cells of two versions of a row, or what is in two of a cell: each
 *  woven with the one in its place, however little the two are alike. */
function weaveEach(a: ProseNode[], b: ProseNode[], at: number): Weaving | null {
  if (a.length !== b.length || a.some((node, i) => node.type !== b[i].type)) return null;
  const out = new Weaving(at, true);
  for (const [i, node] of a.entries()) {
    const one = weaveBlock(node, b[i], out.end);
    if (!one) return null;
    out.put(one.node, null, one.spans);
  }
  return out;
}

function weaveBlocks(a: ProseNode[], b: ProseNode[], at: number): Weaving | null {
  const hunks = hunksOf(a.map(keyOf), b.map(keyOf));
  if (!hunks) return null;
  const out = new Weaving(at, true);
  let i = 0;
  for (const h of hunks) {
    for (; i < h.at; i += 1) out.put(a[i]);
    const theirs = b.slice(h.from, h.from + h.put);
    const became = pairs(a.slice(h.at, h.at + h.len), theirs);
    let next = 0;
    for (let n = 0; n <= h.len; n += 1) {
      // Up to the next block that is in both: what comes back, then what goes.
      const j = n < h.len ? became[n] : theirs.length;
      if (n < h.len && j < 0) {
        out.put(a[i++], "back");
        continue;
      }
      for (; next < j; next += 1) out.put(theirs[next], "gone");
      if (n === h.len) break;
      const one = weaveBlock(a[i], theirs[j], out.end);
      if (one) out.put(one.node, null, one.spans);
      else {
        out.put(a[i], "back");
        out.put(theirs[j], "gone");
      }
      i += 1;
      next = j + 1;
    }
  }
  for (; i < a.length; i += 1) out.put(a[i]);
  return out;
}

/** A note's blocks, without the empty line the editor keeps at the end. */
function blocksOf(doc: ProseNode): ProseNode[] {
  const out = childrenOf(doc);
  const last = out[out.length - 1];
  return out.length > 1 && last.type.name === "paragraph" && last.content.size === 0 ? out.slice(0, -1) : out;
}

/** The version `then` with what differs from `now` woven into it; null when
 *  the two are too far apart to compare. */
export function weave(then: ProseNode, now: ProseNode): Woven | null {
  const woven = weaveBlocks(blocksOf(then), blocksOf(now), 0);
  return woven && { doc: then.copy(Fragment.fromArray(woven.nodes)), spans: woven.spans };
}

/* ---------- In the editor ---------- */

const changesKey = new PluginKey<{ then: ProseNode | null; marks: DecorationSet }>("versionChanges");

const markOf = (span: Span): Decoration => {
  const name = `dk-${span.fate}${span.joined && span.block ? " dk-joined" : ""}`;
  return span.block ? Decoration.node(span.from, span.to, { class: name }) : Decoration.inline(span.from, span.to, { class: name });
};

export const versionChangesPlugin = $prose(
  () =>
    new Plugin({
      key: changesKey,
      state: {
        init: () => ({ then: null, marks: DecorationSet.empty }),
        apply: (tr, was) => tr.getMeta(changesKey) ?? (tr.docChanged ? { ...was, marks: was.marks.map(tr.mapping, tr.doc) } : was),
      },
      props: { decorations: (state) => changesKey.getState(state)?.marks },
    }),
);

/**
 * Show in `view`, a read-only editor made of an old version, what differs
 * between it and `now`, the document's Markdown as it is; with null, the
 * version alone again. Answers what there was to show; null when that was
 * nothing but taking the marks away.
 */
export function showChanges(ctx: Ctx, view: EditorView, now: string | null): Changes | null {
  const was = changesKey.getState(view.state);
  if (now === null && !was?.then) return null;
  const then = was?.then ?? view.state.doc;
  const woven = now === null ? null : weave(then, ctx.get(parserCtx)(now));
  const marked = woven !== null && woven.spans.length > 0;
  const shown = marked ? woven.doc : then;
  const tr = view.state.tr.setMeta("addToHistory", false);
  if (!shown.eq(view.state.doc)) tr.replaceWith(0, view.state.doc.content.size, shown.content);
  view.dispatch(tr.setMeta(changesKey, { then, marks: marked ? DecorationSet.create(tr.doc, woven.spans.map(markOf)) : DecorationSet.empty }));
  if (now === null) return null;
  return woven === null ? "too-many" : marked ? "marked" : "none";
}
