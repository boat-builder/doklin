# Custom views

A custom view says how a note's own structure looks and behaves: a
stylesheet, a few rules, and islands. It is a file beside the note,
`<stem>.view`; the note stays plain Markdown and is the only text. The format
is read in one place, shared by every app and the worker:

| Module | What it holds |
|---|---|
| `src/viewFile.ts` | `readView`: the strict reader. `viewCss`: the stylesheet as a page puts it on |
| `src/viewSelector.ts` | The selector grammar of rules and stylesheet, its checks, its scoped rewriting, matching against an outline |
| `src/viewFit.ts` | `noteOutline`: the structure a view sees, read from the Markdown. `viewFit`/`fitOf`: whether a view fits its note |
| `src/viewValues.ts` | `viewValue`/`valueSpan`: what a `values` rule reads from a cell or an item |
| `src/viewTokens.ts` | `VIEW_TOKENS`: the names a view colours and types itself with |

All five are pure (no DOM), so the worker runs them as the apps do.
`verify-harness/views-fixture.json` holds the shared cases
(`verify-harness/views.test.mjs` runs them in CI): every sentence the reader
and the fit check say, the scoped stylesheet, and the outline of whole
notes. Whatever draws a note in a view (the editor, the worker's page) draws
the outline those cases pin; change both.

## The file beside its note

`<stem>.view` is named as the sidecar is (`viewFileOf`, `src/metaFile.ts` ⇄
`view_of`, `engine/src/view.rs` ⇄ `DocLinks.viewFile`, **change all
three**) and is one of its document's files everywhere a document is:

- It syncs (`syncs`), and goes wherever its note goes: a rename, a move, a
  copy, a share, a delete, Recently Deleted. It is never a row, a search
  hit, a link or a document of the agents' API; nothing comments on it.
- It merges as text. Two sides that cannot merge keep this side's view and
  land the other's as a conflict copy beside a copy of the note and its
  sidecar: a note that opens in that view.
- A note restored from history brings its view as it was then, where it
  had one.
- The apps read it through `Documents` (`src/backend.ts`): `open` answers
  it as `view` (its text, unread; null when there is none), `view` reads it
  alone, `onChange` says `view` when it is written, made or removed
  (`changeOf`), and `removeView` takes it away (a browser:
  `DELETE /api/web/view`). No app writes a view: an agent does, with
  `--view` (`doklin help views`, which says this file's format in an agent's
  words: **change both**).

## The structure a view sees

Every app draws a note in a view with one structure, so one stylesheet holds
everywhere. `noteOutline(file, title)` builds it from the Markdown
(frontmatter and comment markup left out) and the document's name; the
fixture writes it as `tag.class(children)`.

| In the note | In the structure |
|---|---|
| The note | `div.note` (a stylesheet writes `.note`) |
| Its title, the document's name | `div.title`, first in the note, in every note |
| Its tags | `div.tags`, after the title, holding a `div.tag` for each tag the app shows (its name, a space, its value) |
| Blocks before the first heading | `header`, holding them |
| A heading and what follows, up to a heading of its level or higher | `section.level-N` holding `hN` and `div.body`; deeper headings nest in the body |
| Paragraph | `p` |
| List | `ul` or `ol`, then `li`, each holding its blocks (a tight item is one `p`) |
| Task item | `li.task` with `data-checked="true"` or `"false"` |
| Quote | `blockquote` holding its blocks |
| Callout (`> [!TIP]`, a quote of the note's own: not one in a list or a quote) | `div.callout.callout-<kind>` holding `div.callout-body` |
| Code block | `pre` |
| Drawing (`svg`) or Mermaid flowchart | `figure` |
| Table | `div.table`, then `table`, `tr`, `th` (the first row), `td` |
| Rule | `hr` |
| Inside a block | `strong`, `em`, `del`, `code`, `a`, `img`, `br` |
| An island (the view's, not the note's) | `div.island`, beside its block (see *Islands*) |

The title and the tags are in every note, viewed or plain: a plain note is
drawn with Doklin's own look, and a view restyles what is there. Which tags
a note shows is each app's (the workspace's tags, the device's settings),
so `noteOutline` leaves `div.tags` empty, as public pages draw it.
Structure classes are `note`, `title`, `tags`, `tag`, `body`, `table`,
`task`, `callout`, `callout-<kind>`, `callout-body`, `island` and `level-1`
to `level-6`; the attributes are `data-checked` (from the Markdown) and
`data-active`, `data-open`, `data-value` (set as a view is drawn, see
*Drawing a view*).

## Parts

`<!-- part: name -->` alone on the line above a block names it: the name
becomes a class on that block. Above a heading it names the section. A name
is `[a-z][a-z0-9-]{0,39}` and not a structure class. Two part comments in a
row, or one with no block under it, are fit problems; the note is never
refused.

## The file

```
<view v="1">
<style> … </style>
<tabs for="section.plan"/>
<toggle for="section.faq section" start="closed"/>
<values for=".weekly"/>
<expect for=".stats li" max-words="5" max-items="4"/>
<island for=".weekly" place="below"><style>…</style> markup <script>…</script></island>
</view>
```

- At most 256 KB (`VIEW_MAX_BYTES`). Comments (`<!-- -->`) anywhere between
  elements, and around `<view>`; nothing else outside it.
- `v="1"` is the only version. Another is refused with its own sentence.
- Attributes are `name="value"` in double quotes; `&quot; &amp; &lt; &gt;
  &apos; &#39;` are read in a value, so a selector can hold a quote.
- `<style>` and `<island>` are raw text up to their closing tag, as in a
  page: `</style>` inside a CSS string ends the stylesheet.
- One `<style>`. Rules stand alone (`<tabs …/>`). A script only in an
  island; an island holds one `<script>` and at most one `<style>`, neither
  with attributes.
- Every refusal is one sentence, the one the CLI and the apps show.

| Element | Takes | Picks |
|---|---|---|
| `tabs` | `for` | sections whose body holds sections: those become tabs |
| `toggle` | `for`, `start` (`open`, `closed`; default `open`) | sections that open and close |
| `values` | `for` | tables or lists whose numbers become `--n`, with the column's `--max`, `--min`, `--sum`, and short text `data-value` |
| `expect` | `for`, `max-words`, `max-items` (one or both, whole numbers from 1) | what the layout holds |
| `island` | `for`, `place` (`above`, `below`, `instead`; default `above`) | a block or section a sealed frame draws from |

## Selectors

One grammar for a rule's `for` and the stylesheet: tags of the structure,
classes, the attributes above, `:not() :is() :where()`, the structural and
`nth-` pseudo-classes, and combinators. Refused, each with its sentence:

- Ids, `:has()` (slows typing in a long note), `:root`, `:host`, `:scope`,
  `html`, `body`, any tag the structure does not have, escapes, non-ASCII.
- Inside lists, tables and the tags the apps draw wrappers of their own: a
  step that touches `li`, `tr`, `th`, `td`, `table` or `.tag` is a space,
  never `>`, `+`, `~`; `li`, `tr`, `table` and `.tag` never ask where they
  stand (`:first-child`, `:nth-child()`…). `td` and `th` may: their
  position is the column.
- `:first-of-type` and the other `-of-type` pseudo-classes need a tag
  before them (`p:first-of-type`): a block's kind is its tag.
- `.note` only starts a selector, takes nothing but pointer pseudo-classes
  and a pseudo-element, and steps only inward (` ` or `>`). Nothing else
  picks the note itself (`*` is everything inside it), as a page's scoped
  stylesheet does.
- In a rule's `for`: no pointer pseudo-classes, no pseudo-elements, no
  inline tags, no attribute but `data-checked`, not the tags. A rule picks
  blocks of the note as written (and the title, for `expect`).

## The stylesheet

Plain CSS, checked once when the view is read. Refused:

- `<` anywhere; escapes outside strings; nesting; `!important` (Doklin's
  hidden tabs and closed sections stay hidden over it).
- At-rules but `@media`, `@container`, `@supports` and `@keyframes`.
- `url()` holding anything but `data:` or `#fragment`; `image-set()`,
  `cross-fade()`, `element()`, `image()`, `src()`, `expression()`;
  `behavior`, `-moz-binding`. A view loads nothing.

Colour, type and corners come from the names `VIEW_TOKENS` lists, so a
view follows the reader's theme. `doklin help views` lists the same
(`VIEWS`, `cli/src/help.rs`, **change both**): its test checks the two
lists agree and each name is defined for every theme in
`src/styles/tokens.css`. They are never renamed or removed. A literal
colour is not refused; the help tells agents not to write one.

`viewCss(view, scope)` writes it as a page puts it on: `.note` becomes
`scope.selector`, every other selector is looked for inside it,
`position: fixed` becomes `absolute`, and each `@keyframes` the view
defines (and its uses) takes the `scope.animations` prefix. The page
around it still clips the note's box.

## Drawing a view

What every drawer (the editor, the worker's pages) sets on the structure,
so that a view's stylesheet finds the same everywhere. A view tests only
`data-active`, `data-open` and `data-value`; `data-tabs` and `data-toggle`
are Doklin's own, for the look it gives tabs and toggles.

- `tabs`: the section gets `data-tabs`. The sections in its body are the
  tabs, their headings the labels in a row; the one shown gets
  `data-active` (the first, until another is picked). The others' bodies
  are hidden.
- `toggle`: the section gets `data-toggle`, and `data-open` while it is
  open; it starts as `start` says. A closed section's body is hidden.
- `values` (`src/viewValues.ts`): every `td` of a table, or every `li`
  directly in a list, is read by `viewValue` from its words as shown (an
  item's from its first block's). A number sets `--n`, and with it its
  column's (or list's) `--max`, `--min` and `--sum` (`valueSpan`, over the
  numbers only). Words of up to 32 characters (`VALUE_MAX_CHARS`) set
  `data-value`. A number is written as people write one: a sign, a
  currency sign (`$ € £ ¥ ₹`), digits grouped by commas in threes or not,
  a decimal part, `%`.
- What hides a tab or a closed section stays hidden over the view's
  stylesheet; a caret, a find hit or a comment that lands in one opens it.
- A public page draws a note in its view on the worker, with no islands,
  no tags and no switch to the plain note
  ([cloud-publishing.md](cloud-publishing.md) *Rendering*).

## Islands

An `<island>` is the one place a view's script runs: a frame beside the
block or section its `for` picks (`islandStands`, `src/viewFit.ts`: never
the title, the header, a body, an item, a row or a cell), above it, below
it, or instead of it. Islands are drawn in the editor
(`src/viewIslands.ts`), not on public pages.

- **The page.** `public/island.html`, the same on every app: the Mac's
  window has it at `/island.html`, the browser at `/app/island`
  (`Backend.islandPage`, `scripts/bundle-worker.mjs`), the iPhone's editor
  page at `/island.html` of its own scheme (`vite.ios-editor.config.ts`,
  answered by `EditorFiles` with the browser's headers). Never `srcdoc`: a
  `srcdoc` frame is held to the page's own policy, which lets no script
  written into it run in the browser. Framed with `sandbox="allow-scripts"`
  alone, so it runs under an origin that is nobody's, with no storage and
  no sign-in. Its own meta policy loads and sends nothing, and requires Trusted Types with one policy, `doklin-island`, that its loader
  keeps to itself: no WebRTC (no policy covers it, so the loader takes its
  constructors away first), and no code or HTML made from text, so an
  island cannot write a frame of its own where WebRTC would be whole
  again. Trusted Types need Safari 26, iOS 26, Chrome 83, Firefox 148;
  where they are missing the island says so and does not start. The
  browser's `/app/island` adds `sandbox allow-scripts; frame-ancestors
  'self'` in its headers (`cloud-worker/web/_headers`).
- **Navigation.** Where a frame may go is the policy of the page around
  it, `frame-src`: `'self'` on `/app` and in the iPhone's editor page,
  `'self' drive-page:` in the Mac's `index.html` (the window's only
  policy). So an island cannot navigate
  itself to another site with its data.
- **What it is told** (`postMessage`, `{ doklin: "island", type }`):
  `start` once, with the island's `style`, `markup` and `script` (markup
  through an inert template, frames, objects, scripts, links, metas and
  bases taken out; the reader refuses them already); then `data` with the
  block's data, the values of `VIEW_TOKENS` and the editor's
  `color-scheme`, whenever the block or the theme changes. A block is read
  again only when its node changed (ProseMirror keeps an untouched node),
  at most every 100 ms.
- **The data** (`islandData`): a table `{ kind: "table", columns, rows }`,
  a list `{ kind: "list", ordered, items, checked }`, a section `{ kind:
  "section", heading, text }`, a code block `{ kind: "code", language,
  text }`, anything else `{ kind: "text", text }`. A cell or an item is a
  number where `viewValue` reads one, else its words.
- **The script's API**, `window.doklin` (frozen): `ready(fn)` calls `fn({
  data, width })` with the data now and on every change of it or of the
  frame's width; `select({ row, column } | { item } | nothing)` asks for
  the caret in the block.
- **What it says back:** `ready`, `unsupported`, `height` (the frame is
  that tall, at most 2,000 px) and `select`, taken only while the frame
  has the focus and the page's user activation is fresh: a click or key in
  the frame activates the page around it, and no script can. (A driver's
  `evaluate` counts as a gesture in Chromium for 5 seconds.)
- **In the editor:** the island's box is a widget (`div.dk-island`,
  `.island` to a view's stylesheet, counted among no blocks), outside its
  block's part box, made again only when the island's own text changes or
  ProseMirror moves it to another parent; it starts at the height it last
  had. A block an island stands in for is hidden until the caret, a find
  hit or a comment made active lands in it, and hidden again when the caret
  leaves it. An island that is not ready in 4 seconds says it could not
  start.

## The fit check

`fitOf(viewText, note, title)` answers every Markdown write of a note with
a view and is the app's "no longer fits" dot, so they always agree. An
agent hears it from the write that caused it, a view's own write, and
`doklin info`; a listing says it as the search index last read the two
(`search_text.misfit`, [cloud-people-agents.md](cloud-people-agents.md)
*Document API*). It never draws: one pass over the outline. It reports,
one sentence each, never twice:

- The reader's refusal, when the view cannot be read.
- A part's comment that is wrong (see Parts).
- A part the view names that no block has.
- A rule that matches nothing, or the wrong kind of block (tabs and toggles
  take sections; values a table or list; an island a block or section,
  never the title, a body, header, item, row or cell).
- An `expect` passed: more items than `max-items`, or the first block over
  `max-words` with its words (and how many more are over).

Nothing is refused for fit: the note is saved as sent.
