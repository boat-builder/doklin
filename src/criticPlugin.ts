// CriticMarkup editorial comments — Milkdown (ProseMirror) $prose plugins.
//
// The persistent highlight + thread data live in the `critic_comment` mark
// (see criticMark.ts). This plugin covers the *ephemeral* / view concern:
//
//   criticActivePlugin — paints the "active" thread (the one whose card is
//     selected in the rail) with an extra decoration on every one of its
//     anchor runs. Active state is transient UI, not document data, so it
//     lives here rather than on the mark. It is keyed by thread id, so it
//     survives edits elsewhere and vanishes by itself the moment the thread's
//     marks are gone (delete, cut, undo) — no stale highlight can linger.
//
//   criticEscapePlugin — Esc in the note puts away the card that lies over
//     it (CommentsRail's `over`).
//
// A copy never holds a comment (src/clipboard.ts); the verbatim "with
// comments" copy is a separate explicit action in the app's Settings menu.

import { $prose } from "@milkdown/kit/utils";
import { Plugin, PluginKey } from "@milkdown/kit/prose/state";
import { Decoration, DecorationSet } from "@milkdown/kit/prose/view";
import type { EditorView } from "@milkdown/kit/prose/view";
import type { Node as ProseNode } from "@milkdown/kit/prose/model";
import { collectThreads } from "./criticMark";

/* ---------- Active thread highlight ---------- */

type ActiveState = { id: string | null; decos: DecorationSet };

export const criticActiveKey = new PluginKey<ActiveState>("doklin-critic-active");

function buildDecos(doc: ProseNode, id: string | null): DecorationSet {
  if (!id) return DecorationSet.empty;
  const thread = collectThreads(doc).find((t) => t.id === id);
  if (!thread) return DecorationSet.empty;
  return DecorationSet.create(
    doc,
    thread.ranges.map((r) =>
      Decoration.inline(r.from, r.to, { class: "critic-anchor-active" }),
    ),
  );
}

export const criticActivePlugin = $prose(
  () =>
    new Plugin<ActiveState>({
      key: criticActiveKey,
      state: {
        init: () => ({ id: null, decos: DecorationSet.empty }),
        apply(tr, value) {
          // A set/clear request wins outright (meta is `null` to clear).
          const meta = tr.getMeta(criticActiveKey) as string | null | undefined;
          const id = meta !== undefined ? meta : value.id;
          if (!id) return { id: null, decos: DecorationSet.empty };
          // Rebuild from the marks themselves whenever the doc (or the
          // selection of active thread) changes: the decoration always
          // mirrors where the thread's runs ARE, and disappears with them.
          if (meta !== undefined || tr.docChanged) {
            return { id, decos: buildDecos(tr.doc, id) };
          }
          return value;
        },
      },
      props: {
        decorations(state) {
          return criticActiveKey.getState(state)?.decos ?? null;
        },
      },
    }),
);

// Set (or clear, with null) which thread is visually active.
export function setActiveThread(view: EditorView, id: string | null): void {
  view.dispatch(view.state.tr.setMeta(criticActiveKey, id));
}

/* ---------- Esc puts away the card over the note ---------- */

// A card over the note (CommentsRail's `over`) is a layer, and Esc puts it
// away. With the caret in the note ProseMirror takes every Esc before the
// window hears of it (`useDismiss`), so the editor answers it: `close` puts
// the card away and says whether there was one.
export const criticEscapePlugin = (close: () => boolean) =>
  $prose(
    () =>
      new Plugin({
        props: {
          handleKeyDown(_view, event) {
            if (event.key !== "Escape" || event.isComposing || event.altKey || event.metaKey || event.ctrlKey || event.shiftKey) return false;
            return close();
          },
        },
      }),
  );
