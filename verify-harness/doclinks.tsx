// Verification harness: three REAL editors, each a note of one workspace
// with the link and person records of its sidecar, the workspace's documents
// and its people (src/linkMark.ts, src/personNode.ts, src/mentionMenu.ts).
// It records what each editor hands back (window.__said), its relinks, the
// links it follows, what a pick tells the author (window.__notices; whom it
// offers to share with, window.__shares), who was picked in a comment's box
// (window.__picked) and which documents (window.__linked: each with the
// record it filed). The driver changes the documents (a rename while
// the notes are open) through window.__setDocs, and the people (a person
// renamed) through window.__setPeople. Not part of the app.
import { StrictMode, useEffect, useMemo, useState } from "react";
import { createRoot } from "react-dom/client";
import Editor from "../src/Editor";
import type { RailLinks, RailPeople } from "../src/CommentsRail";
import { indexDocuments, pickNotice, sectionOf, splitLinkRecords, wordsRecord, type WorkspaceDocument } from "../src/docLinks";
import type { Person } from "../src/docPeople";
import type { LinkContext } from "../src/linkMark";
import { expandMarkdown, type LinkRecord, type PersonRecord } from "../src/metaFile";
import "../src/App.css";
import "./harness.css";

type Said = { md: string[]; relinked: string[]; opened: { href: string; closed: boolean }[] };

declare global {
  interface Window {
    __said: Record<string, Said>;
    __notices: string[];
    __shares: string[];
    __picked: string[];
    __linked: { path: string; record: LinkRecord | null }[];
    __asked: number;
    __setDocs: (docs: WorkspaceDocument[]) => void;
    __setPeople: (people: Person[]) => void;
    __notes: Record<string, { path: string; md: string; records: LinkRecord[]; people: PersonRecord[]; readers: string[] | null }>;
    __split: typeof splitLinkRecords;
  }
}

// A note in something shared with two people, with mentions and a comment:
// one by a record under a name its person no longer has, one of somebody
// removed, one typed by hand, a name two people share, and one in code.
const talk = expandMarkdown(
  `# Talk

Ask @Maya C and @Dana about it, or @bo li. Not @Sam Lee, nor \`@Bo Li\` in code.

{==Decide==}{>>#talk1<<} this week.

End line
`,
  [{ id: "talk1", comments: [{ author: "Ada", at: 1700000000000, body: "@Maya C can you? cc @Bo Li, not @Sam Lee" }] }],
).md;

const notes = {
  talk: {
    path: "Shared with me/Board/talk.md",
    md: talk,
    records: [],
    people: [
      { id: "maya c", member: "m-1" },
      { id: "dana", member: "m-5" },
    ],
    readers: ["m-1", "m-3"],
  },
  q1: {
    path: "Library/Roadmap/q1.md",
    md: `# Q1

See [launch-plan](../GTM/launch-plan.md) and [the budget](../Finance/budget.md).

Board: [board-plan](<../../Shared with me/Board/board-plan.md>).

Gone: [old-note](old-note.md).

Plain: [notes](notes.md) and [the web](https://example.com).

Last line
`,
    records: [
      { id: "../GTM/launch-plan.md", file: "f-launch" },
      { id: "../Finance/budget.md", file: "f-budget" },
      { id: "../../Shared with me/Board/board-plan.md", file: "f-board" },
      { id: "old-note.md", file: "f-gone" },
    ],
    people: [],
    readers: null,
  },
  other: {
    path: "Library/Deep/Down/other.md",
    md: `# Other

Paste here.
`,
    records: [],
    people: [],
    readers: null,
  },
};

const initialPeople: Person[] = [
  { id: "m-1", name: "Maya Chen", gone: false },
  { id: "m-2", name: "Bo Li", gone: false },
  { id: "m-3", name: "Sam Lee", gone: false },
  { id: "m-4", name: "Sam Lee", gone: false },
  { id: "m-5", name: "Dana Old", gone: true },
  { id: "m-6", name: "Zed Quill", gone: false },
];

const initialDocs: WorkspaceDocument[] = [
  { path: "Library/GTM/launch-plan-v2.md", fileId: "f-launch", section: null },
  { path: "Library/Money/budget.md", fileId: "f-budget", section: null },
  { path: "Shared with me/Board/board-plan-final.md", fileId: "f-board", section: "s-board" },
  { path: "Library/Roadmap/notes.md", fileId: "f-notes", section: null },
  { path: "Library/Roadmap/q1.md", fileId: "f-q1", section: null },
  { path: "Library/Deep/Down/other.md", fileId: "f-other", section: null },
  { path: "My files/todo.md", fileId: "f-todo", section: "p-me" },
  { path: "Shared with me/Board/talk.md", fileId: "f-talk", section: "s-board" },
];

// What is shared, as the app names it for the `@` list.
const SHARES = new Map([["s-board", { name: "Board", alone: false }]]);

window.__notes = notes;
window.__split = splitLinkRecords;
window.__said = {};
window.__notices = [];
window.__shares = [];
window.__picked = [];
window.__linked = [];
window.__asked = 0;

function Note({ id, docs, people }: { id: keyof typeof notes; docs: WorkspaceDocument[]; people: Person[] }) {
  const note = notes[id];
  const said = (window.__said[id] ??= { md: [], relinked: [], opened: [] });
  const index = useMemo(() => indexDocuments(docs), [docs]);
  const readers = useMemo(() => note.readers && new Set(note.readers), [note.readers]);
  const links = useMemo(
    (): LinkContext => ({
      note: { path: note.path, section: sectionOf(note.path, index) },
      docs: index,
      recent: [],
      workspace: "Acme",
      shares: SHARES,
      placement: "caret",
      people,
      readers,
      asked: () => {
        window.__asked += 1;
      },
      notify: (m, share) => {
        window.__notices.push(m);
        if (share) window.__shares.push(share.id);
      },
    }),
    [index, note.path, people, readers],
  );
  const railPeople = useMemo(
    (): RailPeople => ({ list: people, readers, records: note.people, onPick: (person) => window.__picked.push(person.id) }),
    [people, readers, note.people],
  );
  // A comment's links go by the note's records, and a pick in a comment's
  // box files one at once, as the app does (`pickedDocInComment`, App.tsx).
  const [records, setRecords] = useState<LinkRecord[]>(note.records);
  const railLinks = useMemo(
    (): RailLinks => ({
      from: note.path,
      section: sectionOf(note.path, index),
      records,
      docs: index,
      recent: [],
      workspace: "Acme",
      shares: SHARES,
      onPick: (doc) => {
        const record = wordsRecord(note.path, doc);
        window.__linked.push({ path: doc.path, record });
        if (record) setRecords((now) => [record, ...now.filter((r) => r.id !== record.id)]);
        const notice = pickNotice(doc, sectionOf(note.path, index));
        if (notice) window.__notices.push(notice);
      },
    }),
    [index, note.path, records],
  );
  return (
    <div className={`editor-wrap harness-editor-wrap${id === "talk" ? " has-comments" : ""}`} data-note={id} style={{ height: "30vh" }}>
      <Editor
        initialMarkdown={note.md}
        linkRecords={note.records}
        personRecords={note.people}
        railPeople={railPeople}
        railLinks={railLinks}
        commentAuthor="Ada"
        links={links}
        onChange={(md) => said.md.push(md)}
        onRelinked={(md) => said.relinked.push(md)}
        onOpenLink={(href, link) => said.opened.push({ href, closed: !!link?.closed })}
      />
    </div>
  );
}

function Harness() {
  const [docs, setDocs] = useState(initialDocs);
  const [people, setPeople] = useState(initialPeople);
  useEffect(() => {
    window.__setDocs = setDocs;
    window.__setPeople = setPeople;
  }, []);
  return (
    <>
      <Note id="q1" docs={docs} people={people} />
      <Note id="other" docs={docs} people={people} />
      <Note id="talk" docs={docs} people={people} />
    </>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <Harness />
  </StrictMode>,
);
