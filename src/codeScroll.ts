// A code block is as tall as its code, and scrolls sideways when a line is
// wider than the block: with a scrollbar under the code then, and only then.
//
// Which of the two a block is, CodeMirror's own measuring decides here, and
// the block's scroller says it outright: `overflow-x: scroll` while a line is
// wider than the block, `hidden` while none is. Never CodeMirror's default
// `auto`: WebKit (the Mac app, Safari) settles an auto scrollbar only after
// laying the block out, and inside a flex or grid box — CodeMirror's editor
// is a flex column, and the note's pane is another — it then lays out the
// scroller alone, so every box around it keeps the size it had with the bar,
// or without it. Where a scrollbar takes room (the app's own 10 px bars), a
// block that ever had a bar, or was laid out as if it had, kept an empty
// strip under its code; and a block that gained one, a line typed past its
// edge, had that line cut off under the bar, with a second bar to scroll it.
// A scrollbar its style asks for is laid out with the block, as any size is,
// in every engine. Nothing scrolls a code block up and down, so that axis is
// `hidden` too, never `auto`.
//
// Every editor's code blocks take this (Editor.tsx, ios-editor/main.ts).
import { ViewPlugin, type EditorView, type ViewUpdate } from "@codemirror/view";

/** Whether a line is wider than the block, as the browser lays it out. */
const wider = (view: EditorView) => view.scrollDOM.scrollWidth > view.scrollDOM.clientWidth;

const show = (view: EditorView, wide: boolean) => {
  const overflow = wide ? "scroll" : "hidden";
  if (view.scrollDOM.style.overflowX !== overflow) view.scrollDOM.style.overflowX = overflow;
};

export const codeScroll = ViewPlugin.fromClass(
  class {
    /** Read once CodeMirror lays the block out, written in its write phase. */
    private readonly check: { key: object; read: (view: EditorView) => boolean; write: (wide: boolean, view: EditorView) => void };

    constructor(view: EditorView) {
      view.scrollDOM.style.overflowY = "hidden";
      show(view, false);
      this.check = { key: this, read: wider, write: (wide, v) => show(v, wide) };
      view.requestMeasure(this.check);
    }

    // A line is wider than the block, or no longer is, only when the text
    // changes or CodeMirror measures a new width (the pane resized, a font
    // arrived, the block was laid out at last).
    update(update: ViewUpdate) {
      if (update.docChanged || update.geometryChanged) update.view.requestMeasure(this.check);
    }
  },
);
