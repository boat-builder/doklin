// The iPhone's note editor: the Mac's own Milkdown set-up (src/Editor.tsx) —
// its features, its comment marks, its code and figure blocks — without the
// Mac's chrome, in a web view the app drives (ios/Doklin/NoteEditor.swift).
// The same serializer writes what the Mac writes, so a note edited on the
// phone never comes back to the Mac as a diff of reformatting.
//
// What the phone hands in is the file as it is on disk. The frontmatter is
// split off before the editor sees it and put back byte for byte on every
// write (src/frontmatter.ts); comment markers are expanded with their bodies
// from the meta file, as the Mac does, and written back as bare markers
// (src/metaFile.ts). Links to other documents are the Mac's too
// (src/linkMark.ts): each is shown where its file is now, `@` lists the
// workspace's documents above the keyboard, and what the editor hands back
// is the note with the link and person records its sidecar is to hold. Nothing here
// fetches: the app serves this page and the workspace's pictures itself, and
// blocks every other load.
//
// The note starts with its title, the document's name (./title.ts): the
// page hands a new one to the app, which renames the file. Under the title
// are the note's tags, read from the block it holds (src/tags.ts), as the
// reader shows them: shown here, never changed. Both are the first children
// of the editor, as in every note on a Mac (src/noteHead.ts), where a
// custom view reaches them.
//
// A note with a custom view (docs/views.md) is drawn in it here, as on a
// Mac (src/viewDraw.ts), while the app shows the view: the app reads such a
// note in this page (`reading`), and Edit makes the same page editable, in
// place. While it is read, the note takes no keys, its links are followed
// by the app, a tap on a comment's words opens its thread, and a double tap
// asks for Edit there.
//
// The bridge (change both sides with NoteEditor.swift):
//   native → page   window.doklin.load({markdown, meta, note, name, documents,
//                     recent, workspace, people, readers, shares, block,
//                     prefix, naming, tags, drive, view, shown, reading})
//                   window.doklin.edit(editable)  read → edited, in place:
//                     the caret where a double tap asked for Edit, else at
//                     the block at the top of the screen
//                   window.doklin.read()  edited → read, in place
//                   window.doklin.scrollTo(block, prefix)  that block (as
//                     `load` takes it) at the top of the screen: the
//                     outline, while the note is read
//                   window.doklin.view(text, shown)  the note's view now
//                     (null: it has none), and whether the app shows it
//                   window.doklin.fit(view, note, name)  whether a view can
//                     be read and what of it no longer fits the note (the
//                     file as it is, named `name`): `{reads, problems}`,
//                     with no note loaded (src/viewFit.ts)
//                   window.doklin.head({head, tags})  the block is this now
//                     (a tag set on another device while nothing in the
//                     body changed): put back on every write from now on
//                   window.doklin.documents(list)  the workspace's documents changed
//                   window.doklin.people({people, readers, shares})  its
//                     people changed, who can open the note did, or what
//                     is shared and which private libraries there are
//                   window.doklin.named({name, note, title, problem})  the
//                     name now, after the title asked for (problem: why it
//                     could not be; null when it is)
//                   window.doklin.command(name)    bold, italic, strike, code,
//                     text, heading1…3, bullet, ordered, todo, quote,
//                     codeBlock, indent, outdent, undo, redo; table (a new
//                     one); and in a table (./tableBar.ts) tablePrevious,
//                     tableNext, tableBreak, tableAddRow, tableAddColumn,
//                     tableMore (asks for the panel)
//                   window.doklin.tablePanel(part)  the panel shows this
//                     part now: column, row, table
//                   window.doklin.tableRun(part, name)  an entry of the
//                     panel; answers the text of a copy, for the app to
//                     put on the clipboard, else null
//                   window.doklin.tablePanelClosed()  the app put it away
//                   window.doklin.sheets({on, wrap})  whether this device
//                     opens a table as a sheet (./sheet.ts: an iPad with a
//                     keyboard), and whether a sheet shows all a cell
//                     holds: the app keeps the second, for every sheet
//                   window.doklin.sheetLeave()     from the sheet shown,
//                     back to its table in the note
//                   window.doklin.sheetFit()       its columns, each as
//                     wide as what it holds
//                   window.doklin.focus()          the keyboard, please:
//                     the note takes the keys
//                   window.doklin.markdown()       what a write now would hold
//                   window.doklin.editable(on)     off while another device holds it
//                   window.doklin.blur()
//                   window.doklin.copyAsMarkdown() the selection menu's *Copy
//                     as Markdown* (src/clipboard.ts): the selected words as
//                     their source, on the clipboard
//                   window.doklin.driveAnswer(id, answer)  the answer to
//                     a Drive call (./drive.ts): {ok}, {refused} or {error}
//                   window.doklin.driveEvent(name, payload)  what the
//                     engine said of the workspace's Drive, as its JSON:
//                     uploads, uploaded, loading
//                   window.doklin.insertDrive({url, name, form})  a Drive
//                     file the app's picker chose, at the caret: `form`
//                     "auto" (a block on an empty line) or "link"; answers
//                     whether it was written
//                   window.doklin.uploadFiles(files)  files the app keeps
//                     a copy of (`{name, size, path}` each: Photos, Camera,
//                     Files), uploaded into the note at the caret; answers
//                     whether the note took them
//   page → native   {kind: "ready"} once, {kind: "loaded", markdown, links,
//                   people, tables} (the baseline: the note as the editor
//                   would write it), {kind: "changed", markdown, links,
//                   people, tables}, {kind: "relinked", markdown, links,
//                   people, tables} (its links shown anew: not an edit), {kind: "selection", marks,
//                   block, selected, table} (`selected`: words of the note
//                   are selected; `table`: where in a table the selection
//                   is, `{row, column, rows, columns}`, else null),
//                   {kind: "tablePanel", panel} (a table's panel as it is
//                   now, `TablePanel` in ./tableBar.ts; null: it goes),
//                   {kind: "sheet", sheet} (the sheet shown as it is now,
//                   `SheetShown` in ./sheet.ts; null: the note is shown
//                   again), {kind: "notice", message, share} (`share`: the
//                   member id of somebody just mentioned who cannot open
//                   the note, else null), {kind: "failed", message}, {kind: "title",
//                   title, left} (make it the name; `left`: the title was
//                   left that way), {kind: "drive", id, call, args} (a
//                   Drive call, `DriveAsk` in ./drive.ts), {kind:
//                   "driveShow", space, file, version, how, page} (show a
//                   Drive file: `how` "viewer" or "folder"; `page` the page
//                   a PDF's block was turned to, else null). While the note
//                   is read: {kind: "follow", href, closed} (a link tapped:
//                   `closed`, one to a document this person can't open),
//                   {kind: "thread", id} (a comment's words tapped), {kind:
//                   "edit"} (a double tap: Edit, there), {kind: "top",
//                   block, prefix} (the note's block at the top of the
//                   screen, as `load` takes it, once scrolling stops)
// `links` are the records the note's sidecar is to hold, `[id, file]` each;
// `tables` the widths of its tables' columns, `{id, cols}` each.

import { CrepeFeature, makeCrepe, type Crepe } from "../crepeParts";
import { commandsCtx, editorViewCtx } from "@milkdown/kit/core";
import { codeBlockConfig, CodeMirrorBlock } from "@milkdown/kit/component/code-block";
import {
  createCodeBlockCommand,
  liftListItemCommand,
  sinkListItemCommand,
  toggleEmphasisCommand,
  toggleInlineCodeCommand,
  toggleStrongCommand,
  turnIntoTextCommand,
  wrapInBlockquoteCommand,
  wrapInBulletListCommand,
  wrapInHeadingCommand,
  wrapInOrderedListCommand,
} from "@milkdown/kit/preset/commonmark";
import { toggleStrikethroughCommand } from "@milkdown/kit/preset/gfm";
import { redoCommand, undoCommand } from "@milkdown/kit/plugin/history";
import { Plugin, Selection, TextSelection } from "@milkdown/kit/prose/state";
import { $prose } from "@milkdown/kit/utils";
import type { EditorView } from "@milkdown/kit/prose/view";
import type { Node as ProseNode } from "@milkdown/kit/prose/model";
import {
  FLOWCHART_PREVIEW_WAITING,
  flowchartPreview,
  mermaidLanguage,
  relayFlowcharts,
} from "../flowchartBlock";
import { isMermaidLanguage } from "../flowchart/kind";
import { drawingLanguage, drawingPreview, isDrawingLanguage } from "../drawing";
import { criticCommentSchema, criticRemark } from "../criticMark";
import { inlineCodeNewlines } from "../inlineCodeNewlines";
import { codeTheme } from "../codeTheme";
import { codeScroll } from "../codeScroll";
import { splitFrontmatter } from "../frontmatter";
import { expandMarkdown, extractMarkdown, markerIds, parseEntityMeta } from "../metaFile";
import { CALLOUT_PICK_EVENT, calloutPlugins, removeCallout, setCalloutKind, type CalloutPickDetail } from "../callout";
import { CALLOUTS, CALLOUT_KINDS, calloutIconSvg } from "../calloutTypes";
import { configureClipboard, copyAsMarkdown, copyAsMarkdownNotice, copyPlugin } from "../clipboard";
import { indexDocuments, sectionOf, splitLinkRecords, type ShareNamed, type WorkspaceDocument } from "../docLinks";
import type { Person } from "../docPeople";
import {
  configureLinkMark,
  configureNotePaste,
  linkContextCtx,
  linkPlugins,
  NO_LINKS,
  relinkDocument,
  setNoteRecords,
  type LinkContext,
} from "../linkMark";
import { mentionPlugin } from "../mentionMenu";
import { setUpTables } from "../tables";
import { focusSheet } from "../tableSheet";
import { readTableWidths, type TableCols } from "../tableWidths";
import { firstBlockPlugin } from "../blockClasses";
import { configureSections, eachNoteBlock, viewSections } from "../viewSections";
import { readView, type View } from "../viewFile";
import { viewFit } from "../viewFit";
import { fieldAt, fieldHit } from "../viewFields";
import { showView, viewDrawPlugin, viewValuesPlugin } from "../viewDraw";
import { noteHeadPlugin, noteHeadSlots, showHead } from "../noteHead";
import { linkOpenPlugin, type LinkOpener } from "../linkOpen";
import "../styles/views.css";
import { asWritten, configureAsWritten } from "../asWritten";
import { leaveTopPlugin } from "../leaveTop";
import { makeTitle } from "./title";
import { TablePanelSession, tableAt, tableCommand, type PanelPart, type TableAt, type TablePanel } from "./tableBar";
import { SheetSession, type SheetShown, type SheetsSet } from "./sheet";
import { insertTable } from "../tableCommands";
import { todayHere } from "../docDates";
import { noteTags, tagShown, type TagDef } from "../tags";
import { installBackend } from "../backend";
import { insertDriveFile } from "../driveEmbed";
import { configureEmbedPaste, driveEmbedPlugins, uploadFilesAt } from "../driveEmbedView";
import { driveLinks, type DriveHome } from "../driveLinks";
import { driveAnswer, driveEvent, noteBackend, staged, type DriveAnswered, type DriveAsk, type Staged } from "./drive";

// Crepe's common stylesheet, as scripts/editor-styles.mjs takes it.
import "../styles/crepe.css";
import "@milkdown/crepe/theme/frame.css";
import "../styles/tokens.css";
import "../styles/docLinks.css";
import "../styles/table.css";
import "../styles/sheet.css";
import "../styles/driveEmbed.css";
import "./editor.css";

// As on the Mac (src/Editor.tsx): a code block's editor, once mounted, stays.
CodeMirrorBlock.TEARDOWN_DELAY = 2 ** 31 - 1;

export type Load = {
  /** The file, as it is on disk. */
  markdown: string;
  /** Where the note's pictures are, relative to: its folder, as the app
   *  serves the workspace (`/doc/<folder>/`). */
  base: string | null;
  /** Its `<stem>.meta.jsonl`, for the comments' bodies and the links'
   *  records; null when it has none. */
  meta: string | null;
  /** Where it is in the workspace, workspace-relative. */
  note: string;
  /** What it is called: its file's name, without the extension. */
  name: string;
  /** The workspace's documents (`cloud_documents`), what changed lately
   *  (workspace-relative paths, latest first), and its name. */
  documents: WorkspaceDocument[];
  recent: string[];
  workspace: string;
  /** The workspace's people, whom a mention can mean (never an agent); null
   *  where nobody can be mentioned. And who can open the note, by member
   *  id: null when everyone in the workspace can. */
  people: Person[] | null;
  readers: string[] | null;
  /** The shares and the private libraries this person can open, by their
   *  section's id: the one a document is in is named in the sentence that
   *  says who can open it (`Sections.named`, ios/DoklinKit). */
  shares: Record<string, ShareNamed>;
  /** The top-level block to start at, counted from 0; null for the top. */
  block: number | null;
  /** What that block's text begins with: the check that it is the one meant. */
  prefix: string | null;
  /** Open with the caret in the title, not the note: a note just made. */
  naming: boolean;
  /** The workspace's tag list: which lines of the block are tags. */
  tags: TagDef[];
  /** The workspace's Drive, as its links are told (`DriveHome`,
   *  src/driveLinks.ts); null where it has none to show. */
  drive: DriveHome | null;
  /** The note's custom view: its `.view` file, as it is; null for none. */
  view: string | null;
  /** Whether the app shows the view rather than the plain note: it is
   *  drawn when Doklin can read it. */
  shown: boolean;
  /** Read here, not edited: no keys, links followed, a double tap asks
   *  for Edit (the bridge, above). */
  reading: boolean;
};

/** The note as a write would hold it, and what its sidecar is to hold for
 *  it: the link records and the person records its text uses, and the
 *  widths of its tables' columns (src/tableWidths.ts). */
type Written = { markdown: string; links: [string, string][]; people: [string, string][]; tables: TableCols[] };

type Message =
  | { kind: "ready" }
  | ({ kind: "loaded" } & Written)
  | ({ kind: "changed" } & Written)
  | ({ kind: "relinked" } & Written)
  | { kind: "selection"; marks: string[]; block: string; selected: boolean; table: TableAt | null }
  | { kind: "tablePanel"; panel: TablePanel | null }
  | { kind: "sheet"; sheet: SheetShown | null }
  | { kind: "notice"; message: string; share: string | null }
  | { kind: "failed"; message: string }
  | { kind: "title"; title: string; left: boolean }
  | DriveAsk
  | { kind: "driveShow"; space: string; file: string; version: number | null; how: "viewer" | "folder"; page: number | null }
  | { kind: "follow"; href: string; closed: boolean }
  | { kind: "thread"; id: string }
  | { kind: "edit" }
  | { kind: "top"; block: number; prefix: string };

type Native = { postMessage(message: Message): void };

function post(message: Message) {
  const native = (window as unknown as { webkit?: { messageHandlers?: { doklin?: Native } } }).webkit?.messageHandlers
    ?.doklin;
  if (native) native.postMessage(message);
  else (window as unknown as { doklinMessages?: Message[] }).doklinMessages?.push(message);
}

// The Drive blocks of a note ask `backend.drive`, which this page answers
// by asking the app (./drive.ts); a file is shown by the app too.
installBackend(noteBackend(post));
driveLinks.setShower((target, how, page) =>
  post({ kind: "driveShow", space: target.space, file: target.file, version: target.version, how, page: page ?? null }),
);

let crepe: Crepe | null = null;
/** A table's panel, for the editor there is now (./tableBar.ts). */
let panel: TablePanelSession | null = null;
/** Tells the panel of every change to the editor's state. */
const panelFollows = $prose(() => new Plugin({ view: () => ({ update: (v) => panel?.update(v) }) }));
/** A table of the note shown as a sheet, where the app says this device
 *  opens one (./sheet.ts). */
const sheets = new SheetSession(view, (sheet) => post({ kind: "sheet", sheet }));
/** The frontmatter block as the file has it: put back on every write. */
let head = "";
/** The workspace's tag list, for the chips under the title. */
let tagList: TagDef[] = [];
/** The note carried comment bodies inline, which the meta file may not
 *  hold: it is written back in that form, so nothing of them is lost. */
let keepInline = false;

/** Where the note is and what the workspace holds, for its links. */
let links: LinkContext = NO_LINKS;
/** The workspace's documents, as the app last listed them. */
let listed: WorkspaceDocument[] = [];

/** The note is read here, not edited (`Load.reading`). */
let reading = false;
/** Where a double tap asked for Edit while the note was read: the caret
 *  goes there, a place in the note or its title. */
let editAt: number | "title" | null = null;

/** The view to draw: one Doklin can read, while the app shows it. */
function drawnOf(text: string | null, shown: boolean): View | null {
  if (!shown || text === null) return null;
  const read = readView(text);
  return read.ok ? read.view : null;
}

/** A link tapped while the note is read: the app follows it, as the
 *  reader's links (an anchor in the note scrolls here, src/linkOpen.ts). */
const followLink: LinkOpener = (href, link) => post({ kind: "follow", href, closed: link.closed });

/** Where the note's title and its tags are drawn: the first two children of
 *  every note's editor (src/noteHead.ts). */
const slots = noteHeadSlots();

const title = makeTitle(slots.title, {
  rename: (wanted, left) => post({ kind: "title", title: wanted, left }),
  enterBody: () => {
    const v = view();
    if (!v) return;
    v.dispatch(v.state.tr.setSelection(Selection.atStart(v.state.doc)).scrollIntoView());
    v.focus();
  },
  putBack: (message) => post({ kind: "notice", message, share: null }),
});

/** The note's tags under its title, as the reader shows them
 *  (ios/Doklin/TagsRow.swift): the name muted, then the value; one the list
 *  lacks, dashed. */
function showTags() {
  const row = slots.tags;
  row.replaceChildren(
    ...noteTags(head, tagList).map((tag) => {
      const chip = document.createElement("span");
      chip.className = tag.known ? "tag-chip" : "tag-chip is-unknown";
      const name = document.createElement("span");
      name.className = "tag-chip-name";
      name.textContent = tag.name;
      const value = document.createElement("span");
      value.textContent = tagShown(tagList.find((d) => d.name === tag.name), tag, todayHere());
      chip.append(name, value);
      return chip;
    }),
  );
  row.hidden = row.childElementCount === 0;
}

/** What the file would hold: the frontmatter, then the editor's markdown
 *  with its comments as bare markers; and the records of its links and of
 *  the people it mentions. */
function toDisk(editorMarkdown: string): Written {
  const { md, records, people } = splitLinkRecords(editorMarkdown);
  const v = view();
  return {
    markdown: head + (keepInline ? md : extractMarkdown(md).md),
    links: records.map((r) => [r.id, r.file]),
    people: people.map((r) => [r.id, r.member]),
    tables: v ? readTableWidths(v.state.doc) : [],
  };
}

/** A table's widths changed and nothing else may have (a column fitted to
 *  what it holds, a border dragged): a write holds something else now. */
function widthsChanged() {
  if (crepe) post({ kind: "changed", ...toDisk(crepe.getMarkdown()) });
}

/** The note's context at `note` among `documents`; whom it can mention and
 *  who can open it are `from`'s. */
function contextFor(
  note: string,
  documents: WorkspaceDocument[],
  from: Pick<LinkContext, "recent" | "workspace" | "people" | "readers" | "shares">,
): LinkContext {
  const docs = indexDocuments(documents);
  return {
    note: { path: note, section: sectionOf(note, docs) },
    docs,
    recent: from.recent,
    workspace: from.workspace,
    placement: "keyboard",
    people: from.people,
    readers: from.readers,
    shares: from.shares,
    notify: (message, share) => post({ kind: "notice", message, share: share?.id ?? null }),
  };
}

/** How wide the editor's column is: a flowchart is laid out for it, so its words are their real size on a phone. */
function column(): number {
  return document.getElementById("editor")?.clientWidth ?? window.innerWidth;
}
window.addEventListener("resize", () => relayFlowcharts(column()));

function view(): EditorView | null {
  if (!crepe) return null;
  try {
    return crepe.editor.ctx.get(editorViewCtx);
  } catch {
    return null;
  }
}

async function load(input: Load): Promise<void> {
  try {
    if (crepe) {
      panel?.destroy();
      panel = null;
      await crepe.destroy();
      crepe = null;
    }
    sheets.reset();
    const root = document.getElementById("editor");
    if (!root) throw new Error("the page has no editor");
    root.replaceChildren();
    const base = document.querySelector("base") ?? document.head.appendChild(document.createElement("base"));
    base.href = input.base ?? "/";
    const fm = splitFrontmatter(input.markdown);
    head = fm.head;
    tagList = input.tags;
    showTags();
    keepInline = extractMarkdown(fm.body).mthreads.length > 0;
    const meta = input.meta ? parseEntityMeta(input.meta) : null;
    const threads = meta?.mthreads ?? [];
    listed = input.documents;
    driveLinks.setHome(input.drive ?? null);
    links = contextFor(input.note, input.documents, {
      recent: input.recent,
      workspace: input.workspace,
      people: input.people,
      readers: input.readers && new Set(input.readers),
      shares: new Map(Object.entries(input.shares)),
    });
    title.load(input.name);
    const editor = makeCrepe({
      root,
      defaultValue: expandMarkdown(fm.body, threads).md,
      // The phone's own bar does what the Mac's floating toolbar and block
      // handle do; what the document is read and written as is the same. A
      // table is the app's own, as on the Mac (src/tables.ts).
      features: {
        [CrepeFeature.Toolbar]: false,
        [CrepeFeature.BlockEdit]: false,
      },
      featureConfigs: {
        [CrepeFeature.CodeMirror]: { theme: codeTheme, extensions: [codeScroll] },
        placeholder: { text: "Write something…", mode: "doc" },
      },
    });
    editor.editor.config((ctx) => {
      ctx.update(codeBlockConfig.key, (prev) => ({
        ...prev,
        languages: [...prev.languages, mermaidLanguage, drawingLanguage(prev.languages)],
        previewLoading: FLOWCHART_PREVIEW_WAITING,
        renderPreview: (language, content, applyPreview) => {
          if (isDrawingLanguage(language)) {
            if (!content.trim()) return null;
            return drawingPreview(content);
          }
          if (isMermaidLanguage(language)) {
            if (!content.trim()) return null;
            return flowchartPreview(content, column(), applyPreview);
          }
          return prev.renderPreview(language, content, applyPreview);
        },
      }));
    });
    editor.editor.use([...criticCommentSchema, ...criticRemark]);
    editor.editor.use([...inlineCodeNewlines]);
    // Callouts, as on the Mac (src/callout.ts); a tap on one's title opens
    // this page's own picker.
    editor.editor.use(calloutPlugins);
    // The note written back as it was written, as on the Mac
    // (src/asWritten.ts).
    editor.editor.use(asWritten).config(configureAsWritten);
    // As on the Mac: links to documents, the `@` list, and what a copy
    // holds (src/clipboard.ts).
    editor.editor.use(linkPlugins);
    editor.editor.use(mentionPlugin);
    // Drive files in the note (src/driveEmbedView.ts), after the links. The
    // picker is the app's own, behind the + above the keyboard.
    editor.editor.use(driveEmbedPlugins(() => ({ notice: (message) => post({ kind: "notice", message, share: null }) })));
    // Part names, as on the Mac and after the same plugins
    // (src/viewSections.ts); the note's view drawn over its sections, its
    // values, and its title and tags as its first children (src/viewDraw.ts,
    // src/noteHead.ts).
    editor.editor.use(viewSections).config(configureSections);
    editor.editor
      .use(viewDrawPlugin(() => {}))
      .use(viewValuesPlugin)
      .use(noteHeadPlugin);
    editor.editor.use(copyPlugin);
    editor.editor.config((ctx) => {
      configureLinkMark(ctx);
      configureClipboard(ctx);
      configureNotePaste(ctx);
      configureEmbedPaste(ctx);
      ctx.set(linkContextCtx.key, links);
      setNoteRecords(ctx, { links: meta?.links ?? [], people: meta?.people ?? [] });
    });
    // A link is followed while the note is read; while it is edited, a tap
    // on one puts the caret in its words.
    editor.editor.use(linkOpenPlugin(() => (reading ? followLink : undefined)));
    // As on the Mac: typing in a table and selecting its cells, after the
    // links' clipboard rules (src/tables.ts).
    setUpTables(editor.editor, {
      // The widths the note was saved with on a Mac, drawn here and handed
      // back with every write (`tables`): a header renamed here takes its
      // table's widths along.
      widths: { initial: meta?.tcols ?? [], sink: () => widthsChanged },
      grips: "touch",
      sheets: sheets.host,
    });
    editor.editor.use(panelFollows);
    editor.editor.use(firstBlockPlugin);
    // Last, so the menus and the editor's own keys have them first.
    editor.editor.use(leaveTopPlugin(() => () => title.focus(false)));
    editor.on((api) => {
      api.markdownUpdated((_ctx, markdown) => post({ kind: "changed", ...toDisk(markdown) }));
      api.selectionUpdated(() => report());
    });
    reading = input.reading;
    editAt = null;
    await editor.create();
    crepe = editor;
    // Every comment the note has must come out of the editor again: one
    // whose marker would not (its body is missing from the meta file) makes
    // the note one to read here, not to edit.
    const kept = markerIds(extractMarkdown(splitLinkRecords(editor.getMarkdown()).md).md);
    const lost = [...markerIds(extractMarkdown(fm.body).md)].filter((id) => !kept.has(id));
    if (lost.length > 0) {
      await editor.destroy();
      crepe = null;
      root.replaceChildren();
      post({ kind: "failed", message: "Editing this note here would lose some of its comments, so it can only be read on this iPhone." });
      return;
    }
    const v = view();
    if (v) {
      // Its sections folded and its view drawn while the app shows it, and
      // its title and tags in it: the markdown is the same either way.
      showView(v, drawnOf(input.view, input.shown));
      showHead(v, slots);
    }
    // The baseline: what the note reads as once the editor has it. Saving
    // is measured from this, so opening a note never rewrites it.
    post({ kind: "loaded", ...toDisk(editor.getMarkdown()) });
    if (v) {
      // Named, so it is told apart from the title in it.
      v.dom.setAttribute("aria-label", "Note");
      v.dom.addEventListener(CALLOUT_PICK_EVENT, (e) => openPicker(v, (e as CustomEvent<CalloutPickDetail>).detail));
      readingTaps(v);
      panel = new TablePanelSession(editor.editor.ctx, v, (now) => post({ kind: "tablePanel", panel: now }));
      readsAs(v, reading);
      if (reading) {
        // Read: where the reader was, with no keyboard.
        editor.setReadonly(true);
        title.editable(false);
        place(v, input.block, input.prefix);
      } else if (input.naming) {
        title.focus(true);
      } else {
        place(v, input.block, input.prefix);
        v.focus();
      }
    }
    report();
  } catch (error) {
    post({ kind: "failed", message: error instanceof Error ? error.message : String(error) });
  }
}

/** Put the caret at the start of the note's block the reader was on —
 *  found by its index, checked by its first words, found by them when the
 *  two parsers count blocks differently — and bring it into view. The
 *  note's own blocks, through a part (src/viewSections.ts). */
function place(v: EditorView, block: number | null, prefix: string | null) {
  const doc = v.state.doc;
  const blocks: { node: ProseNode; pos: number }[] = [];
  eachNoteBlock(doc, (node, pos) => {
    blocks.push({ node, pos });
  });
  if (block === null || blocks.length === 0) return;
  const wanted = (prefix ?? "").trim().slice(0, 40);
  const fits = (index: number) => index < blocks.length && blocks[index].node.textContent.trim().startsWith(wanted);
  let index = Math.min(block, blocks.length - 1);
  if (wanted && !fits(index)) {
    for (let i = 0; i < blocks.length; i++) {
      if (fits(i)) {
        index = i;
        break;
      }
    }
  }
  const pos = blocks[index].pos;
  const selection = TextSelection.near(doc.resolve(Math.min(pos + 1, doc.content.size)));
  v.dispatch(v.state.tr.setSelection(selection));
  try {
    const at = v.domAtPos(selection.from);
    const element = at.node.nodeType === Node.TEXT_NODE ? at.node.parentElement : (at.node as HTMLElement);
    element?.scrollIntoView({ block: "start" });
  } catch {
    // a position that can't be shown yet: the top it is
  }
}

/* ---------- A note read here ---------- */

/** What the note is to VoiceOver: a text box while it is edited (Milkdown
 *  makes the editor one), and while it is read a document, whose headings,
 *  paragraphs and a view's tabs are read and moved through one by one. A
 *  text box that takes no keys would be read as one field. */
function readsAs(v: EditorView, read: boolean) {
  v.dom.setAttribute("role", read ? "document" : "textbox");
}

/** What two taps make a double tap within: as long apart, and as far. */
const DOUBLE_TAP_MS = 350;
const DOUBLE_TAP_SLOP = 24;

/** While the note is read: a tap on a comment's words opens its thread,
 *  and a double tap asks for Edit where it was (`edit`). The reader's own
 *  double tap, as ios/Doklin's reader has it. */
function readingTaps(v: EditorView) {
  let last: { at: number; x: number; y: number } | null = null;
  v.dom.addEventListener("pointerup", (e) => {
    if (!reading || !e.isPrimary) return;
    const now = { at: e.timeStamp, x: e.clientX, y: e.clientY };
    const twice =
      last !== null && now.at - last.at < DOUBLE_TAP_MS && Math.abs(now.x - last.x) < DOUBLE_TAP_SLOP && Math.abs(now.y - last.y) < DOUBLE_TAP_SLOP;
    last = twice ? null : now;
    if (!twice) return;
    // On the title: Edit with the caret in it, as the reader's title asks.
    const target = e.target instanceof Node ? e.target : null;
    editAt = target && slots.title.contains(target) ? "title" : (fieldHit(e)?.pos ?? v.posAtCoords({ left: e.clientX, top: e.clientY })?.pos ?? null);
    post({ kind: "edit" });
  });
  v.dom.addEventListener("click", (e) => {
    if (!reading) return;
    const words = (e.target as HTMLElement | null)?.closest?.(".critic-anchor[data-comment-id]");
    const id = words?.getAttribute("data-comment-id");
    if (!id || words?.closest("a[href]")) return;
    post({ kind: "thread", id });
  });
}

/** The note's block at the top of the screen, counted as `place` counts
 *  them, with what its text begins with; null when there is none. A block
 *  the view hides (a tab not shown, a closed section's) is on no screen. */
function topBlock(v: EditorView): { block: number; prefix: string; pos: number } | null {
  let found: { block: number; prefix: string; pos: number } | null = null;
  let index = 0;
  eachNoteBlock(v.state.doc, (node, pos) => {
    const dom = v.nodeDOM(pos);
    if (dom instanceof HTMLElement && dom.getBoundingClientRect().bottom > 0 && dom.getClientRects().length > 0) {
      found = { block: index, prefix: node.textContent.trim().slice(0, 40), pos };
      return false;
    }
    index += 1;
  });
  return found;
}

// While the note is read, the app hears which block is at the top of the
// screen once scrolling stops: the page is shown again there when it was
// another note's meanwhile.
let scrolled: number | null = null;
window.addEventListener(
  "scroll",
  () => {
    if (!reading) return;
    if (scrolled !== null) window.clearTimeout(scrolled);
    scrolled = window.setTimeout(() => {
      scrolled = null;
      const v = view();
      const top = reading && v ? topBlock(v) : null;
      if (top) post({ kind: "top", block: top.block, prefix: top.prefix });
    }, 200);
  },
  { passive: true },
);

/** Read → edited, in place: the note takes keys when `editable` (no other
 *  device holds it), with the caret where a double tap asked for Edit,
 *  else at the start of the block at the top of the screen. The note does
 *  not move. */
function edit(editable: boolean) {
  const v = view();
  if (!crepe || !v) return;
  reading = false;
  readsAs(v, false);
  crepe.setReadonly(!editable);
  title.editable(editable);
  const tapped = editAt;
  editAt = null;
  if (tapped === "title") {
    if (editable) title.focus(false);
    report();
    return;
  }
  const top = tapped === null ? topBlock(v) : null;
  const at = tapped ?? (top ? top.pos + 1 : null);
  if (at !== null) {
    const doc = v.state.doc;
    v.dispatch(v.state.tr.setSelection(TextSelection.near(doc.resolve(Math.min(at, doc.content.size)))));
  }
  if (editable) {
    const field = fieldAt(v, v.state.selection.head);
    if (field) {
      field.view.dispatch(field.view.state.tr.setSelection(TextSelection.create(field.view.state.doc, field.offset)));
      field.view.focus();
    } else v.focus();
  }
  report();
}

/** Edited → read, in place: the keyboard goes, and the note takes no keys. */
function read() {
  reading = true;
  editAt = null;
  (document.activeElement as HTMLElement | null)?.blur();
  crepe?.setReadonly(true);
  title.editable(false);
  const v = view();
  if (v) readsAs(v, true);
}

/** Tell the bar which marks and which kind of block the caret is in, and
 *  the selection menu whether words of the note are selected. */
let reporting = false;
function report() {
  if (reporting) return;
  reporting = true;
  requestAnimationFrame(() => {
    reporting = false;
    const v = view();
    if (!v) return;
    const { selection, storedMarks } = v.state;
    const marks = new Set<string>();
    if (selection.empty) {
      for (const mark of storedMarks ?? selection.$from.marks()) marks.add(mark.type.name);
    } else {
      v.state.doc.nodesBetween(selection.from, selection.to, (node) => {
        for (const mark of node.marks) marks.add(mark.type.name);
      });
    }
    // Words selected in the title are not the note's.
    const active = document.activeElement;
    const selected = !selection.empty && v.dom.contains(active) && !slots.title.contains(active);
    post({ kind: "selection", marks: [...marks], block: blockAt(v), selected, table: tableAt(v.state) });
  });
}

// The title taking focus changes what is selected in the note, with no
// change to the editor's own selection.
document.addEventListener("focusin", report);

function blockAt(v: EditorView): string {
  const $from = v.state.selection.$from;
  for (let depth = $from.depth; depth > 0; depth--) {
    const node = $from.node(depth);
    switch (node.type.name) {
      case "list_item":
        if (node.attrs.checked !== null && node.attrs.checked !== undefined) return "todo";
        return node.attrs.listType === "ordered" ? "ordered" : "bullet";
      case "blockquote":
        return "quote";
      case "code_block":
        return "codeBlock";
      case "heading":
        return `heading${node.attrs.level}`;
    }
  }
  return "text";
}

/** The workspace's documents changed: each link shown where its file is
 *  now. */
function documents(list: WorkspaceDocument[]) {
  if (!links.note) return;
  listed = list;
  links = contextFor(links.note.path, list, links);
  follow();
}

/** The workspace's people changed, who can open the note did (a share made
 *  from the notice, say), or what is shared and which private libraries
 *  there are: the list `@` opens offers them as they are now, and each
 *  mention shows its person's name now. */
function people(now: Pick<Load, "people" | "readers" | "shares">) {
  if (!links.note) return;
  links = { ...links, people: now.people, readers: now.readers && new Set(now.readers), shares: new Map(Object.entries(now.shares)) };
  follow();
}

/** The editor takes the note's context as it is now. The app hears what
 *  the note held first, then what it holds: the first is said before the
 *  editor knows the new context, which is what it writes a link by. */
function follow() {
  const v = view();
  if (!crepe || !v) return;
  post({ kind: "changed", ...toDisk(crepe.getMarkdown()) });
  crepe.editor.ctx.set(linkContextCtx.key, links);
  if (relinkDocument(v, links)) post({ kind: "relinked", ...toDisk(crepe.getMarkdown()) });
}

/** The app answered a title: the note's name, and where it is, now. Its
 *  folder is the same, so its links lead where they did. */
function named(answer: { name: string; note: string; title: string; problem: string | null }) {
  title.named(answer.name, answer.title, answer.problem);
  if (!links.note || links.note.path === answer.note) return;
  links = contextFor(answer.note, listed, links);
  crepe?.editor.ctx.set(linkContextCtx.key, links);
}

/** One thing the bar asked for. */
function command(name: string) {
  if (!crepe) return;
  const ctx = crepe.editor.ctx;
  const commands = ctx.get(commandsCtx);
  const v = view();
  // A note that is another device's to change takes no key of the bar.
  if (!v?.editable) return;
  // Only inline changes have a mapping from a template field to Markdown.
  if (fieldAt(v, v.state.selection.head) && !["bold", "italic", "strike", "code", "undo", "redo"].includes(name)) return;
  if (name.startsWith("table")) {
    // More asks for the panel, which is up in the keyboard's place. Every
    // other key of a table is one of the keyboard's: with a panel up, it is
    // pressed from the cell the panel was about, and the keyboard is back.
    if (name === "tableMore") tableCommand(ctx, v, name);
    else {
      panel?.toKeys();
      if (name === "table") insertTable()(v.state, v.dispatch);
      else tableCommand(ctx, v, name);
      v.focus();
    }
    report();
    return;
  }
  switch (name) {
    case "bold":
      commands.call(toggleStrongCommand.key);
      break;
    case "italic":
      commands.call(toggleEmphasisCommand.key);
      break;
    case "strike":
      commands.call(toggleStrikethroughCommand.key);
      break;
    case "code":
      commands.call(toggleInlineCodeCommand.key);
      break;
    case "text":
      commands.call(turnIntoTextCommand.key);
      break;
    case "heading1":
    case "heading2":
    case "heading3":
      commands.call(wrapInHeadingCommand.key, Number(name.slice(-1)));
      break;
    case "bullet":
      commands.call(wrapInBulletListCommand.key);
      break;
    case "ordered":
      commands.call(wrapInOrderedListCommand.key);
      break;
    case "todo":
      todo();
      break;
    case "quote":
      commands.call(wrapInBlockquoteCommand.key);
      break;
    case "codeBlock":
      commands.call(createCodeBlockCommand.key);
      break;
    case "indent":
      commands.call(sinkListItemCommand.key);
      break;
    case "outdent":
      commands.call(liftListItemCommand.key);
      break;
    case "undo":
      commands.call(undoCommand.key);
      break;
    case "redo":
      commands.call(redoCommand.key);
      break;
  }
  // A panel up keeps the keyboard's place: Undo there undoes what the
  // panel did, and the panel stays.
  if (!panel?.up) (fieldAt(v, v.state.selection.head)?.view ?? v).focus();
  report();
}

/** A to-do: the block as a list item with an unticked box. */
function todo() {
  const v = view();
  if (!v || !crepe) return;
  const inItem = () => {
    const $from = v.state.selection.$from;
    for (let depth = $from.depth; depth > 0; depth--) {
      if ($from.node(depth).type.name === "list_item") return depth;
    }
    return null;
  };
  if (inItem() === null) crepe.editor.ctx.get(commandsCtx).call(wrapInBulletListCommand.key);
  const depth = inItem();
  if (depth === null) return;
  const $from = v.state.selection.$from;
  const item = $from.node(depth);
  const checked = item.attrs.checked === null || item.attrs.checked === undefined ? false : null;
  const at = v.state.selection.from;
  v.dispatch(v.state.tr.setNodeMarkup($from.before(depth), undefined, { ...item.attrs, checked }));
  // The item is drawn again, with its box, after this: then the caret goes
  // back where it was.
  const back = () => {
    const doc = v.state.doc;
    v.dispatch(v.state.tr.setSelection(TextSelection.near(doc.resolve(Math.min(at, doc.content.size)))));
    v.focus();
  };
  setTimeout(back, 0);
}

/* ---------- The callout picker ----------
   The Mac's (src/CalloutPicker.tsx) on a phone: under the tapped title, one
   44pt row per kind — icon, name, meaning — a check on the current one, then
   Remove callout. A tap outside closes it. This page has no other layers, so
   it keeps its own outside-tap listener. */
let picker: { el: HTMLElement; close: () => void } | null = null;

function openPicker(v: EditorView, detail: CalloutPickDetail) {
  const reopen = picker?.el.dataset.pos === String(detail.pos);
  picker?.close();
  if (reopen) return; // a second tap on the same title closes it
  const el = document.createElement("div");
  el.className = "callout-picker";
  el.dataset.pos = String(detail.pos);
  el.setAttribute("role", "menu");
  const rows = CALLOUT_KINDS.map(
    (k) => `<button type="button" role="menuitemradio" aria-checked="${k === detail.kind}" class="callout-picker-row callout-${k}" data-kind="${k}">
${calloutIconSvg(k, "callout-picker-icon")}<span class="callout-picker-name">${CALLOUTS[k].name}</span>${
      k === detail.kind
        ? '<svg class="callout-picker-check" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="20 6 9 17 4 12"/></svg>'
        : "<span></span>"
    }<span class="callout-picker-meaning">${CALLOUTS[k].meaning}</span></button>`,
  ).join("");
  el.innerHTML = `${rows}<div class="callout-picker-sep" role="separator"></div><button type="button" role="menuitem" class="callout-picker-remove">Remove callout</button>`;
  document.body.appendChild(el);
  const r = detail.anchor.getBoundingClientRect();
  el.style.top = `${window.scrollY + r.bottom + 6}px`;
  el.style.left = `${Math.max(8, Math.min(r.left - 4, window.innerWidth - el.offsetWidth - 8))}px`;
  detail.anchor.classList.add("is-open");
  const outside = (e: PointerEvent) => {
    if (!el.contains(e.target as Node) && !detail.anchor.contains(e.target as Node)) close();
  };
  const close = () => {
    window.removeEventListener("pointerdown", outside, true);
    detail.anchor.classList.remove("is-open");
    el.remove();
    picker = null;
  };
  window.addEventListener("pointerdown", outside, true);
  el.addEventListener("mousedown", (e) => e.preventDefault());
  el.addEventListener("click", (e) => {
    const button = (e.target as HTMLElement).closest("button");
    if (!button) return;
    close();
    const kind = button.dataset.kind;
    if (kind) setCalloutKind(v, detail.pos, kind as (typeof CALLOUT_KINDS)[number]);
    else removeCallout(v, detail.pos);
    v.focus();
  });
  picker = { el, close };
}

/** The light or dark palette, as the phone is set. */
function theme() {
  const dark = window.matchMedia("(prefers-color-scheme: dark)");
  const apply = () => (document.documentElement.dataset.theme = dark.matches ? "dark" : "light");
  apply();
  dark.addEventListener("change", apply);
}

theme();

declare global {
  interface Window {
    doklin: {
      load: (input: Load) => Promise<void>;
      head: (now: { head: string; tags: TagDef[] }) => void;
      documents: (list: WorkspaceDocument[]) => void;
      people: (now: Pick<Load, "people" | "readers" | "shares">) => void;
      named: (answer: { name: string; note: string; title: string; problem: string | null }) => void;
      command: (name: string) => void;
      markdown: () => Written | null;
      editable: (on: boolean) => void;
      blur: () => void;
      focus: () => void;
      copyAsMarkdown: () => Promise<void>;
      tablePanel: (part: PanelPart) => void;
      tableRun: (part: PanelPart, name: string) => string | null;
      tablePanelClosed: () => void;
      sheets: (set: SheetsSet) => void;
      sheetLeave: () => void;
      sheetFit: () => void;
      driveAnswer: (id: number, answer: DriveAnswered) => void;
      driveEvent: (name: string, payload: string) => void;
      insertDrive: (file: { url: string; name: string; form: "auto" | "link" }) => boolean;
      uploadFiles: (files: Staged[]) => boolean;
      edit: (editable: boolean) => void;
      read: () => void;
      scrollTo: (block: number, prefix: string) => void;
      view: (text: string | null, shown: boolean) => void;
      fit: (text: string, note: string, name: string) => { reads: boolean; problems: string[] };
    };
  }
}

window.doklin = {
  load,
  head: (now) => {
    head = now.head;
    tagList = now.tags;
    showTags();
  },
  documents,
  people,
  named,
  command,
  markdown: () => (crepe ? toDisk(crepe.getMarkdown()) : null),
  editable: (on: boolean) => {
    // A note read here takes no keys, whoever holds it.
    if (reading) return;
    crepe?.setReadonly(!on);
    title.editable(on);
  },
  edit,
  read,
  scrollTo: (block, prefix) => {
    const v = view();
    if (v) place(v, block, prefix);
  },
  view: (text, shown) => {
    const v = view();
    if (v) showView(v, drawnOf(text, shown));
  },
  fit: (text, note, name) => {
    const read = readView(text);
    return read.ok ? { reads: true, problems: viewFit(read.view, note, name) } : { reads: false, problems: [read.problem] };
  },
  blur: () => (document.activeElement as HTMLElement | null)?.blur(),
  focus: () => {
    panel?.toKeys();
    const v = view();
    if (v) focusSheet(v);
  },
  tablePanel: (part) => panel?.show(part),
  tableRun: (part, name) => panel?.run(part, name) ?? null,
  tablePanelClosed: () => panel?.closed(),
  sheets: (set) => sheets.say(set),
  sheetLeave: () => sheets.leave(),
  sheetFit: () => sheets.fit(),
  driveAnswer,
  driveEvent,
  insertDrive: (file) => {
    const v = view();
    if (!v?.editable) return false;
    insertDriveFile(v, v.state.selection.from, { url: file.url, name: file.name }, file.form);
    return true;
  },
  uploadFiles: (files) => {
    const v = view();
    if (!v?.editable || !driveLinks.home()) return false;
    uploadFilesAt(v, v.state.selection.from, files.map(staged));
    return true;
  },
  copyAsMarkdown: async () => {
    const v = view();
    if (!crepe || !v) return;
    const notice = copyAsMarkdownNotice(await copyAsMarkdown(crepe.editor.ctx, v));
    if (notice) post({ kind: "notice", message: notice, share: null });
  },
};

post({ kind: "ready" });
