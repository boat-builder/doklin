// Verification harness: mounts the REAL Editor with a markdown table, so
// typing in cells, selecting them and the clipboard (src/tableCells.ts,
// src/tableClipboard.ts, src/tableCellBreaks.ts) can be driven by a browser.
// The document is the URL's hash when it has one, so each check starts from
// the table it needs; ?ro=1 mounts it read-only; window.__md is the live
// serialized markdown and window.__notice the last thing the editor had to
// say. ?own=1 gives the editor a Paste of the platform's own (`Backend.paste`),
// as the Mac app has: window.__own is what that would paste, how often it
// was asked for, and whether it fails. Not part of the app.
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import Editor from "../src/Editor";
import "../src/App.css";
import "./harness.css";

declare global {
  interface Window {
    __md: string;
    __notice: string;
    __own: { text: string; asked: number; fail: boolean };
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
const query = new URLSearchParams(location.search);
const readOnly = query.get("ro") === "1";
window.__md = doc;

// The platform's paste lands where the page's selection is, whoever asked.
window.__own = { text: "", asked: 0, fail: false };
const ownPaste = async () => {
  window.__own.asked++;
  if (window.__own.fail) throw new Error("The window couldn't be asked to paste.");
  const data = new DataTransfer();
  data.setData("text/plain", window.__own.text);
  document.activeElement?.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
};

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
        paste={query.get("own") === "1" ? ownPaste : undefined}
      />
    </div>
  </StrictMode>,
);
