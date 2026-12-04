// Verification harness: mounts the REAL Editor with a markdown table, so
// typing in cells, selecting them and the clipboard (src/tableCells.ts,
// src/tableClipboard.ts, src/tableCellBreaks.ts) can be driven by a browser.
// The document is the URL's hash when it has one, so each check starts from
// the table it needs; ?ro=1 mounts it read-only; window.__md is the live
// serialized markdown and window.__notice the last thing the editor had to
// say. Not part of the app.
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import Editor from "../src/Editor";
import "../src/App.css";
import "./harness.css";

declare global {
  interface Window {
    __md: string;
    __notice: string;
  }
}

const DOC = `# Table cells harness

Above the table.

| Name | Role | Location |
| --- | --- | --- |
| Ada | Engineer | London |
| Grace | Admiral | Washington |

Below the table.
`;

const doc = location.hash.length > 1 ? decodeURIComponent(location.hash.slice(1)) : DOC;
const readOnly = new URLSearchParams(location.search).get("ro") === "1";
window.__md = doc;

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <div className={`editor-wrap harness-editor-wrap ${readOnly ? "is-readonly" : ""}`} style={{ height: "90vh" }}>
      <Editor
        initialMarkdown={doc}
        readOnly={readOnly}
        onChange={(md) => {
          window.__md = md;
        }}
        onNotice={(text) => {
          window.__notice = text;
        }}
      />
    </div>
  </StrictMode>,
);
