// A Drive file put into a note (docs/drive-plan.md, *Files in notes*): what
// the note's text says of it, and every way the editor writes it.
//
// The text says one of two things, and nothing else is stored:
//
// - `[logo.svg](<Copy link>)`: a link, drawn as a chip (driveLinkChip.ts).
// - `![logo.svg](<Copy link>)` alone in its paragraph: a block
//   (`DRIVE_EMBED`), drawn by driveEmbedView.ts. The words are the file's
//   name; the title holds the block's ratio once it was resized by its
//   corner, as Crepe writes a picture's ("0.60"), and is otherwise absent.
//   Inside a sentence, a list item or a table's cell the same `!` link is
//   `DRIVE_EMBED_INLINE`, drawn as a chip: an embed is always a block.
//
// A picture whose address is no Drive link stays Crepe's. Both nodes are
// read from markdown and written back as the picture they were, so a note
// loaded and saved is the note it was.
//
// Everything here is the editor's own document: no DOM, no backend. The
// iPhone's editor (src/ios-editor/) uses the same module.
//
// The iPhone's reader tells a block from a chip by the same rule, and reads
// the same ratio (`Block.driveEmbed`, `DriveEmbed.ratio`,
// ios/DoklinKit/Sources/DoklinKit/Markdown/Block.swift: change both).

import type { Mark, Node as ProseNode, NodeType } from "@milkdown/kit/prose/model";
import { closeHistory } from "@milkdown/kit/prose/history";
import { NodeSelection, Selection, TextSelection, type Transaction } from "@milkdown/kit/prose/state";
import type { EditorView } from "@milkdown/kit/prose/view";
import { $nodeSchema, $remark } from "@milkdown/kit/utils";
import type { DriveFile } from "./drive";
import { driveLinks, type DriveLinked } from "./driveLinks";
import { driveDestinationOf, driveDestinationUrl } from "./pageLink";

export const DRIVE_EMBED = "drive_embed";
export const DRIVE_EMBED_INLINE = "drive_embed_inline";

/** The two as the markdown tree names them, between the parser and the
 *  schema. */
const MD_EMBED = "driveEmbed";
const MD_EMBED_INLINE = "driveEmbedInline";

const isDriveUrl = (url: unknown): url is string => typeof url === "string" && driveDestinationOf(url) !== null;

export const fileOf = (linked: DriveLinked | undefined): DriveFile | null =>
  linked && (linked.state === "found" || linked.state === "deleted") ? linked.file : null;

/* ---------- The ratio ---------- */

/** How small and how large a block is resized: a part of the size it has
 *  by itself (its own, never wider than the column). */
export const RATIO_MIN = 0.2;

/** The ratio a block's title says: 1 for none, and for a title that is not
 *  a ratio (a picture's title written by hand), which is kept as written. */
export function ratioOf(title: string): number {
  if (!/^\d+(\.\d+)?$/.test(title.trim())) return 1;
  const ratio = Number.parseFloat(title);
  return Number.isFinite(ratio) && ratio > 0 ? Math.min(1, Math.max(RATIO_MIN, ratio)) : 1;
}

/** A ratio as the title holds it, as Crepe writes a picture's: "0.60". A
 *  block at its own size has no title. */
export const ratioTitle = (ratio: number): string => (ratio >= 0.995 ? "" : Math.max(RATIO_MIN, ratio).toFixed(2));

/* ---------- Markdown ---------- */

type MdNode = { type: string; url?: string; alt?: string | null; title?: string | null; children?: MdNode[] };

/** Where a block may stand: the note itself, a quote, a callout. A list
 *  item and a cell begin with words, so a file alone there is a chip. */
const HOLDS_BLOCKS = new Set(["root", "blockquote", "callout"]);

/** Each picture whose address is a Drive link becomes ours: a block where
 *  it is alone in its paragraph, else inline. Whether Crepe's own pass (a
 *  lone picture is its `image-block`) ran before this one or not. */
function placeEmbeds(node: MdNode, parent: MdNode | null): void {
  const picture = { url: node.url, alt: node.alt ?? "", title: node.title ?? "" };
  if (node.type === "image-block" && isDriveUrl(node.url)) {
    if (parent && HOLDS_BLOCKS.has(parent.type)) node.type = MD_EMBED;
    else {
      node.type = "paragraph";
      node.children = [{ type: MD_EMBED_INLINE, ...picture }];
      delete node.url;
      delete node.alt;
      delete node.title;
    }
    return;
  }
  if (node.type === "image" && isDriveUrl(node.url)) {
    node.type = MD_EMBED_INLINE;
    return;
  }
  const only = node.type === "paragraph" && node.children?.length === 1 ? node.children[0] : null;
  if (only && only.type === "image" && isDriveUrl(only.url) && parent && HOLDS_BLOCKS.has(parent.type)) {
    node.type = MD_EMBED;
    node.url = only.url;
    node.alt = only.alt ?? "";
    node.title = only.title ?? "";
    delete node.children;
    return;
  }
  node.children?.forEach((child) => placeEmbeds(child, node));
}

export const driveEmbedRemark = $remark("doklinDriveEmbeds", () => () => (tree: unknown) => placeEmbeds(tree as MdNode, null));

const ATTRS = {
  href: { default: "", validate: "string" },
  name: { default: "", validate: "string" },
  title: { default: "", validate: "string" },
};

const attrsOfMd = (node: MdNode) => ({ href: node.url ?? "", name: node.alt ?? "", title: node.title ?? "" });
const attrsOfDom = (dom: HTMLElement) => ({
  href: dom.getAttribute("href") ?? "",
  name: dom.textContent ?? "",
  title: dom.getAttribute("data-title") ?? "",
});
const pictureOf = (node: ProseNode) => ({ url: node.attrs.href, alt: node.attrs.name, title: node.attrs.title || null });

/** A file as a block of the note. */
export const driveEmbedSchema = $nodeSchema(DRIVE_EMBED, () => ({
  group: "block",
  atom: true,
  selectable: true,
  draggable: true,
  isolating: true,
  marks: "",
  attrs: ATTRS,
  // What a search and a copy of plain text read it as.
  leafText: (node: ProseNode) => node.attrs.name,
  // Outside the app it is a link to the file; only this app's reads back
  // as a block.
  parseDOM: [{ tag: "p[data-drive-embed]", getAttrs: (dom: HTMLElement) => attrsOfDom(dom.querySelector("a") ?? dom) }],
  toDOM: (node: ProseNode) => [
    "p",
    { "data-drive-embed": "" },
    ["a", { href: node.attrs.href, "data-title": node.attrs.title }, node.attrs.name],
  ],
  parseMarkdown: {
    match: (node: { type: string }) => node.type === MD_EMBED,
    runner: (state: any, node: MdNode, type: NodeType) => {
      state.addNode(type, attrsOfMd(node));
    },
  },
  toMarkdown: {
    match: (node: ProseNode) => node.type.name === DRIVE_EMBED,
    runner: (state: any, node: ProseNode) => {
      state.openNode("paragraph");
      state.addNode("image", undefined, undefined, pictureOf(node));
      state.closeNode();
    },
  },
}));

/** The same `!` link inside a sentence: a chip. */
export const driveEmbedInlineSchema = $nodeSchema(DRIVE_EMBED_INLINE, () => ({
  group: "inline",
  inline: true,
  atom: true,
  selectable: true,
  attrs: ATTRS,
  leafText: (node: ProseNode) => node.attrs.name,
  parseDOM: [{ tag: "a[data-drive-embed-inline]", getAttrs: (dom: HTMLElement) => attrsOfDom(dom) }],
  toDOM: (node: ProseNode) => [
    "a",
    { "data-drive-embed-inline": "", href: node.attrs.href, "data-title": node.attrs.title },
    node.attrs.name,
  ],
  parseMarkdown: {
    match: (node: { type: string }) => node.type === MD_EMBED_INLINE,
    runner: (state: any, node: MdNode, type: NodeType) => {
      state.addNode(type, attrsOfMd(node));
    },
  },
  toMarkdown: {
    match: (node: ProseNode) => node.type.name === DRIVE_EMBED_INLINE,
    runner: (state: any, node: ProseNode) => {
      state.addNode("image", undefined, undefined, pictureOf(node));
    },
  },
}));

/* ---------- The notes on screen ---------- */

/** The editors on screen: where a file's link is rewritten in every open
 *  note (an upload started over), and its name filled in. */
const noteViews = new Set<EditorView>();

export function watchNote(view: EditorView): () => void {
  noteViews.add(view);
  return () => void noteViews.delete(view);
}

export const openNotes = (): EditorView[] => [...noteViews].filter((view) => !view.isDestroyed);

/* ---------- Where a block can go ---------- */

/** The empty paragraph around `pos` that a block may take the place of:
 *  an empty line of the note, of a quote or of a callout. */
function emptyLineAt(doc: ProseNode, pos: number): { from: number; to: number } | null {
  const $pos = doc.resolve(Math.max(0, Math.min(pos, doc.content.size)));
  const line = $pos.parent;
  if ($pos.depth === 0 || line.type.name !== "paragraph" || line.content.size !== 0) return null;
  const embed = doc.type.schema.nodes[DRIVE_EMBED];
  const around = $pos.node($pos.depth - 1);
  const index = $pos.index($pos.depth - 1);
  if (!embed || !around.canReplaceWith(index, index + 1, embed)) return null;
  return { from: $pos.before(), to: $pos.after() };
}

/** Whether a file written at `pos` would be a block: the line is empty. */
export const wouldEmbed = (view: EditorView, pos: number): boolean => emptyLineAt(view.state.doc, pos) !== null;

/** A block in place of `from`–`to`, the caret on the line after it (one is
 *  made where the block ends what holds it). */
function putEmbed(tr: Transaction, from: number, to: number, attrs: { href: string; name: string; title?: string }): Transaction {
  const { schema } = tr.doc.type;
  tr.replaceWith(from, to, schema.nodes[DRIVE_EMBED].create({ title: "", ...attrs }));
  const after = tr.mapping.map(to);
  const $after = tr.doc.resolve(after);
  if (!$after.nodeAfter) tr.insert(after, schema.nodes.paragraph.create());
  return tr.setSelection(Selection.near(tr.doc.resolve(after + 1), 1));
}

/* ---------- Writing a link ---------- */

/** The words of a link, and the name of a block, where they are still the
 *  file's address or nothing: its name. Out of the undo history: undoing
 *  an edit never puts the address back. */
function nameLinks(view: EditorView, url: string, name: string): void {
  if (view.isDestroyed || name === "" || name === url) return;
  const { doc, schema } = view.state;
  const tr = view.state.tr;
  const texts: { from: number; to: number; marks: readonly Mark[] }[] = [];
  doc.descendants((node, pos) => {
    if (node.isText && node.text === url && node.marks.some((m) => m.type.name === "link" && m.attrs.href === url)) {
      texts.push({ from: pos, to: pos + node.nodeSize, marks: node.marks });
    } else if ((node.type.name === DRIVE_EMBED || node.type.name === DRIVE_EMBED_INLINE) && node.attrs.href === url && node.attrs.name === "") {
      // The same size before and after: no place moves.
      tr.setNodeMarkup(pos, undefined, { ...node.attrs, name });
    }
  });
  for (const at of texts.reverse()) tr.replaceWith(at.from, at.to, schema.text(name, at.marks));
  if (tr.docChanged) view.dispatch(tr.setMeta("addToHistory", false));
}

/** Read a file whose name the note does not say yet, and say it. */
function nameWhenRead(view: EditorView, url: string): void {
  const target = driveLinks.ours(url);
  if (!target) return;
  void driveLinks.read(target).then((got) => {
    const file = fileOf(got);
    if (file) nameLinks(view, url, file.name);
  });
}

const knownName = (url: string): string | null => {
  const target = driveLinks.ours(url);
  return target ? (fileOf(driveLinks.get(target.file))?.name ?? null) : null;
};

/**
 * Put a named link to a Drive file in place of `from`–`to`, the caret after
 * it. Its words are `name`, or the file's name as far as it is known; until
 * it is, the address, named as soon as the file is read.
 */
export function insertDriveLink(view: EditorView, from: number, to: number, url: string, name?: string): void {
  const { schema } = view.state;
  const words = name ?? knownName(url) ?? url;
  const link = schema.marks.link.create({ href: url, title: null });
  const around = view.state.doc.resolve(from).marks().filter((m) => m.type !== schema.marks.link);
  const tr = view.state.tr.replaceWith(from, to, schema.text(words, link.addToSet(around)));
  view.dispatch(tr.setSelection(TextSelection.create(tr.doc, from + words.length)).setStoredMarks(around).scrollIntoView());
  if (words === url) nameWhenRead(view, url);
}

/** How a file is written: a block where the line is empty and a chip in a
 *  sentence (`auto`), or a chip wherever it is (`link`). */
export type DriveForm = "auto" | "link";

/**
 * Write a Drive file into the note at `pos` (docs/drive-plan.md, *Getting
 * a file in*): a block on an empty line, a chip inside a sentence. `url` is
 * the file's Copy link, `name` its name where the caller knows it. `steps`
 * makes a block two steps of the history, the chip first, so that undoing
 * right after leaves the chip (a paste). True when a block was written.
 */
export function insertDriveFile(
  view: EditorView,
  pos: number,
  file: { url: string; name?: string },
  form: DriveForm = "auto",
  steps = false,
): boolean {
  if (view.isDestroyed || !view.editable) return false;
  const at = Math.max(0, Math.min(pos, view.state.doc.content.size));
  const line = form === "auto" ? emptyLineAt(view.state.doc, at) : null;
  const target = driveLinks.ours(file.url);
  if (target) driveLinks.used(target);
  if (!line) {
    insertDriveLink(view, at, at, file.url, file.name);
    return false;
  }
  const name = file.name ?? knownName(file.url) ?? "";
  if (steps) insertDriveLink(view, line.from + 1, line.from + 1, file.url, file.name);
  // The line as it is now: the chip's words are in it.
  const $line = view.state.doc.resolve(line.from + 1);
  const tr = putEmbed(view.state.tr, $line.before(), $line.after(), { href: file.url, name });
  view.dispatch((steps ? closeHistory(tr) : tr).scrollIntoView());
  if (name === "") nameWhenRead(view, file.url);
  return true;
}

/* ---------- Link or block ---------- */

/** A block as a link: the `!` leaves, and its paragraph holds the chip. */
export function embedAsLink(view: EditorView, pos: number): void {
  const node = view.state.doc.nodeAt(pos);
  if (!node || node.type.name !== DRIVE_EMBED || !view.editable) return;
  const { schema } = view.state;
  const words = node.attrs.name || node.attrs.href;
  const link = schema.marks.link.create({ href: node.attrs.href, title: null });
  const tr = view.state.tr.replaceWith(pos, pos + node.nodeSize, schema.nodes.paragraph.create(null, schema.text(words, [link])));
  view.dispatch(tr.setSelection(TextSelection.create(tr.doc, pos + 1 + words.length)).setStoredMarks([]));
  view.focus();
}

/** The paragraph a Drive link is alone in, when it may be a block in its
 *  place: `pos` is anywhere in the link's words. */
export function loneDriveLink(doc: ProseNode, pos: number): { from: number; to: number; href: string; name: string } | null {
  const $pos = doc.resolve(Math.max(0, Math.min(pos, doc.content.size)));
  const line = $pos.parent;
  if ($pos.depth === 0 || line.type.name !== "paragraph" || line.childCount === 0) return null;
  let href: string | null = null;
  let whole = true;
  line.forEach((child) => {
    const mark = child.isText ? child.marks.find((m) => m.type.name === "link") : undefined;
    if (!mark || (href !== null && mark.attrs.href !== href) || !isDriveUrl(mark.attrs.href)) whole = false;
    else href = mark.attrs.href as string;
  });
  if (!whole || href === null) return null;
  const embed = doc.type.schema.nodes[DRIVE_EMBED];
  const around = $pos.node($pos.depth - 1);
  const index = $pos.index($pos.depth - 1);
  if (!embed || !around.canReplaceWith(index, index + 1, embed)) return null;
  return { from: $pos.before(), to: $pos.after(), href, name: line.textContent };
}

/** A link alone on its line as a block: the `!` is written. */
export function linkAsEmbed(view: EditorView, pos: number): void {
  const lone = view.editable ? loneDriveLink(view.state.doc, pos) : null;
  if (!lone) return;
  // Words that are still the address name nothing.
  const name = lone.name === lone.href ? (knownName(lone.href) ?? "") : lone.name;
  const tr = view.state.tr.replaceWith(lone.from, lone.to, view.state.schema.nodes[DRIVE_EMBED].create({ href: lone.href, name, title: "" }));
  view.dispatch(tr.setSelection(NodeSelection.create(tr.doc, lone.from)));
  view.focus();
}

/** Take a block out of the note (an upload cancelled). */
export function removeEmbed(view: EditorView, pos: number): void {
  const node = view.state.doc.nodeAt(pos);
  if (!node || node.type.name !== DRIVE_EMBED) return;
  view.dispatch(view.state.tr.delete(pos, pos + node.nodeSize));
}

/* ---------- A file's id changed ---------- */

/** Every link and block of the open notes that names the file `from`
 *  names `to` instead (an upload started over was answered another id).
 *  Out of the undo history: the old id names nothing. */
export function renameFileId(from: string, to: string): void {
  const moved = (href: string): string | null => {
    const link = driveDestinationOf(href);
    return link && link.file === from ? driveDestinationUrl({ ...link, file: to }) : null;
  };
  for (const view of openNotes()) {
    const tr = view.state.tr;
    const { schema } = view.state;
    view.state.doc.descendants((node, pos) => {
      if (node.type.name === DRIVE_EMBED || node.type.name === DRIVE_EMBED_INLINE) {
        const href = moved(node.attrs.href);
        if (href) tr.setNodeMarkup(pos, undefined, { ...node.attrs, href });
        return;
      }
      const mark = node.isText ? node.marks.find((m) => m.type === schema.marks.link) : undefined;
      const href = mark ? moved(mark.attrs.href) : null;
      if (mark && href) {
        tr.removeMark(pos, pos + node.nodeSize, mark);
        tr.addMark(pos, pos + node.nodeSize, schema.marks.link.create({ ...mark.attrs, href }));
      }
    });
    if (!tr.docChanged) continue;
    view.dispatch(tr.setMeta("addToHistory", false));
    // The editor's listener writes the note out for no step that is kept
    // out of the history: this one, which changes nothing, has it written.
    view.dispatch(view.state.tr.setStoredMarks(view.state.storedMarks));
  }
}

/** Every block and chip of the open notes that names `file` leaves (its
 *  upload was cancelled): a block whole, a chip with its words. */
export function removeFileId(file: string): void {
  const names = (href: string): boolean => driveDestinationOf(href)?.file === file;
  for (const view of openNotes()) {
    const gone: { from: number; to: number }[] = [];
    view.state.doc.descendants((node, pos) => {
      const ours =
        node.type.name === DRIVE_EMBED || node.type.name === DRIVE_EMBED_INLINE
          ? names(node.attrs.href)
          : node.isText && node.marks.some((m) => m.type.name === "link" && names(m.attrs.href));
      if (ours) gone.push({ from: pos, to: pos + node.nodeSize });
    });
    if (gone.length === 0) continue;
    const tr = view.state.tr;
    for (const at of gone.reverse()) tr.delete(at.from, at.to);
    view.dispatch(tr);
  }
}
