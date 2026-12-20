// The real Editor holding a note with a custom view, for drive-views.mjs.
// ?doc=launch (views-note.md, the design's Launch plan) or ?doc=big (the
// same with a table of ?rows= rows under it), or the note in the hash;
// ?view=0 mounts it with its view not shown; ?theme=. window.__md is the
// live Markdown, window.__setView(shown) shows the view or the plain note,
// window.__doc() is the editor's document as JSON, window.__handle the
// editor's handle.
import { StrictMode, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import Editor, { type EditorHandle } from "../src/Editor";
import NOTE from "./views-note.md?raw";
import "../src/App.css";
import "./harness.css";

declare global {
  interface Window {
    __md: string;
    __in: string;
    __setView: (shown: boolean) => void;
    __doc: () => unknown;
    __handle: { current: EditorHandle | null };
    __ready: boolean;
  }
}

// Nothing in it is drawn yet: the note is folded while it is shown.
const VIEW = '<view v="1">\n</view>\n';

const params = new URLSearchParams(location.search);
document.documentElement.dataset.theme = params.get("theme") ?? "light";

function bigTable(rows: number): string {
  const head = "| # | Name | Owner | Status | Points | Note | A | B | C | D | E | F |\n| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |\n";
  let body = "";
  for (let i = 1; i <= rows; i++) body += `| ${i} | Item ${i} | Person ${i % 7} | ${i % 3 ? "Open" : "Done"} | ${(i * 37) % 100} | Some words here | a | b | c | d | e | f |\n`;
  return head + body;
}

const doc =
  params.get("doc") === "big"
    ? `${NOTE}\n## Backlog\n\n<!-- part: backlog -->\n${bigTable(Number(params.get("rows") ?? 1000))}`
    : location.hash.length > 1
      ? decodeURIComponent(location.hash.slice(1))
      : NOTE;
window.__in = doc;
window.__md = doc;
window.__ready = false;

function Page() {
  const [shown, setShown] = useState(params.get("view") !== "0");
  const ref = useRef<EditorHandle>(null);
  window.__setView = setShown;
  window.__doc = () => ref.current?.document();
  window.__handle = ref;
  return (
    <div style={{ display: "flex", height: "100vh" }}>
      <section className="editor-pane" style={{ flex: 1 }}>
        <div className="editor-wrap">
          <Editor
            ref={ref}
            initialMarkdown={doc}
            onChange={(md) => {
              window.__md = md;
            }}
            onReady={() => {
              window.__ready = true;
            }}
            view={{ text: VIEW, shown }}
          />
        </div>
      </section>
    </div>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <Page />
  </StrictMode>,
);
