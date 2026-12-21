// Verification harness: the REAL Editor holding notes written the ways
// agents and other apps write Markdown, to show that the editor writes a
// note back as it was written (src/asWritten.ts). drive-as-written.mjs
// checks it.
//
//   ?note=<name>    which of NOTES below is open
import { StrictMode, useMemo } from "react";
import { createRoot } from "react-dom/client";
import Editor from "../src/Editor";
import { indexDocuments, type WorkspaceDocument } from "../src/docLinks";
import type { LinkContext } from "../src/linkMark";
import "../src/App.css";
import "./harness.css";

declare global {
  interface Window {
    __md: string;
    __in: string;
    __notes: Record<string, string>;
  }
}

// How an agent writes: `-` lists with no blank line between items, a
// compact table, `---`, `snake_case`, a maths star.
const AGENT = `# Plan

Intro paragraph about snake_case names, 2 * 3 maths and AT&T.

- first item
- second item with \`code\`
  - nested child
- third item

1. one
2. two
3. three

| Name | Value |
|---|---|
| a | 1 |
| longer name | 22 |

---

Some *emphasis* and __strong__ text.
A second line in the same paragraph.

* star list
* another

\`\`\`js
const x = 1;
\`\`\`

Final words.
`;

// How this app wrote before: \`*\` lists with a blank line between items, a
// padded table, \`***\`.
const APP = `# Old note

* one

* two

| Name        | Value |
| ----------- | ----- |
| a           | 1     |
| longer name | 22    |

***

The end.
`;

// Spellings remark would change, and the blank lines a file has.
const VARIED = `

Leading blank lines above, and two blank lines below.


Setext Heading
==============

+ plus list
+ more

1) paren list
2) next

> quote line
continued lazily

Term with trailing spaces
next line after hard break

    indented code

~~~
tilde fence
~~~

- [ ] task one
- [x] task two

Intro right above a list:
- tight under its paragraph
- second

1. one
1. one again
1. and again

<div align="center">html block</div>

<!-- a comment -->

Text with a_b, a [bracket] and ~tilde~.

A bare https://example.com/a_b address and www.example.com too.

![A picture](https://example.com/pic.png?size=2&crop=1)
`;

// A link written as the file had it, to a document that has moved since:
// its paragraph is written where the document is now, the rest as read.
const MOVED = `# Links

See [the plan](plan.md) for more.

- kept *as* read
- second

The end.
`;

// Two lists with a paragraph between them, and a reference link.
const PAIR = `- a
- b

Between the lists.

- c
- d

A [reference][r] link.

[r]: https://example.com
`;

// Text with characters remark escapes: an edited line keeps only the
// backslashes the Markdown needs.
const ESCAPES = String.raw`# Escapes

Plain: snake_case, 2 * 3, AT&T, [1], [TODO] and a [b] c.

[Starts] a line, [snake_case] too.

Money: costs $5, the shade $10, ($3), US$4 and 5 $ each.

Needed: \*not emphasis\*, [link]\(y), \[^n], \[ ] box, a\_, 2\*3 and x\$y\$z.

Maths: $x^2$ costs \$5.

- [TODO] in an item
- \[x] not a task
`;

// Marks over more than one piece of text: written once, around them all.
const MARKS = `# Marks

Bold: **the plan [in the doc](https://example.com/doc) for this week** here.

Italic: *very **important** stuff* here.

Struck: ~~gone [link](https://example.com/x) too~~ here.
`;

const PLAIN = `# Plain

No lists here.
`;

const NOTES: Record<string, string> = { agent: AGENT, app: APP, varied: VARIED, moved: MOVED, pair: PAIR, escapes: ESCAPES, marks: MARKS, plain: PLAIN };

const DOCS: WorkspaceDocument[] = [
  { path: "Library/Notes/links.md", fileId: "f-links", section: null },
  { path: "Library/Notes/Plans/plan v2.md", fileId: "f-plan", section: null },
];

const params = new URLSearchParams(location.search);
const name = params.get("note") ?? "agent";
const DOC = NOTES[name];
window.__notes = NOTES;
window.__in = DOC;
window.__md = "";

function Harness() {
  const links = useMemo((): LinkContext | undefined => {
    if (name !== "moved") return undefined;
    const docs = indexDocuments(DOCS);
    return {
      note: { path: "Library/Notes/links.md", section: null },
      docs,
      recent: [],
      workspace: "Acme",
      shares: new Map(),
      placement: "caret",
      people: [],
      readers: null,
      asked: () => {},
      notify: () => {},
    };
  }, []);
  return (
    <div style={{ display: "flex", height: "100vh" }}>
      <section className="editor-pane">
        <div className="editor-wrap">
          <Editor
            initialMarkdown={DOC}
            linkRecords={name === "moved" ? [{ id: "plan.md", file: "f-plan" }] : undefined}
            links={links}
            onChange={(md) => {
              window.__md = md;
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
