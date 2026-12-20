// Links to documents inside the editor.
//
// A link to another document of the workspace stays Crepe's link mark; it
// only carries one more attribute, `doklin`: the id of the file it means,
// and what it was read and shown as (`LinkFile`). Nothing new is drawn, and
// one that can't be opened here is greyed out.
//
// - **Reading a note.** The editor is handed the note as its file has it
//   and the records of its sidecar (`setNoteRecords`). Each link with a
//   record gets its file's id, and is shown where its file is now: its
//   destination from this note, a named link's words the file's name now
//   (`shownLink`, src/docLinks.ts). That happens before the editor reports
//   its first markdown, which the app takes as the note's baseline, so
//   opening a note never makes it unsaved.
// - **A link with no record** is read as the document its path leads to,
//   the one a save would record for it (`fileByPath`): when it is read in,
//   when it is typed or pasted (`linkBindPlugin`), and when a document
//   comes to be where it leads. So every link the editor holds that opens
//   a document holds that document, and none is left behind by a rename.
// - **What the editor hands back** is the note as a save writes it, every
//   link as *What a save writes* says (`linksToSave`), then a line with the
//   records the sidecar is to hold (`recordsLine`). Its blocks are written
//   by `writeNote` (src/asWritten.ts): one nobody edited as the file had it.
//   A link read in as other than the file spells it (shown where its file
//   is now, or pasted to lead from here) is marked so (`markRewritten`):
//   its block is written as the save writes the link. The app splits that line
//   off before anything is written (`splitLinkRecords`). Read back in (a
//   pane mounted again from what the editor said), the line gives the
//   records again.
// - **A rename while the note is open** shows each link where its file is
//   now (`relinkDocument`), without a step in the undo history.
// - **Copy and paste.** A copy holds the note's markdown and its records in
//   a type of the app's own (`NOTE_TYPE`): pasted into another note of the
//   workspace, each link keeps its file and leads there from the note it
//   lands in. What other apps are given is src/clipboard.ts's.
//
// A link to a Drive file is a named link too, its destination the file's
// *Copy link*. It carries no `doklin`: the link itself names its file, so
// its record is read off it when the note is written (`linksToSave`), and
// what the editor draws of it (a chip, a card) is src/driveLinkChip.ts's.
// The same link written as a picture is the file's block in the note
// (src/driveEmbed.ts), and files its record as the link does.
//
// The people a note mentions go the same way: a pill in the editor
// (src/personNode.ts), read in by the person records of the sidecar, written
// back as `@` and a name, with their records in the same line. What a pill
// is and what a save writes for one are that module's; the wiring is here.
//
// Like every serializer handler here, the one that writes links keeps no
// state between runs (src/criticMark.ts says why).

import type { Ctx } from "@milkdown/kit/ctx";
import { editorViewOptionsCtx, parserCtx } from "@milkdown/kit/core";
import { linkAttr, linkSchema } from "@milkdown/kit/preset/commonmark";
import { Slice, type Mark, type Node as ProseNode } from "@milkdown/kit/prose/model";
import { Plugin, PluginKey, TextSelection, type Transaction } from "@milkdown/kit/prose/state";
import { Transform } from "@milkdown/kit/prose/transform";
import { Decoration, DecorationSet, type EditorView } from "@milkdown/kit/prose/view";
import { $ctx, $prose, $remark } from "@milkdown/kit/utils";
import { markRewritten, writeNote } from "./asWritten";
import {
  documentName,
  driveOfKey,
  fileByPath,
  hrefOf,
  keyTarget,
  linkKey,
  linksToSave,
  recordsLine,
  relativePath,
  shownLink,
  splitLinkRecords,
  takeRecordsLine,
  type DocumentIndex,
  type NoteLink,
  type WorkspaceDocument,
  type ShareNamed,
} from "./docLinks";
import { stripComments } from "./criticMarkup";
import type { Person } from "./docPeople";
import { driveChipPlugin, pasteDriveLink } from "./driveLinkChip";
import type { LinkRecord, PersonRecord } from "./metaFile";
import { MD_PERSON, goneDecorations, personMarkdown, personSchema, readPeople, renamePeople, writePeople } from "./personNode";

/** What a link to a document carries in the editor. `href` and `words` are
 *  what the editor showed it as; a link whose address is changed by hand no
 *  longer means `file`, and words changed by hand are the author's. `wrote`
 *  and `said` are the address and words the note has, when they are not
 *  the ones shown. */
export type LinkFile = {
  file: string;
  /** Picked from the `@` list or pasted in this editor: kept by its id. */
  made: boolean;
  href: string;
  words: string;
  wrote: string | null;
  said: string | null;
};

/** Where the editor's note is, and the workspace's documents and people,
 *  for its links and its mentions. `note` null: a note with no place in a
 *  workspace (untitled), whose links are left as written. `docs` null: not
 *  listed yet. */
export type LinkContext = {
  note: { path: string; section: string | null } | null;
  docs: DocumentIndex | null;
  /** Workspace-relative paths, latest change first (the `@` list's order). */
  recent: string[];
  /** The workspace's name, for who can open a document. */
  workspace: string;
  /** What is shared, by its section's id, where the app knows: what the
   *  `@` list names when it says who can open a document. */
  shares?: ReadonlyMap<string, ShareNamed>;
  /** Where the `@` list shows: under the caret, or above an on-screen
   *  keyboard (the iPhone). */
  placement: "caret" | "keyboard";
  /** The workspace's people, whom a mention can mean (src/docPeople.ts):
   *  never an agent. Null where nobody can be mentioned: a folder that
   *  doesn't sync, or a directory not heard yet. */
  people: Person[] | null;
  /** Who can open the note, by member id; null when everyone in the
   *  workspace can (Library). The `@` list offers them first. */
  readers: ReadonlySet<string> | null;
  /** The `@` list opened: the people may have changed since they were last
   *  asked for (somebody invited a minute ago). */
  asked?: () => void;
  /** Tell the author something about a pick (`pickNotice`). `share`: it is
   *  about this person, who cannot open the note, and sharing it with them
   *  is the way out. */
  notify: (message: string, share?: Person) => void;
};

export const NO_LINKS: LinkContext = {
  note: null,
  docs: null,
  recent: [],
  workspace: "",
  placement: "caret",
  people: null,
  readers: null,
  notify: () => {},
};

export const linkContextCtx = $ctx<LinkContext, "doklinLinkContext">(NO_LINKS, "doklinLinkContext");

/** A note's records: of its links, and of the people it mentions. */
export type NoteRecords = { links: LinkRecord[]; people: PersonRecord[] };

/** The note's records, for the one parse that reads it in; taken by that
 *  parse, so a paste later never reads them. */
const loadRecordsCtx = $ctx<NoteRecords | null, "doklinLoadRecords">(null, "doklinLoadRecords");

/** Where pasted markdown was copied from, for the parse of the paste. */
type PasteSource = { from: string | null; records: LinkRecord[]; people: PersonRecord[] };
const pasteSourceCtx = $ctx<PasteSource | null, "doklinPasteSource">(null, "doklinPasteSource");

/** The clipboard type of the app's own: the markdown a copy took, exactly,
 *  with where its links led and whom it mentioned, for a paste into another
 *  note. What a copy holds beside it is for other apps (src/clipboard.ts). */
export const NOTE_TYPE = "application/x-doklin-note";

export function setNoteRecords(ctx: Ctx, records: NoteRecords) {
  ctx.set(loadRecordsCtx.key, records);
}

/* ---------- mdast ---------- */

type MdNode = {
  type: string;
  value?: string;
  url?: string;
  alt?: string;
  children?: MdNode[];
  doklin?: LinkFile;
};

const plainText = (n: MdNode): string =>
  n.type === "html" ? "" : typeof n.value === "string" ? n.value : n.type === "image" ? (n.alt ?? "") : (n.children ?? []).map(plainText).join("");

/** The records of the Drive files a note shows as pictures (`![name](its
 *  Copy link)`, *Files in notes*): a picture whose address is a Drive link
 *  is a link to the file, and no other picture is. */
function pictureRecords(tree: MdNode): LinkRecord[] {
  const out: LinkRecord[] = [];
  const walk = (n: MdNode) => {
    const key = n.type === "image" && typeof n.url === "string" ? linkKey(n.url) : null;
    const drive = key === null ? null : driveOfKey(key);
    if (key !== null && drive) out.push({ id: key, file: drive.file });
    n.children?.forEach(walk);
  };
  walk(tree);
  return out;
}

function linkNodes(tree: MdNode): MdNode[] {
  const out: MdNode[] = [];
  const walk = (n: MdNode) => {
    if (n.type === "link" && typeof n.url === "string" && linkKey(n.url) !== null) out.push(n);
    n.children?.forEach(walk);
  };
  walk(tree);
  return out;
}

const destinationRest = (href: string): string => {
  const at = href.trim().search(/[#?]/);
  return at < 0 ? "" : href.trim().slice(at);
};

/** The note as read in: its records line taken off, each link with a
 *  record given its file and shown where that file is now, and each mention
 *  of a person made a pill (`readPeople`). A paste's links lead from the
 *  note they land in to where they led, and keep their records as made
 *  here; its mentions keep their people. */
function readNote(tree: MdNode, ctx: Ctx) {
  let said: NoteRecords | null = null;
  const last = tree.children?.[tree.children.length - 1];
  if (last?.type === "html" && typeof last.value === "string") {
    const taken = takeRecordsLine(last.value);
    if (taken) {
      said = { links: taken.records, people: taken.people };
      if (taken.rest.trim() === "") tree.children!.pop();
      else last.value = taken.rest.trimEnd();
    }
  }
  const loading = ctx.get(loadRecordsCtx.key);
  if (loading !== null) ctx.set(loadRecordsCtx.key, null);
  const paste = ctx.get(pasteSourceCtx.key);
  const { note, docs, people } = ctx.get(linkContextCtx.key);
  readPeople(tree, paste ? paste.people : (said ?? loading)?.people ?? [], people);

  if (paste) {
    for (const node of linkNodes(tree)) {
      const key = linkKey(node.url!)!;
      // A Drive file's link leads to its file from anywhere, as it is.
      if (driveOfKey(key)) continue;
      const target = paste.from === null ? null : keyTarget(key, paste.from);
      const href = note && typeof target === "string" ? hrefOf(relativePath(note.path, target)) + destinationRest(node.url!) : node.url!;
      if (href !== node.url) markRewritten(node);
      node.url = href;
      const record = paste.records.find((r) => r.id === key);
      if (record) node.doklin = { file: record.file, made: true, href, words: plainText(node), wrote: null, said: null };
    }
    return;
  }
  const records = (said ?? loading)?.links ?? [];
  for (const node of linkNodes(tree)) {
    const key = linkKey(node.url!)!;
    if (driveOfKey(key)) continue;
    // One with no record: the document its path leads to.
    const file = records.find((r) => r.id === key)?.file ?? (note && docs ? fileByPath(note, key, docs) : null);
    if (file === null) continue;
    const record = { file };
    const written = { href: node.url!, words: plainText(node) };
    const doc = docs?.byId.get(record.file);
    const shown = doc && note ? shownLink(note.path, written, doc) : written;
    if (shown.href !== written.href || shown.words !== written.words) markRewritten(node);
    node.url = shown.href;
    if (shown.words !== written.words) node.children = [{ type: "text", value: shown.words }];
    node.doklin = {
      file: record.file,
      made: false,
      href: shown.href,
      words: shown.words,
      wrote: shown.href === written.href ? null : written.href,
      said: shown.words === written.words ? null : written.words,
    };
  }
}

/** Each link written as a save writes it; the records the sidecar is to
 *  hold. The tree is the serializer's own for this run. */
function writeLinks(tree: MdNode, ctx: Ctx): LinkRecord[] {
  return dedupe([...writeNamedLinks(tree, ctx), ...pictureRecords(tree)]);
}

function writeNamedLinks(tree: MdNode, ctx: Ctx): LinkRecord[] {
  const { note, docs } = ctx.get(linkContextCtx.key);
  const nodes = linkNodes(tree);
  if (nodes.length === 0) return [];
  const links: NoteLink[] = [];
  const records: LinkRecord[] = [];
  const words = nodes.map(plainText);
  nodes.forEach((node, i) => {
    const d = node.doklin;
    if (!d || node.url !== d.href) {
      links.push({ href: node.url!, words: words[i] });
      return;
    }
    const href = d.wrote ?? d.href;
    const said = d.said !== null && words[i] === d.words ? d.said : words[i];
    if (d.made) {
      links.push({ href, words: said, made: d.file });
    } else {
      links.push({ href, words: said });
      records.push({ id: linkKey(href)!, file: d.file });
    }
  });
  if (!note) {
    // No place to write links from: as they are, each with its record.
    nodes.forEach((node, i) => setLink(node, links[i], words[i]));
    return dedupe([
      ...records,
      ...links.flatMap((l) => {
        const key = linkKey(l.href)!;
        const drive = driveOfKey(key);
        return drive ? [{ id: key, file: drive.file }] : l.made ? [{ id: key, file: l.made }] : [];
      }),
    ]);
  }
  const saved = linksToSave(note, links, records, docs ?? EMPTY_INDEX);
  nodes.forEach((node, i) => setLink(node, saved.links[i], words[i]));
  return saved.records;
}

const EMPTY_INDEX: DocumentIndex = { list: [], byId: new Map(), byPath: new Map() };

function setLink(node: MdNode, link: { href: string; words: string }, words: string) {
  node.url = link.href;
  if (link.words !== words) node.children = [{ type: "text", value: link.words }];
  delete node.doklin;
}

function dedupe(records: LinkRecord[]): LinkRecord[] {
  const seen = new Set<string>();
  return records.filter((r) => !seen.has(r.id) && (seen.add(r.id), true));
}

const PHRASING = new Set(["text", "emphasis", "strong", "delete", "link", "inlineCode", "image", "break", "criticComment", MD_PERSON]);

/** Both directions in one remark plugin: read links and mentions in as a
 *  note is parsed, write them out (and the records line after them) as it
 *  is serialized. */
export const linkRemark = $remark("doklinLinks", (ctx) => {
  // A normal `function`, so `this` is the unified processor.
  return function (this: any) {
    const data = this.data();
    const extensions = data.toMarkdownExtensions || (data.toMarkdownExtensions = []);
    extensions.push({
      handlers: {
        root(node: MdNode, _parent: unknown, state: any, info: unknown) {
          const records = writeLinks(node, ctx);
          const people = writePeople(node, ctx.get(linkContextCtx.key).people);
          const phrasing = (node.children ?? []).some((c) => PHRASING.has(c.type));
          const body: string = phrasing ? state.containerPhrasing(node, info) : writeNote(node, state, info);
          const line = recordsLine(records, people);
          return line ? `${body}\n\n${line}` : body;
        },
        [MD_PERSON]: personMarkdown,
      },
    });
    return (tree: unknown) => readNote(tree as MdNode, ctx);
  };
});

/* ---------- The mark ---------- */

const isLinkFile = (v: unknown): boolean => {
  if (v === null) return true;
  const d = v as LinkFile;
  return (
    !!d &&
    typeof d.file === "string" &&
    typeof d.made === "boolean" &&
    typeof d.href === "string" &&
    typeof d.words === "string" &&
    (d.wrote === null || typeof d.wrote === "string") &&
    (d.said === null || typeof d.said === "string")
  );
};

/** Crepe's link mark, with the file a link to a document means. */
export function configureLinkMark(ctx: Ctx) {
  ctx.update(linkSchema.key, (prev) => (c) => {
    const base = prev(c);
    return {
      ...base,
      attrs: {
        ...base.attrs,
        doklin: {
          default: null,
          validate: (v: unknown) => {
            if (!isLinkFile(v)) throw new RangeError("invalid link file");
          },
        },
      },
      // The id is the app's: nothing of it goes into the page.
      toDOM: (mark: Mark) => ["a", { ...c.get(linkAttr.key)(mark), href: mark.attrs.href, title: mark.attrs.title }],
      parseMarkdown: {
        match: (node: { type: string }) => node.type === "link",
        runner: (state: any, node: any, markType: any) => {
          state.openMark(markType, { href: node.url as string, title: (node.title as string) ?? null, doklin: (node.doklin as LinkFile) ?? null });
          state.next(node.children);
          state.closeMark(markType);
        },
      },
      toMarkdown: {
        match: (mark: Mark) => mark.type.name === "link",
        runner: (state: any, mark: Mark) => {
          state.withMark(mark, "link", undefined, {
            title: mark.attrs.title,
            url: mark.attrs.href,
            ...(mark.attrs.doklin ? { doklin: mark.attrs.doklin } : {}),
          });
        },
      },
    };
  });
}

/* ---------- Links on screen ---------- */

/** Each run of one link mark in the document, last first. */
function linkRuns(doc: ProseNode): { from: number; to: number; mark: Mark }[] {
  const runs: { from: number; to: number; mark: Mark }[] = [];
  doc.descendants((node, pos) => {
    if (!node.isText) return;
    const mark = node.marks.find((m) => m.type.name === "link");
    if (!mark) return;
    const last = runs[runs.length - 1];
    if (last && last.to === pos && last.mark.eq(mark)) last.to = pos + node.nodeSize;
    else runs.push({ from: pos, to: pos + node.nodeSize, mark });
  });
  return runs.reverse();
}

const closedKey = new PluginKey<DecorationSet>("doklin-link-closed");

/** A link whose file isn't one this person can open here: greyed out. */
export function isClosed(d: LinkFile | null, ctx: LinkContext): boolean {
  return !!d && !!ctx.docs && !ctx.docs.byId.has(d.file);
}

/** Whether the note has a link to `href` that can't be opened here. */
export function hasClosedLink(view: EditorView, href: string, ctx: LinkContext): boolean {
  return linkRuns(view.state.doc).some((r) => r.mark.attrs.href === href && isClosed(r.mark.attrs.doklin as LinkFile | null, ctx));
}

/** What the note greys: a link that can't be opened here, and the pill of
 *  somebody removed. */
function closedDecorations(doc: ProseNode, ctx: LinkContext): DecorationSet {
  const closed = ctx.docs
    ? linkRuns(doc)
        .filter((r) => isClosed(r.mark.attrs.doklin as LinkFile | null, ctx))
        .map((r) => Decoration.inline(r.from, r.to, { class: "doc-link-closed" }))
    : [];
  const decos = [...closed, ...goneDecorations(doc, ctx.people)];
  return decos.length === 0 ? DecorationSet.empty : DecorationSet.create(doc, decos);
}

export const linkClosedPlugin = $prose(
  (ctx) =>
    new Plugin<DecorationSet>({
      key: closedKey,
      state: {
        init: (_, state) => closedDecorations(state.doc, ctx.get(linkContextCtx.key)),
        apply: (tr, old) =>
          tr.docChanged || tr.getMeta(closedKey) ? closedDecorations(tr.doc, ctx.get(linkContextCtx.key)) : old,
      },
      props: { decorations: (state) => closedKey.getState(state) },
    }),
);

/**
 * The steps that show each link where its file is now, added to `tr`
 * (which starts at `doc`): a link with a file by that file, and one
 * without (never given one, or its address changed by hand) by the
 * document its path leads to, which it holds from then on. `shown`: a
 * link reads differently for it; `held`: a link holds a file it did not.
 */
function showLinks(doc: ProseNode, tr: Transform, ctx: LinkContext): { shown: boolean; held: boolean } {
  const { note, docs } = ctx;
  const did = { shown: false, held: false };
  if (!note || !docs) return did;
  for (const run of linkRuns(doc)) {
    const href = run.mark.attrs.href as string;
    const words = doc.textBetween(run.from, run.to);
    const has = run.mark.attrs.doklin as LinkFile | null;
    let d = has && href === has.href ? has : null;
    if (!d) {
      const key = linkKey(href);
      const file = key === null ? null : fileByPath(note, key, docs);
      if (file === null) continue;
      d = { file, made: false, href, words, wrote: null, said: null };
    }
    const target = docs.byId.get(d.file);
    if (!target) continue;
    const written = { href: d.wrote ?? d.href, words: d.said !== null && words === d.words ? d.said : words };
    const shown = shownLink(note.path, written, target);
    const shownWords = words === d.words ? shown.words : words;
    if (d === has && shown.href === d.href && shownWords === words) continue;
    const mark = run.mark.type.create({
      ...run.mark.attrs,
      href: shown.href,
      doklin: {
        ...d,
        href: shown.href,
        words: shownWords,
        wrote: shown.href === written.href ? null : written.href,
        said: shownWords === written.words ? null : written.words,
      } satisfies LinkFile,
    });
    if (shownWords !== words) {
      // The words as one run, with the marks the link's first run has.
      const marks = run.mark.removeFromSet(doc.nodeAt(run.from)?.marks ?? []);
      tr.replaceWith(run.from, run.to, doc.type.schema.text(shownWords, mark.addToSet(marks)));
    } else {
      tr.removeMark(run.from, run.to, run.mark).addMark(run.from, run.to, mark);
    }
    if (d !== has) did.held = true;
    if (shown.href !== href || shownWords !== words) did.shown = true;
  }
  return did;
}

/**
 * Show each link with a file where that file is now, and each pill its
 * person's name now, after the documents, the people or the note's own
 * place changed. The step stays out of the undo history: undoing an edit
 * never puts an old name back. False when nothing reads differently.
 */
export function relinkDocument(view: EditorView, ctx: LinkContext): boolean {
  const tr: Transaction = view.state.tr;
  // First, while every position is still the document's: a pill is as wide
  // whatever it says.
  const renamed = renamePeople(view.state.doc, tr, ctx.people);
  const links = showLinks(view.state.doc, tr, ctx);
  tr.setMeta(closedKey, true);
  if (renamed || links.shown || links.held) tr.setMeta("addToHistory", false);
  view.dispatch(tr);
  return renamed || links.shown;
}

const bindKey = new PluginKey("doklin-link-bind");

/**
 * A link typed, pasted or changed by hand that leads to a document holds
 * that document from then on, like one read in (`showLinks`). Out of the
 * undo history, as a relink is.
 */
export const linkBindPlugin = $prose(
  (ctx) =>
    new Plugin({
      key: bindKey,
      appendTransaction(trs, _before, state) {
        if (!trs.some((tr) => tr.docChanged)) return null;
        const tr = state.tr;
        const did = showLinks(state.doc, tr, ctx.get(linkContextCtx.key));
        return did.shown || did.held ? tr.setMeta("addToHistory", false) : null;
      },
    }),
);

/** `doc` with each link that holds a file written by that file alone,
 *  wherever it leads and whatever it was written as. */
function byFile(doc: ProseNode): ProseNode {
  const tr = new Transform(doc);
  for (const run of linkRuns(doc)) {
    const d = run.mark.attrs.doklin as LinkFile | null;
    if (!d || run.mark.attrs.href !== d.href) continue;
    const mark = run.mark.type.create({ ...run.mark.attrs, href: `\u0000${d.file}${destinationRest(d.href)}`, doklin: null });
    tr.removeMark(run.from, run.to, run.mark).addMark(run.from, run.to, mark);
  }
  return tr.doc;
}

/**
 * Whether a note as its file and its sidecar have it reads in as `mine`, a
 * text this editor wrote: the same document, with every link to the same
 * file, wherever the files are now and however a destination is spelled.
 * Both are read in as the editor reads a note, each with its own records,
 * and a link that holds a file is compared by that file. That is what makes
 * links written somewhere else to where their documents moved (a rename:
 * `Documents.relink`, src/backend.ts) no change to the note, whether or not
 * this editor has heard of the move yet. False when either cannot be read.
 */
export function readsAs(ctx: Ctx, disk: { markdown: string } & NoteRecords, mine: string): boolean {
  const read = ctx.get(parserCtx);
  const shown = (markdown: string, records: NoteRecords): ProseNode => {
    ctx.set(loadRecordsCtx.key, records);
    try {
      return byFile(read(markdown));
    } finally {
      ctx.set(loadRecordsCtx.key, null);
    }
  };
  const own = splitLinkRecords(mine);
  try {
    return shown(disk.markdown, { links: disk.links, people: disk.people }).eq(
      shown(own.md, { links: own.records, people: own.people }),
    );
  } catch {
    return false;
  }
}

/**
 * Put a named link to `doc` in place of `from`–`to`, and a space after it,
 * with the caret past the space: what picking a document from the `@` list
 * does. The link keeps the file's id, as one made here.
 */
export function insertDocumentLink(view: EditorView, from: number, to: number, doc: WorkspaceDocument, ctx: LinkContext) {
  const { schema } = view.state;
  const words = documentName(doc.path);
  const href = hrefOf(ctx.note ? relativePath(ctx.note.path, doc.path) : doc.path);
  const doklin: LinkFile | null = doc.fileId ? { file: doc.fileId, made: true, href, words, wrote: null, said: null } : null;
  const link = schema.marks.link.create({ href, title: null, doklin });
  const around = view.state.doc.resolve(from).marks().filter((m) => m.type !== schema.marks.link);
  const tr = view.state.tr.replaceWith(from, to, [schema.text(words, link.addToSet(around)), schema.text(" ", around)]);
  view.dispatch(tr.setSelection(TextSelection.create(tr.doc, from + words.length + 1)).setStoredMarks(around).scrollIntoView());
}

/* ---------- Copy and paste ---------- */

/** Markdown the editor wrote, as a clipboard holds it: the text, with no
 *  records line and no comments (threads never leave a note), and the same
 *  beside its records, as `NOTE_TYPE` holds it. */
export function clipboardOf(editorMarkdown: string, ctx: LinkContext): { text: string; note: string } {
  const { md, records, people } = splitLinkRecords(editorMarkdown);
  const text = stripComments(md);
  return { text, note: JSON.stringify({ md: text, from: ctx.note?.path ?? null, records, people }) };
}

const readCopiedNote = (raw: string): (PasteSource & { md: string }) | null => {
  try {
    const v = JSON.parse(raw) as { md?: unknown; from?: unknown; records?: unknown; people?: unknown };
    if (typeof v.md !== "string" || !Array.isArray(v.records) || !Array.isArray(v.people)) return null;
    const records = v.records.filter(
      (r): r is LinkRecord => !!r && typeof (r as LinkRecord).id === "string" && typeof (r as LinkRecord).file === "string",
    );
    const people = v.people.filter(
      (r): r is PersonRecord => !!r && typeof (r as PersonRecord).id === "string" && typeof (r as PersonRecord).member === "string",
    );
    return { md: v.md, from: typeof v.from === "string" ? v.from : null, records, people };
  } catch {
    return null;
  }
};

/**
 * A paste of what was copied from a note of this app: read from the app's
 * own type, so it is the markdown that was taken whatever the clipboard
 * gives other apps; its links keep their files, and lead from this note to
 * where they led. The view's own prop, asked before any plugin's (Milkdown's
 * clipboard plugin, which would read the html).
 */
export function configureNotePaste(ctx: Ctx) {
  ctx.update(editorViewOptionsCtx, (prev) => ({
    ...prev,
    handlePaste: (view: EditorView, event: ClipboardEvent, slice: Slice) => {
      if (prev.handlePaste?.(view, event, slice)) return true;
      if (!view.editable || view.state.selection.$from.parent.type.spec.code) return false;
      // A Drive file's Copy link, alone: a named link to the file.
      if (pasteDriveLink(view, event)) return true;
      const doc = event.clipboardData && pastedNote(ctx, event.clipboardData);
      if (!doc) return false;
      view.dispatch(view.state.tr.replaceSelection(Slice.maxOpen(doc.content)).scrollIntoView());
      return true;
    },
  }));
}

/** A clipboard that holds what was copied from a note of this app, read as
 *  this note would hold it (its links lead where they led); null for any
 *  other clipboard. */
export function pastedNote(ctx: Ctx, data: DataTransfer): ProseNode | null {
  const raw = data.getData(NOTE_TYPE);
  const copied = raw ? readCopiedNote(raw) : null;
  if (!copied) return null;
  ctx.set(pasteSourceCtx.key, { from: copied.from, records: copied.records, people: copied.people });
  try {
    const doc = ctx.get(parserCtx)(copied.md);
    return doc && typeof doc !== "string" ? doc : null;
  } finally {
    ctx.set(pasteSourceCtx.key, null);
  }
}

/** Every piece the editor's links and mentions need, in the order they are
 *  used. */
export const linkPlugins = [
  linkContextCtx,
  loadRecordsCtx,
  pasteSourceCtx,
  personSchema,
  linkRemark,
  linkClosedPlugin,
  linkBindPlugin,
  driveChipPlugin,
].flat();
