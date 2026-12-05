// Verification harness: mounts the REAL Editor over a note, beside the two
// kinds of place a copy is pasted into: one that takes text alone (a
// textarea) and one that shows formatting (an editable div), so what a copy
// holds (src/clipboard.ts) can be read as another app would read it. The
// note is the URL's hash when it has one; ?ro=1 mounts it read-only;
// window.__md is the live serialized markdown. *Copy as Markdown* is run as
// the app runs it: by ⇧⌘C wherever focus is (App.tsx's onKey), and by a
// button that stands for a menu; window.__notices is what it had to say.
// Not part of the app.
import { StrictMode, useEffect, useRef } from "react";
import { createRoot } from "react-dom/client";
import Editor, { type EditorHandle } from "../src/Editor";
import "../src/App.css";
import "./harness.css";

declare global {
  interface Window {
    __md: string;
    __notices: string[];
  }
}

const DOC = `# Launch plan

Ship the **new** editor by [Friday](https://example.com/fri), then rest.
`;

const doc = location.hash.length > 1 ? decodeURIComponent(location.hash.slice(1)) : DOC;
const readOnly = new URLSearchParams(location.search).get("ro") === "1";
window.__md = doc;

window.__notices = [];

function Harness() {
  const editor = useRef<EditorHandle>(null);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || !e.shiftKey || e.altKey || e.code !== "KeyC") return;
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA")) return;
      e.preventDefault();
      editor.current?.copyAsMarkdown();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  return (
    <>
      <div className={`editor-wrap harness-editor-wrap ${readOnly ? "is-readonly" : ""}`} style={{ height: "66vh" }}>
        <Editor
          ref={editor}
          initialMarkdown={doc}
          readOnly={readOnly}
          onChange={(md) => {
            window.__md = md;
          }}
          onNotice={(text) => window.__notices.push(text)}
        />
      </div>
      <button id="menu-copy-as-markdown" onClick={() => editor.current?.copyAsMarkdown()}>
        Copy as Markdown
      </button>
      <br />
      <textarea id="text-only" aria-label="Takes text alone" style={{ width: "45%", height: "18vh" }} />
      <div id="formatted" contentEditable aria-label="Shows formatting" style={{ width: "45%", height: "18vh", float: "right", border: "1px solid #999", overflow: "auto" }} />
    </>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <Harness />
  </StrictMode>,
);
