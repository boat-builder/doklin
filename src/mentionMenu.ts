// The list `@` opens in a note: the editor's way to pick a date, a person
// or a document.
//
// What it offers, when it opens and when it ends are the `@` list's own
// rules, the same wherever an `@` is typed (src/atList.ts), and so is the
// list on screen (src/atListView.ts). Here is the note's side of it: an `@`
// opens it in text, never in code or in a link's words; ↑ ↓ choose, Enter
// or Tab picks, a click or a tap picks; Esc leaves the text as typed, and
// so does taking the caret out of it.
//
// Picking replaces the `@` and what followed it: a date with its words, a
// document with a named link (`insertDocumentLink`, src/linkMark.ts), a
// person with a pill (`insertPerson`, src/personNode.ts). Only a person's
// mention keeps an `@` in the note's text; until something is picked the
// `@` is typed text.

import type { Ctx } from "@milkdown/kit/ctx";
import { Plugin, PluginKey, type EditorState } from "@milkdown/kit/prose/state";
import type { EditorView } from "@milkdown/kit/prose/view";
import { $prose } from "@milkdown/kit/utils";
import { atEnded, atHolds, atNone, atOpens, atRows, type AtRow, type AtSource } from "./atList";
import { AtListView } from "./atListView";
import { todayHere } from "./docDates";
import { pickNotice } from "./docLinks";
import { cannotOpenNotice, sameNameNotice } from "./docPeople";
import { insertDocumentLink, linkContextCtx, type LinkContext } from "./linkMark";
import { insertPerson, mentionedAs } from "./personNode";

type Open = { at: number; query: string; index: number };
type MentionState = Open | null;
type MentionMeta = { open: number } | { close: true } | { index: number };

const mentionKey = new PluginKey<MentionState>("doklin-mention");

/** Whether an `@` typed at `pos` opens the list. */
function opensAt(state: EditorState, pos: number): boolean {
  const $pos = state.doc.resolve(pos);
  if (!$pos.parent.isTextblock || $pos.parent.type.spec.code) return false;
  if ($pos.marks().some((m) => m.type.name === "inlineCode" || m.type.name === "link")) return false;
  // What is before it in its block, a pill or a break as a line's end.
  const before = state.doc.textBetween($pos.start(), pos, "\n", "\n");
  return atOpens(before, before.length);
}

/** The open list after `state`: still around its `@`, with what follows it
 *  up to the caret as the query; null once the caret has left it. */
function follow(at: number, state: EditorState, index: number): MentionState {
  const { selection, doc } = state;
  if (!selection.empty || at >= doc.content.size) return null;
  const $caret = selection.$from;
  const $at = doc.resolve(at);
  if ($caret.pos <= at || $at.parent !== $caret.parent) return null;
  if (doc.textBetween(at, at + 1) !== "@") return null;
  const query = doc.textBetween(at + 1, $caret.pos, "\n", "\n");
  return atHolds(query) ? { at, query, index } : null;
}

const menuOf = (state: EditorState): MentionState => mentionKey.getState(state) ?? null;

/** What the note's list offers from: its people, where they can be
 *  mentioned (it has a place in a workspace whose people are known), and
 *  the workspace's documents. */
const sourceOf = (ctx: LinkContext): AtSource => ({
  people: ctx.note !== null ? ctx.people : null,
  readers: ctx.readers,
  docs: { index: ctx.docs, from: ctx.note?.path ?? null, recent: ctx.recent },
});

function pick(view: EditorView, open: Open, row: AtRow, ctx: LinkContext) {
  const to = view.state.selection.from;
  if (row.kind === "date") {
    view.dispatch(view.state.tr.insertText(`${row.offer.words} `, open.at, to).setMeta(mentionKey, { close: true }).scrollIntoView());
    return;
  }
  if (row.kind === "person") {
    const other = mentionedAs(view.state.doc, row.person.name);
    insertPerson(view, open.at, to, row.person);
    view.dispatch(view.state.tr.setMeta(mentionKey, { close: true }));
    if (other !== null && other !== row.person.id) ctx.notify(sameNameNotice(row.person));
    else if (!row.opens) ctx.notify(cannotOpenNotice(row.person), row.person);
    return;
  }
  // A tag in a note's text calls nobody: no agent is offered here.
  if (row.kind === "agent") return;
  insertDocumentLink(view, open.at, to, row.doc, ctx);
  view.dispatch(view.state.tr.setMeta(mentionKey, { close: true }));
  const notice = ctx.note ? pickNotice(row.doc, ctx.note.section, ctx.shares?.get(row.doc.section ?? "") ?? null) : null;
  if (notice) ctx.notify(notice);
}

/** The note's list: what it offers now, and the list on screen. */
class NoteList {
  private rows: AtRow[] = [];
  private readonly list: AtListView;

  constructor(
    private view: EditorView,
    private readonly ctx: Ctx,
  ) {
    this.list = new AtListView({
      anchor: () => {
        const open = menuOf(this.view.state);
        if (!open) return null;
        if (this.links.placement === "keyboard") return "keyboard";
        try {
          return this.view.coordsAtPos(open.at);
        } catch {
          return null;
        }
      },
      pick: (row) => {
        const now = menuOf(this.view.state);
        if (now) pick(this.view, now, row, this.links);
      },
      point: (index) => {
        const now = menuOf(this.view.state);
        if (now && now.index !== index) this.view.dispatch(this.view.state.tr.setMeta(mentionKey, { index }));
      },
    });
  }

  private get links(): LinkContext {
    return this.ctx.get(linkContextCtx.key);
  }

  update(view: EditorView) {
    this.view = view;
    const open = menuOf(view.state);
    if (!open) {
      this.rows = [];
      this.list.hide();
      return;
    }
    const links = this.links;
    const source = sourceOf(links);
    const found = atRows(open.query, source, todayHere());
    if (atEnded(open.query, found)) {
      // A space with nothing to pick: it was text after all.
      queueMicrotask(() => {
        if (menuOf(this.view.state)) this.view.dispatch(this.view.state.tr.setMeta(mentionKey, { close: true }));
      });
      return;
    }
    this.rows = found;
    const none = atNone(open.query, source);
    if (found.length === 0 && none === null) {
      this.list.hide();
      return;
    }
    this.list.show(
      found,
      Math.min(open.index, Math.max(0, found.length - 1)),
      none,
      links.note ? { section: links.note.section, workspace: links.workspace, shares: links.shares } : null,
    );
  }

  pickSelected(): boolean {
    const open = menuOf(this.view.state);
    if (!open || this.rows.length === 0) return false;
    pick(this.view, open, this.rows[Math.min(open.index, this.rows.length - 1)], this.links);
    return true;
  }

  get count() {
    return this.rows.length;
  }

  destroy() {
    this.list.destroy();
  }
}

export const mentionPlugin = $prose((ctx) => {
  let list: NoteList | null = null;
  return new Plugin<MentionState>({
    key: mentionKey,
    state: {
      init: () => null,
      apply(tr, prev, _old, state) {
        const meta = tr.getMeta(mentionKey) as MentionMeta | undefined;
        if (meta && "close" in meta) return null;
        if (meta && "open" in meta) return follow(meta.open, state, 0);
        if (!prev) return null;
        const index = meta && "index" in meta ? meta.index : 0;
        const at = tr.mapping.mapResult(prev.at, 1);
        if (at.deleted) return null;
        const next = follow(at.pos, state, index);
        // The same query keeps the row the reader moved to.
        return next && !meta && next.query === prev.query ? { ...next, index: prev.index } : next;
      },
    },
    props: {
      handleTextInput(view, from, to, text) {
        if (text !== "@" || !view.editable || !opensAt(view.state, from)) return false;
        view.dispatch(view.state.tr.insertText("@", from, to).setMeta(mentionKey, { open: from }));
        // Somebody invited since the people were last asked for is in it.
        ctx.get(linkContextCtx.key).asked?.();
        return true;
      },
      handleKeyDown(view, event) {
        const open = menuOf(view.state);
        if (!open || !list) return false;
        const count = list.count;
        switch (event.key) {
          case "ArrowDown":
          case "ArrowUp": {
            if (count === 0) return true;
            const step = event.key === "ArrowDown" ? 1 : count - 1;
            view.dispatch(view.state.tr.setMeta(mentionKey, { index: (Math.min(open.index, count - 1) + step) % count }));
            return true;
          }
          case "Enter":
          case "Tab":
            if (event.shiftKey || event.metaKey || event.ctrlKey || event.altKey) return false;
            return list.pickSelected();
          case "Escape":
            view.dispatch(view.state.tr.setMeta(mentionKey, { close: true }));
            return true;
          default:
            return false;
        }
      },
      handleDOMEvents: {
        // Leaving the note closes the list; a moment later, so a tap on a
        // row that took the focus (a phone) still picks it first.
        blur: (view) => {
          window.setTimeout(() => {
            if (!view.isDestroyed && !view.hasFocus() && menuOf(view.state)) {
              view.dispatch(view.state.tr.setMeta(mentionKey, { close: true }));
            }
          }, 200);
          return false;
        },
      },
    },
    view(view) {
      list = new NoteList(view, ctx);
      return {
        update: (v) => list?.update(v),
        destroy: () => {
          list?.destroy();
          list = null;
        },
      };
    },
  });
});
