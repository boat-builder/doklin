// SPIKE (custom views, never merged): the REAL Editor holding a note with a
// custom view, for spike-views.mjs. ?doc=launch (the design's Launch plan)
// or ?doc=big (the same with a table of ?rows= rows under it); ?view=0
// mounts it plain; ?theme=. window.__md is the live markdown,
// window.__setView(text, on) changes the view, window.__doc() the
// editor's document as JSON.
import { StrictMode, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import Editor, { type EditorHandle } from "../src/Editor";
import NOTE from "./views-note.md?raw";
import VIEW from "./views-note.view?raw";
import "../src/App.css";
import "./harness.css";

declare global {
  interface Window {
    __md: string;
    __in: string;
    __view: string;
    __setView: (text: string | null, on: boolean) => void;
    __doc: () => unknown;
    __ready: boolean;
  }
}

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
window.__view = VIEW;
window.__ready = false;

function Page() {
  const [cv, setCv] = useState({ text: VIEW as string | null, on: params.get("view") !== "0", islandPage: "/verify-harness/island.html" });
  const ref = useRef<EditorHandle>(null);
  window.__setView = (text, on) => setCv((was) => ({ ...was, text, on }));
  window.__doc = () => ref.current?.document();
  (window as unknown as { __handle: unknown }).__handle = ref;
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
            customView={cv}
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
