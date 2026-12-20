// Verification harness: the REAL Editor with code blocks, short and long, for
// drive-code-scroll.mjs: a code block is as tall as its code, plus a
// scrollbar only while a line is wider than the block (src/codeScroll.ts).
// Not part of the app.
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import Editor from "../src/Editor";
import "../src/App.css";
import "./harness.css";

const DOC = `# Code blocks

A paragraph before.

\`\`\`js
let a = 1;
\`\`\`

A paragraph between.

\`\`\`
plain text, no language
\`\`\`

- a list item

  \`\`\`ts
  const inList = true;
  \`\`\`

\`\`\`js
const long = "${"x".repeat(240)}";
\`\`\`

The end.
`;

/** One code block's boxes, from its code out. */
type CodeBox = {
  /** The code's own height: CodeMirror's content. */
  code: number;
  /** The scroller, the editor around it, and the block's host around that. */
  scroller: number;
  editor: number;
  host: number;
  /** The room the scroller gives a horizontal scrollbar, and what is left. */
  bar: number;
  inside: number;
  /** A line is wider than the block. */
  wide: boolean;
};

declare global {
  interface Window {
    __ready: boolean;
    __boxes: () => CodeBox[];
    __barRoom: () => number;
  }
}

window.__boxes = () =>
  [...document.querySelectorAll<HTMLElement>(".milkdown-code-block .cm-scroller")].map((sc) => {
    const editor = sc.parentElement!;
    const height = (e: Element) => +e.getBoundingClientRect().height.toFixed(2);
    return {
      code: height(sc.querySelector(".cm-content")!),
      scroller: height(sc),
      editor: height(editor),
      host: height(editor.parentElement!),
      bar: sc.offsetHeight - sc.clientHeight,
      inside: sc.clientHeight,
      wide: sc.scrollWidth > sc.clientWidth,
    };
  });

// The room an `overflow: scroll` box gives its horizontal bar here. None where
// scrollbars lie over the content: then nothing the driver checks could fail.
window.__barRoom = () => {
  const probe = document.createElement("div");
  probe.style.cssText = "position:absolute;top:-500px;width:100px;height:100px;overflow:scroll";
  document.body.append(probe);
  const room = probe.offsetHeight - probe.clientHeight;
  probe.remove();
  return room;
};

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <div className="editor-wrap harness-editor-wrap" style={{ height: "100vh" }}>
      <Editor initialMarkdown={DOC} onChange={() => {}} />
    </div>
  </StrictMode>,
);
window.__ready = true;
