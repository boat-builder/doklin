// Verification harness: the REAL Editor holding a note of lists, made again
// on demand, as the app makes it again when another note is opened.
// drive-reopen.mjs checks that an editor closed right after it opened, or
// right after an edit, leaves no error behind.
//
//   window.__reopen()      the editor closed at once and made again
//   window.__elsewhere()   the window shows another workspace: every editor
//                          is told, for the Drive links it shows
//   window.__opened        how many editors have drawn their note
//   window.__afterReady    called as each one has, in the same frame
import { StrictMode, useState } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { driveLinks } from "../src/driveLinks";
import Editor from "../src/Editor";
import "../src/App.css";
import "./harness.css";

declare global {
  interface Window {
    __md: string;
    __opened: number;
    __reopen: () => void;
    __elsewhere: () => void;
    __afterReady?: () => void;
  }
}

// Lists drawn item by item: nested, ordered and ticked. Nothing in it
// changes as it opens (a heading would be given its id), so a list item
// still has the document it put the selection back in.
const NOTE = `${Array.from({ length: 30 }, (_, i) => `- item ${i + 1}\n  - nested ${i + 1}`).join("\n")}

1. one
2. two

- [ ] to do
- [x] done
`;

window.__md = "";
window.__opened = 0;

let workspaces = 0;
window.__elsewhere = () => {
  const workspace = `w-${++workspaces}`;
  driveLinks.setHome({ root: `/${workspace}`, domain: "notes.example.com", workspace, me: null });
};

function Harness() {
  const [round, setRound] = useState(0);
  // Closed at once, in this frame, as a click elsewhere would close it.
  window.__reopen = () => flushSync(() => setRound((r) => r + 1));
  return (
    <div style={{ display: "flex", height: "100vh" }}>
      <section className="editor-pane">
        <div className="editor-wrap">
          <Editor
            key={round}
            initialMarkdown={NOTE}
            onChange={(md) => {
              window.__md = md;
            }}
            onReady={() => {
              window.__opened++;
              window.__afterReady?.();
            }}
          />
        </div>
      </section>
    </div>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <Harness />
  </StrictMode>,
);
