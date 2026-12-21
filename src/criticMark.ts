// CriticMarkup editorial comments — the data model.
//
// A comment thread is a first-class inline mark (`critic_comment`) carried by
// the anchor text; the thread — a stable id plus a flat list of entries
// (opening comment + replies), each with author and time — lives in the
// mark's attributes. CriticMarkup (see criticMarkup.ts for the exact shape)
// is just the on-disk markdown serialization of that mark, handled by a
// remark plugin.
//
// Why a mark and not literal text + decorations: the anchor and its thread
// are then structurally bound. Delete the anchor text and ProseMirror drops
// the mark (and the thread) with it — so "anchor gone → comment gone" is
// automatic, and the right-side rail (derived from collectThreads) just
// reflects the doc.
//
// Why an id: an inline mark can't cross a block boundary, so an anchor
// spanning paragraphs is several mark runs. The shared id groups them back
// into ONE thread — one rail card, one delete — and gives the UI an identity
// that survives edits elsewhere in the document (positions don't).

import { $markSchema, $remark } from "@milkdown/kit/utils";
import { Fragment, type MarkType, type Node as ProseNode } from "@milkdown/kit/prose/model";
import type { EditorState } from "@milkdown/kit/prose/state";
import type { EditorView } from "@milkdown/kit/prose/view";
import {
  CRITIC_BLOCK_RE,
  parseSpans,
  formatThreadSpans,
  newThreadId,
  sanitizeAuthor,
  sanitizeBody,
  type CommentEntry,
} from "./criticMarkup";
import { MD_PERSON, PERSON_NODE } from "./personNode";

export const CRITIC_MARK = "critic_comment";

export type { CommentEntry };

/** Content without its comment marks, all the way down: what leaves a note
 *  through a clipboard. Threads never do. */
export function uncommented(content: Fragment): Fragment {
  const nodes: ProseNode[] = [];
  content.forEach((node) => {
    nodes.push(
      node.isLeaf || node.isText
        ? node.mark(node.marks.filter((mark) => mark.type.name !== CRITIC_MARK))
        : node.copy(uncommented(node.content)),
    );
  });
  return Fragment.fromArray(nodes);
}

function isEntryArray(value: unknown): value is CommentEntry[] {
  return (
    Array.isArray(value) &&
    value.every(
      (e) =>
        e &&
        typeof e === "object" &&
        typeof (e as CommentEntry).author === "string" &&
        typeof (e as CommentEntry).at === "number" &&
        typeof (e as CommentEntry).body === "string",
    )
  );
}

// The inline mark. Its `toDOM` renders the highlight (so no decoration is
// needed for the base highlight), and parse/serialize map it to the
// `criticComment` mdast node produced/consumed by the remark plugin below.
export const criticCommentSchema = $markSchema(CRITIC_MARK, () => ({
  attrs: {
    id: { default: "", validate: "string" },
    comments: {
      default: [],
      validate: (value: unknown) => {
        if (!isEntryArray(value)) throw new RangeError("invalid comment thread");
      },
    },
  },
  // Like a link: typing at the boundary must not extend the comment.
  inclusive: false,
  // Only spans this app stamped with a thread id parse back into comments;
  // arbitrary pasted HTML never becomes a phantom thread.
  parseDOM: [
    {
      tag: "span.critic-anchor[data-comment-id]",
      getAttrs: (dom: HTMLElement) => {
        const id = dom.getAttribute("data-comment-id");
        return id ? { id, comments: [] } : false;
      },
    },
  ],
  toDOM: (mark) => ["span", { class: "critic-anchor", "data-comment-id": mark.attrs.id }],
  parseMarkdown: {
    match: (node: { type: string }) => node.type === "criticComment",
    runner: (state: any, node: any, markType: any) => {
      state.openMark(markType, {
        id: (node.threadId as string) ?? "",
        comments: (node.comments as CommentEntry[]) ?? [],
      });
      state.next(node.children);
      state.closeMark(markType);
    },
  },
  toMarkdown: {
    match: (mark: { type: { name: string } }) => mark.type.name === CRITIC_MARK,
    runner: (state: any, mark: any) => {
      state.withMark(mark, "criticComment", undefined, {
        threadId: mark.attrs.id,
        comments: mark.attrs.comments,
      });
    },
  },
}));

// One unified/remark plugin doing both directions:
//   stringify — render a `criticComment` mdast node as `{==anchor==}` plus
//     its full thread spans, around words only (*A marker holds words*,
//     below). Every run of a multi-block thread writes the
//     thread in full: the serializer is deliberately stateless (milkdown
//     reuses serializer state across runs and may evaluate a node more than
//     once, so any "already written" bookkeeping here mis-fires), and the
//     parse side deduplicates instead.
//   parse — split text nodes matching the CriticMarkup pattern into
//     `criticComment` mdast nodes, unify runs that share a thread id (first
//     run's entries win), resolve bare `{>>#id<<}` refs onto their thread,
//     and unwrap refs whose thread is gone. What a comment says is taken
//     out of the markdown before the parser reads it (`shieldComments`):
//     nothing in a comment is markdown.
// A normal `function` (not an arrow), so `this` is the unified processor.
export function criticComments(this: any) {
  const data = this.data();
  const toMarkdownExtensions =
    data.toMarkdownExtensions || (data.toMarkdownExtensions = []);
  toMarkdownExtensions.push({
    handlers: {
      criticComment(node: any, _parent: any, state: any, info: any) {
        const children: any[] = node.children ?? [];
        // Bold, a link, code or a picture in the run: the comment goes
        // inside every part with words in it, and on nothing else.
        if (!children.every(isWords)) {
          return state.containerPhrasing({ ...node, children: onWords(node, children) }, info);
        }
        // Spaces alone, or nothing: Milkdown writes a mark's edge spaces
        // outside it, so a run that was a space between bold and a link
        // has nothing left. No words, no marker.
        if (!children.some(saysWords)) return state.containerPhrasing(node, info);
        const inner = state.containerPhrasing(node, {
          ...info,
          before: "{==",
          after: "=",
        });
        const id = (node.threadId as string) || newThreadId();
        const spans = formatThreadSpans(id, (node.comments as CommentEntry[]) ?? []);
        return `{==${inner}==}${spans}`;
      },
    },
  });
  // Every parse goes through here: a note read in, one replaced, a paste.
  const parse = this.parser as (((doc: string, file: unknown) => any) & { shielded?: true }) | undefined;
  if (parse && !parse.shielded) {
    const plain = (anchor: string) => isPlainText(parse(`{==${anchor}==}`, undefined));
    const shielded = (doc: string, file: unknown) => {
      const md = String(doc);
      const read = shieldComments(md, plain);
      return placedInNote(parse(read.md, file), md, read.shields);
    };
    shielded.shielded = true as const;
    this.parser = shielded;
  }
  return (tree: any) => {
    splitCriticTextNodes(tree);
    resolveThreadRefs(tree);
    unshieldTree(tree);
  };
}

export const criticRemark = $remark("criticComment", () => criticComments);

/* ---------- A marker holds words ---------- */
//
// A comment is found where `{==anchor==}` is one run of plain text, so a
// marker may hold words and nothing else. Milkdown builds the markdown tree
// with a thread's mark wherever the editor had it: inside bold or a link,
// but also around them (two runs either side of `**` are merged into one
// across it), around code, a picture or a line break, and around a lone
// space it has emptied. Written as it stands, such a run is a marker the
// parser cannot find, and the whole thread shows in the note as text. So
// the writer takes the comment inside every part that has words in it and
// leaves the rest bare: each run of words gets a marker of its own, and the
// thread's id joins them into one thread when the note is read.

/** What the parser reads back as plain words: text, and a mention, which
 *  is written `@` and a name. */
const isWords = (node: any): boolean => node.type === "text" || node.type === MD_PERSON;

/** Whether a part says something: a mention, or text that is not spaces. */
const saysWords = (node: any): boolean => node.type === MD_PERSON || /\S/.test(node.value ?? "");

/** `children`, with `comment` around each run of words in them only, and
 *  a run's edge spaces outside it, as Milkdown writes a mark's. */
function onWords(comment: any, children: any[]): any[] {
  const out: any[] = [];
  let words: any[] = [];
  const close = () => {
    if (words.length === 0) return;
    const run = words;
    words = [];
    const edge = (node: any, at: RegExp): string => (node.type === "text" ? at.exec(node.value)![0] : "");
    const lead = edge(run[0], /^\s*/);
    if (lead) run[0] = { ...run[0], value: run[0].value.slice(lead.length) };
    const end = run.length - 1;
    const trail = edge(run[end], /\s*$/);
    if (trail) run[end] = { ...run[end], value: run[end].value.slice(0, -trail.length) };
    if (lead) out.push({ type: "text", value: lead });
    out.push({ ...comment, children: run });
    if (trail) out.push({ type: "text", value: trail });
  };
  for (const child of children) {
    if (isWords(child)) {
      words.push(child);
      continue;
    }
    close();
    out.push(Array.isArray(child.children) ? { ...child, children: onWords(comment, child.children) } : child);
  }
  close();
  return out;
}

/* ---------- Nothing in a comment is markdown ---------- */
//
// In the editor's markdown a thread's entries sit inline, `{>>…<<}`, in the
// paragraph of their anchor, and a comment is found where the whole of it
// is one run of text. A comment that says a web address, an email address,
// `*this*` or a link would be cut up by the markdown parser before it was
// found, and lost. So before the parser reads a note, what each span says
// is written as a shield: a private-use character, the words in hex, the
// character again. Nothing in that is markdown. The tree pass reads the
// words back for the comments it finds, and puts every other shield back
// as the words it stood for (in code, where a comment is only text).
//
// Shielded only where it can be a comment: after an anchor that is plain
// words (anything else in an anchor already keeps a comment from being
// found, and is left for markdown as it always was), and never across a
// blank line, which ends a paragraph.
//
// A shield is longer than the words it stands for, so the parser places
// every part after one further on than the note has it. Its tree is the
// note's, though, and is read against the note: Milkdown takes each bold's
// and italic's marker from the note's text at the place the tree gives
// (`remarkMarker`), and from a place a shield moved it reads a letter, a
// dot or nothing, and the next write puts that in place of the stars. So
// every place in the tree is taken back to the note's own
// (`placedInNote`) before anything reads it.

const SHIELD = "\u{E001}";
const SHIELDED_RE = /\u{E001}((?:[0-9a-f]{4})*)\u{E001}/gu;
const SPAN_SAID_RE = /\{>>([\s\S]*?)<<\}/g;
const BLANK_LINE_RE = /\n[ \t]*\n/;

const toHex = (text: string): string => {
  let hex = "";
  for (let i = 0; i < text.length; i += 1) hex += text.charCodeAt(i).toString(16).padStart(4, "0");
  return hex;
};

const fromHex = (hex: string): string => {
  let text = "";
  for (let i = 0; i < hex.length; i += 4) text += String.fromCharCode(parseInt(hex.slice(i, i + 4), 16));
  return text;
};

/** One shield in the markdown the parser reads: where it starts there and
 *  how long it is, and how long the words it stands for are in the note. */
export type Shield = { at: number; length: number; said: number };

/** Markdown with what each comment says shielded from the parser, and each
 *  shield in it, in order. `plain`: whether an anchor is plain words, one
 *  run of text. */
export function shieldComments(md: string, plain: (anchor: string) => boolean): { md: string; shields: Shield[] } {
  const shields: Shield[] = [];
  if (!md.includes("{>>")) return { md, shields };
  let out = "";
  let taken = 0;
  for (const block of md.matchAll(new RegExp(CRITIC_BLOCK_RE.source, "g"))) {
    const [whole, anchor, spans] = block;
    if (whole.includes(SHIELD) || BLANK_LINE_RE.test(whole) || !plain(anchor)) continue;
    const spansAt = block.index + whole.length - spans.length;
    for (const span of spans.matchAll(SPAN_SAID_RE)) {
      const said = span[1];
      const saidAt = spansAt + span.index + "{>>".length;
      out += md.slice(taken, saidAt);
      const shield = `${SHIELD}${toHex(said)}${SHIELD}`;
      shields.push({ at: out.length, length: shield.length, said: said.length });
      out += shield;
      taken = saidAt + said.length;
    }
  }
  return { md: out + md.slice(taken), shields };
}

/** `tree`, read from the shielded copy of `md`, with every place in it
 *  taken back to `md`'s own: offset, line and column, as the parser counts
 *  them. A place inside a shield (none is: a shield holds no markdown, so
 *  no part starts or ends in one) goes to the same place in the words. */
export function placedInNote<T>(tree: T, md: string, shields: readonly Shield[]): T {
  if (shields.length === 0) return tree;
  // Where each shield ends in what was read, and how much longer than its
  // words all shields up to and with it are.
  const ends: number[] = [];
  const longer: number[] = [];
  let grown = 0;
  for (const s of shields) {
    grown += s.length - s.said;
    ends.push(s.at + s.length);
    longer.push(grown);
  }
  const lines = lineStarts(md);
  const inNote = (offset: number): number => {
    // The shields that end at or before `offset`: all of them move it.
    const before = lastAtMost(ends, offset) + 1;
    const moved = before === 0 ? 0 : longer[before - 1];
    const inside = shields[before];
    if (inside && inside.at < offset) return inside.at - moved + Math.min(offset - inside.at, inside.said);
    return offset - moved;
  };
  const place = (point: any) => {
    if (!point || typeof point.offset !== "number") return;
    const offset = inNote(point.offset);
    const line = lastAtMost(lines, offset);
    point.offset = offset;
    point.line = line + 1;
    point.column = offset - lines[line] + 1;
  };
  const walk = (node: any) => {
    if (!node || typeof node !== "object") return;
    place(node.position?.start);
    place(node.position?.end);
    if (Array.isArray(node.children)) for (const child of node.children) walk(child);
  };
  walk(tree);
  return tree;
}

/** Where each line of `md` starts. A line ends at `\r\n`, `\r` or `\n`, as
 *  the parser reads them. */
function lineStarts(md: string): number[] {
  const starts = [0];
  for (const end of md.matchAll(/\r\n?|\n/g)) starts.push(end.index + end[0].length);
  return starts;
}

/** The index of the last of `sorted` at most `value`; -1 when none is. */
function lastAtMost(sorted: readonly number[], value: number): number {
  let low = 0;
  let high = sorted.length;
  while (low < high) {
    const mid = (low + high) >> 1;
    if (sorted[mid] <= value) low = mid + 1;
    else high = mid;
  }
  return low - 1;
}

/** Text with every shield in it back as the words it stood for. */
export const unshield = (text: string): string =>
  text.includes(SHIELD) ? text.replace(SHIELDED_RE, (_shield, hex: string) => fromHex(hex)) : text;

/** Whether a parsed anchor is one paragraph of one run of text. */
function isPlainText(tree: any): boolean {
  const blocks = tree?.children;
  if (!Array.isArray(blocks) || blocks.length !== 1 || blocks[0].type !== "paragraph") return false;
  const runs = blocks[0].children;
  return Array.isArray(runs) && runs.length === 1 && runs[0].type === "text";
}

/** Every shield no comment took, back as its words: in code, in html, in a
 *  link's address, in text that is no comment after all. */
function unshieldTree(node: any): void {
  if (!node || typeof node !== "object") return;
  for (const key of Object.keys(node)) {
    if (key !== "type" && typeof node[key] === "string") node[key] = unshield(node[key]);
  }
  if (Array.isArray(node.children)) for (const child of node.children) unshieldTree(child);
}

// Walk the mdast tree and split every `text` node whose value contains the
// CriticMarkup pattern into [text, criticComment, text, …]. Hand-rolled
// (rather than pulling in mdast-util-find-and-replace) so we add no new
// dependency; it only ever touches plain text nodes, leaving
// code/inlineCode/html untouched.
function splitCriticTextNodes(node: any): void {
  if (!node || !Array.isArray(node.children)) return;
  const next: any[] = [];
  for (const child of node.children) {
    if (child && child.type === "text" && typeof child.value === "string") {
      next.push(...splitCriticText(child.value));
    } else {
      splitCriticTextNodes(child);
      next.push(child);
    }
  }
  node.children = next;
}

function splitCriticText(value: string): any[] {
  const re = new RegExp(CRITIC_BLOCK_RE.source, "g");
  const out: any[] = [];
  let last = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(value)) !== null) {
    if (m.index > last) out.push({ type: "text", value: value.slice(last, m.index) });
    const parsed = parseSpans(unshield(m[2]));
    const node: any = {
      type: "criticComment",
      children: [{ type: "text", value: m[1] }],
    };
    if (parsed.kind === "ref") {
      node.refId = parsed.id;
    } else {
      node.threadId = parsed.id; // null = hand-written span, id assigned below
      node.comments = parsed.comments;
    }
    out.push(node);
    last = m.index + m[0].length;
    if (re.lastIndex === m.index) re.lastIndex++;
  }
  if (out.length === 0) return [{ type: "text", value }];
  if (last < value.length) out.push({ type: "text", value: value.slice(last) });
  return out;
}

// Second parse pass: roots register their thread (several runs may carry the
// same id — the serializer writes multi-block threads in full on every run —
// and the first one wins), hand-written spans get a fresh id, refs adopt their
// root's thread. A ref whose root no longer exists (e.g. the root paragraph
// was deleted in another editor) unwraps to plain text rather than surviving
// as an empty ghost comment.
function resolveThreadRefs(tree: any): void {
  const threads = new Map<string, CommentEntry[]>();
  visit(tree, (node) => {
    if (node.type !== "criticComment" || node.refId) return undefined;
    if (!node.threadId) node.threadId = newThreadId();
    const known = threads.get(node.threadId);
    if (known === undefined) threads.set(node.threadId, node.comments ?? []);
    else node.comments = known;
    return undefined;
  });
  visit(tree, (node) => {
    if (node.type !== "criticComment" || !node.refId) return undefined;
    const comments = threads.get(node.refId);
    if (comments === undefined) return node.children ?? [];
    node.threadId = node.refId;
    node.comments = comments;
    delete node.refId;
    return undefined;
  });
}

// Depth-first walk; `fn` may return a replacement array for the visited node
// (used to unwrap a node into its children).
function visit(node: any, fn: (node: any) => any[] | undefined): void {
  if (!node || !Array.isArray(node.children)) return;
  const next: any[] = [];
  for (const child of node.children) {
    visit(child, fn);
    const replacement = fn(child);
    if (replacement) next.push(...replacement);
    else next.push(child);
  }
  node.children = next;
}

/* ---------- Reading threads out of the document ---------- */

export type ThreadRange = { from: number; to: number };

// One comment thread as the rail sees it: the shared id, the entries, and
// every anchor run (usually one; several when the anchor crosses blocks).
export type DocThread = {
  id: string;
  comments: CommentEntry[];
  ranges: ThreadRange[];
};

/** Each document's threads, as last read off it. A document never changes,
 *  so neither do its threads: asked again (the rail asks whenever the note
 *  changes height, which a long table does as its rows are first drawn),
 *  the walk through every node of the note is not made again. */
const threadsOf = new WeakMap<ProseNode, readonly DocThread[]>();

// Walk the doc collecting every `critic_comment` run, grouped by thread id in
// document order. Contiguous runs merge; runs separated by other content or
// block boundaries stay separate ranges of the same thread. The answer is
// the document's own: read, never changed.
export function collectThreads(doc: ProseNode): readonly DocThread[] {
  let threads = threadsOf.get(doc);
  if (!threads) threadsOf.set(doc, (threads = readThreads(doc)));
  return threads;
}

function readThreads(doc: ProseNode): DocThread[] {
  const markType = doc.type.schema.marks[CRITIC_MARK];
  if (!markType) return [];
  const byId = new Map<string, DocThread>();
  const order: DocThread[] = [];
  doc.descendants((node, pos) => {
    if (!node.isText) return undefined;
    const mark = node.marks.find((m) => m.type === markType);
    if (!mark) return undefined;
    const id = (mark.attrs.id as string) || "";
    const comments = (mark.attrs.comments as CommentEntry[]) ?? [];
    let thread = byId.get(id);
    if (!thread) {
      thread = { id, comments, ranges: [] };
      byId.set(id, thread);
      order.push(thread);
    } else if (comments.length > thread.comments.length) {
      // Defensive: if runs of one thread ever disagree, the fuller copy wins.
      thread.comments = comments;
    }
    const from = pos;
    const to = pos + node.nodeSize;
    const last = thread.ranges[thread.ranges.length - 1];
    if (last && last.to === from) last.to = to;
    else thread.ranges.push({ from, to });
    return undefined;
  });
  return order;
}

export function getThread(state: EditorState, id: string): DocThread | null {
  return collectThreads(state.doc).find((t) => t.id === id) ?? null;
}

/* ---------- Mutations (thin transaction wrappers) ---------- */
//
// Every mutation resolves the thread's ranges from the CURRENT document at
// dispatch time — never from cached positions — so stale UI state can't
// mangle a different part of the doc.

function markTypeOf(view: EditorView) {
  return view.state.schema.marks[CRITIC_MARK];
}

// Replace a thread's entries across all of its runs. addMark on an already
// marked range swaps the mark in place (same type replaces), and it doesn't
// move positions, so one transaction can cover every range as scanned.
function setThreadComments(view: EditorView, id: string, comments: CommentEntry[]): void {
  const thread = getThread(view.state, id);
  if (!thread) return;
  const mt = markTypeOf(view);
  const tr = view.state.tr;
  for (const r of thread.ranges) tr.addMark(r.from, r.to, mt.create({ id, comments }));
  view.dispatch(tr);
}

/** The words between `from` and `to`, where a comment can be: text that is
 *  not code, and mentions. A comment on code or a picture would not be kept
 *  (*A marker holds words*, above). */
function wordsBetween(doc: ProseNode, from: number, to: number, mt: MarkType): { ranges: ThreadRange[]; said: boolean } {
  const ranges: ThreadRange[] = [];
  let said = false;
  doc.nodesBetween(from, to, (node, pos, parent) => {
    if (!node.isInline) return true;
    const words = node.isText ? !node.marks.some((m) => m.type.spec.code) : node.type.name === PERSON_NODE;
    if (!words || !parent?.type.allowsMarkType(mt)) return false;
    const range = { from: Math.max(from, pos), to: Math.min(to, pos + node.nodeSize) };
    said ||= !node.isText || /\S/.test((node.text ?? "").slice(range.from - pos, range.to - pos));
    const last = ranges[ranges.length - 1];
    if (last && last.to === range.from) last.to = range.to;
    else ranges.push(range);
    return false;
  });
  return { ranges, said };
}

/** Whether a comment can be put between `from` and `to`: there are words
 *  there. */
export function wordsIn(state: EditorState, from: number, to: number): boolean {
  const mt = state.schema.marks[CRITIC_MARK];
  return !!mt && from < to && wordsBetween(state.doc, from, to, mt).said;
}

// Put a new thread on the words of the current selection, or on the words
// of `on` where the selection is not what says them (a sheet's cell
// selected whole, sheetTools.ts), its opening entry an empty draft by
// `author` (the card opens for typing; an abandoned draft is discarded on
// commit). Null, and nothing done, when there are no words there: it is
// empty, spaces, code or a picture. Returns the new id.
export function createThread(view: EditorView, author: string, on?: ThreadRange): string | null {
  const { from, to } = on ?? view.state.selection;
  if (from >= to) return null;
  const mt = markTypeOf(view);
  const words = wordsBetween(view.state.doc, from, to, mt);
  if (!words.said) return null;
  const id = newThreadId();
  const entry: CommentEntry = { author: sanitizeAuthor(author), at: Date.now(), body: "" };
  const mark = mt.create({ id, comments: [entry] });
  const tr = view.state.tr;
  for (const r of words.ranges) tr.addMark(r.from, r.to, mark);
  view.dispatch(tr);
  return id;
}

// Rewrite one entry's body. Filling an empty draft freshens the timestamp
// (the comment "happens" when it's committed); editing later keeps the
// original time.
export function updateCommentBody(
  view: EditorView,
  id: string,
  index: number,
  body: string,
): void {
  const thread = getThread(view.state, id);
  const entry = thread?.comments[index];
  if (!thread || !entry) return;
  const next = thread.comments.slice();
  next[index] = {
    ...entry,
    body: sanitizeBody(body),
    at: entry.body === "" ? Date.now() : entry.at,
  };
  setThreadComments(view, id, next);
}

// Append a reply (threads are flat: one level of replies under the opener).
export function addReply(view: EditorView, id: string, author: string, body: string): void {
  const thread = getThread(view.state, id);
  const clean = sanitizeBody(body);
  if (!thread || !clean) return;
  setThreadComments(view, id, [
    ...thread.comments,
    { author: sanitizeAuthor(author), at: Date.now(), body: clean },
  ]);
}

// Remove one reply. Deleting the opener is deleteThread's job — the thread
// has no meaning without it.
export function deleteReply(view: EditorView, id: string, index: number): void {
  const thread = getThread(view.state, id);
  if (!thread || index <= 0 || index >= thread.comments.length) return;
  setThreadComments(
    view,
    id,
    thread.comments.filter((_, i) => i !== index),
  );
}

// Adopt externally-arrived thread bodies (cloud sync delivering a teammate's
// reply through the entity meta file) into the open document IN PLACE: swap
// each thread's mark attrs without touching text or caret. Ids absent from
// `bodies` are left alone — thread deletion travels through the markdown
// side (the marker), never through a body refresh. Kept out of the undo
// history: ⌘Z must not revert a teammate's comment into oblivion.
export function refreshThreadBodies(
  view: EditorView,
  bodies: Map<string, CommentEntry[]>,
): void {
  const mt = markTypeOf(view);
  const tr = view.state.tr;
  let touched = false;
  for (const t of collectThreads(view.state.doc)) {
    const next = bodies.get(t.id);
    if (!next || JSON.stringify(next) === JSON.stringify(t.comments)) continue;
    for (const r of t.ranges) tr.addMark(r.from, r.to, mt.create({ id: t.id, comments: next }));
    touched = true;
  }
  if (!touched) return;
  tr.setMeta("addToHistory", false);
  view.dispatch(tr);
}

// Delete a whole thread: remove the mark from every run — the anchor text
// stays in the document. Undo (⌘Z) brings the thread back.
export function deleteThread(view: EditorView, id: string): void {
  const thread = getThread(view.state, id);
  if (!thread) return;
  const mt = markTypeOf(view);
  const tr = view.state.tr;
  for (const r of thread.ranges) tr.removeMark(r.from, r.to, mt);
  view.dispatch(tr);
}
