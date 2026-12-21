// A note's title and its tags, the first two children of its editor, in
// every note (docs/views.md, *The structure a view sees*; docs/architecture.md,
// *A note's title and tags*). The host draws them (DocTitle, TagsRow) into
// two elements of its own, which the editor puts at the note's start as
// widgets: they stand in the note's box, where a view's stylesheet reaches
// them as `.title` and `.tags`, and nothing of them is in the document or
// its Markdown. The editor takes no event and no selection from them: the
// title's field and the tags' buttons answer their own.
//
// The elements are the host's, kept for as long as its pane is, so the
// title being typed keeps its words when the note's editor is made again.

import { Plugin, PluginKey } from "@milkdown/kit/prose/state";
import { Decoration, DecorationSet, type EditorView } from "@milkdown/kit/prose/view";
import { $prose } from "@milkdown/kit/utils";
import { TAGS_CLASS, TITLE_CLASS } from "./viewEditorCss";

/** Where the host draws a note's title and its tags. */
export type NoteHead = { title: HTMLElement; tags: HTMLElement };

/** The class of an editor with a title and tags in it. */
export const HEADED_CLASS = "dk-headed";

type HeadState = { head: NoteHead | null; decos: DecorationSet };

const headKey = new PluginKey<HeadState>("dk-note-head");

/** Two elements for a pane's title and tags, for its notes' editors. */
export function noteHeadSlots(): NoteHead {
  const slot = (className: string) => {
    const el = document.createElement("div");
    el.className = className;
    el.contentEditable = "false";
    // A press on it, not on its field or a button, rests here and not in
    // the note, which would otherwise take the keys with nowhere to type.
    el.tabIndex = -1;
    return el;
  };
  return { title: slot(TITLE_CLASS), tags: slot(TAGS_CLASS) };
}

// Raw: the element is the host's as it made it, with no class of the
// editor's own, so it is a child of the note like its blocks.
const widget = (dom: HTMLElement, key: string, side: number) =>
  Decoration.widget(0, dom, { side, key, raw: true, stopEvent: () => true, ignoreSelection: true });

export const noteHeadPlugin = $prose(
  () =>
    new Plugin<HeadState>({
      key: headKey,
      state: {
        init: () => ({ head: null, decos: DecorationSet.empty }),
        apply(tr, st) {
          const head = tr.getMeta(headKey) as NoteHead | null | undefined;
          if (head === undefined) return tr.docChanged ? { ...st, decos: st.decos.map(tr.mapping, tr.doc) } : st;
          return {
            head,
            decos: head ? DecorationSet.create(tr.doc, [widget(head.title, "dk-note-title", -3), widget(head.tags, "dk-note-tags", -2)]) : DecorationSet.empty,
          };
        },
      },
      props: {
        decorations: (state) => headKey.getState(state)?.decos,
        attributes: (state): Record<string, string> => (headKey.getState(state)?.head ? { class: HEADED_CLASS } : {}),
      },
    }),
);

// Which editor has each head: one at a time, since an element stands in
// one place. An editor that is replaced can live on a while out of the
// page (Milkdown destroys it later, or never), and two holding one head
// would each take it back from the other at every redraw, for ever.
const holders = new WeakMap<NoteHead, EditorView>();

const put = (view: EditorView, head: NoteHead | null) =>
  view.dispatch(view.state.tr.setMeta(headKey, head).setMeta("addToHistory", false));

/** What has the focus in `head`, given back once its elements stand in
 *  another editor: an element taken out of the page loses the focus. */
function focusIn(head: NoteHead): (() => void) | null {
  const el = document.activeElement;
  if (!(el instanceof HTMLElement) || !(head.title.contains(el) || head.tags.contains(el))) return null;
  const field = el instanceof HTMLTextAreaElement || el instanceof HTMLInputElement ? el : null;
  const range = field && ([field.selectionStart, field.selectionEnd, field.selectionDirection] as const);
  return () => {
    if (!el.isConnected || document.activeElement === el) return;
    el.focus({ preventScroll: true });
    if (field && range && range[0] !== null && range[1] !== null) field.setSelectionRange(range[0], range[1], range[2] ?? undefined);
  };
}

/** Put `head` at the note's start, taking it from the editor that had it,
 *  or take the title and tags out (null). */
export function showHead(view: EditorView, head: NoteHead | null): void {
  const had = headKey.getState(view.state)?.head ?? null;
  if (had === head) return;
  if (had && holders.get(had) === view) holders.delete(had);
  let focusBack: (() => void) | null = null;
  if (head) {
    const other = holders.get(head);
    if (other && other !== view && !other.isDestroyed) {
      focusBack = focusIn(head);
      put(other, null);
    }
    holders.set(head, view);
  }
  put(view, head);
  focusBack?.();
}
