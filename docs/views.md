# Custom views

Markdown is the default for people and agents. Create a View only when a
person asks for design, improved appearance, an HTML presentation or a View.
Ordinary notes and publishing need no markers or sidecar. The existing
switch shows the plain note at any time.

A `<stem>.view` holds scoped CSS and optional templates. The Markdown owns
all text, links, tables and comments. Existing HTML renditions remain
available separately, including their comments and public pages. There is
no automatic migration. Old versioned Views fall back to Markdown.

## Starting a requested design

```sh
doklin read "Library/Directory"
doklin view inspect "Library/Directory"
doklin view scaffold "Library/Directory" > directory.view
doklin view validate "Library/Directory" --from directory.view
doklin write "Library/Directory" --view --from directory.view
```

Inspect reports structure, bindings and counts. Scaffold writes to stdout.
Validate checks the installed design or accepts a proposal via `--from` or
`--stdin`. These three helpers require only read access and never write.
Use `read --view` and `write --view --if-rev <n>` for replacements,
`edit --view` for small changes, and `rm --view` to remove a design.

CSS-only Views need no part markers.

```html
<view><style>.note h2 { color: var(--link); }</style></view>
```

## Shared implementation

| Module | What it holds |
|---|---|
| `src/viewFile.ts` | `readView`: the strict reader. `viewCss`: the stylesheet as a page puts it on |
| `src/viewSelector.ts` | The selector grammar of rules and stylesheet, its checks, its scoped rewriting, matching against an outline |
| `src/viewFit.ts` | `noteOutline`: the structure a view sees, read from the Markdown. `viewFit`/`fitOf`: whether a view fits its note |
| `src/viewTemplate.ts` | Layout grammar, typed bindings, inspection and coverage checks |
| `src/viewValues.ts` | `viewValue`/`valueSpan`: what a `values` rule reads from a cell or an item |
| `src/viewTokens.ts` | `VIEW_TOKENS`: the names a view colours and types itself with |

These modules are pure (no DOM), so the worker runs them as the apps do.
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

The title and the tags are in every note, viewed or plain: a plain note is
drawn with Doklin's own look, and a view restyles what is there. Which tags
a note shows is each app's (the workspace's tags, the device's settings),
so `noteOutline` leaves `div.tags` empty, as public pages draw it.
Structure classes are `note`, `title`, `tags`, `tag`, `body`, `table`,
`task`, `callout`, `callout-<kind>`, `callout-body` and `level-1`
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
<view>
<style> … </style>
<tabs for="section.plan"/>
<toggle for="section.faq section" start="closed"/>
<values for=".weekly"/>
<expect for=".stats li" max-words="5" max-items="4"/>
<template for="products"><article>{{content}}</article></template>
</view>
```

- At most 256 KB (`VIEW_MAX_BYTES`). Comments (`<!-- -->`) anywhere between
  elements, and around `<view>`; nothing else outside it.
- Attributes are `name="value"` in double quotes; `&quot; &amp; &lt; &gt;
  &apos; &#39;` are read in a value, so a selector can hold a quote.
- The root is `<view>` with no attributes. One optional `<style>` holds CSS.
  Templates target named parts. Rules like `<tabs …/>` stand alone.
- Scripts and executable islands are refused.

| Element | Takes | Picks |
|---|---|---|
| `tabs` | `for` | sections whose body holds sections: those become tabs |
| `toggle` | `for`, `start` (`open`, `closed`; default `open`) | sections that open and close |
| `values` | `for` | tables or lists whose numbers become `--n`, with the column's `--max`, `--min`, `--sum`, and short text `data-value` |
| `expect` | `for`, `max-words`, `max-items` (one or both, whole numbers from 1) | what the layout holds |
| `template` | `for` | one or more part names separated by spaces |

## Binding templates

Put a marker immediately above the heading or block it names.

```md
<!-- part: products -->
## Products

### North

A kit for **beginners**.

### South

A kit for experienced users.
```

```html
<view>
<style>
.grid { display: grid; grid-template-columns: 1fr 1fr; gap: 1rem; }
.card { padding: 1rem; background: var(--raised); border-radius: var(--r-md); }
@media (max-width: 680px) { .grid { grid-template-columns: 1fr; } }
</style>
<template for="products">
  <div class="grid">
    {{#each sections}}
      <article class="card"><h3>{{heading}}</h3>{{content}}</article>
    {{/each}}
  </div>
</template>
</view>
```

The parent heading and introduction stay above the cards unless explicitly
bound. Untargeted blocks render normally. Use `for="products services"` to
reuse a template on separate parts. Part names are stable destinations.
Put `[Products](#products)` in a Markdown paragraph and use
`<nav>{{content}}</nav>` on that paragraph for navigation.

| Context | Available bindings |
|---|---|
| Section | `{{heading}}` gives the heading text. `{{content}}` renders the body. Iterate `sections` for immediate subsections or `blocks` for other direct blocks. |
| Paragraph or cell | `{{content}}` gives the inline Markdown with formatting and links. |
| List | Iterate `items`. Each item's `{{content}}` includes nested lists. Use `blocks` to access its blocks individually. |
| Table | Iterate `headers` for heading cells and `rows` for body rows. Inside a row use `cells` or a one-based column like `{{cell 1}}`. |

```html
<template for="benefits">
  {{#each items}}<aside class="badge">{{content}}</aside>{{/each}}
</template>
<template for="schedule">
  <table>
    <thead><tr>{{#each headers}}<th>{{content}}</th>{{/each}}</tr></thead>
    <tbody>{{#each rows}}<tr>{{#each cells}}<td>{{content}}</td>{{/each}}</tr>{{/each}}</tbody>
  </table>
</template>
```

Repeat a binding to show one editable source in several places. Include
every field. Keep templates disjoint and part names unique. Use paired
`div section article header footer nav aside main span small strong em h1
h2 h3 h4 h5 h6 p blockquote ul ol li table thead tbody tr th td` tags with
optional double-quoted `class` names. Use lower-case letters, digits and
hyphens starting with a letter. Use valid HTML nesting. Keep prose and
links in Markdown. Do not add scripts, event handlers or comment markup.

Nesting is limited to 24 levels. The renderer also limits layout expansion
and projected fields (1,500). Keep large tables, tasks, callouts, drawings
and code in standard rendering. Use tabs, toggles and values on ordinary
blocks outside templates.

## Selectors

One grammar for a rule's `for` and the stylesheet: tags of the structure,
classes, the attributes above, `:not() :is() :where()`, the structural and
`nth-` pseudo-classes, and combinators. Refused, each with its sentence:

- Ids, `:has()` (slows typing in a long note), `:root`, `:host`, `:scope`,
  `html`, `body`, any tag the structure does not have, escapes, non-ASCII.
- Inside lists, tables and the tags the apps draw wrappers of their own: a
  step that touches `li`, `tr`, `th`, `td`, `table` or `.tag` is a space,
  never `>`, `+`, `~`. `li`, `table` and `.tag` never ask where they
  stand (`:first-child`, `:nth-child()`…). `td` and `th` may: their
  position is the column. CSS also supports `tr:nth-child(2)`.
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
- A public page draws a note in its view on the worker, with
  no tags and no switch to the plain note
  ([cloud-publishing.md](cloud-publishing.md) *Rendering*).

## Editing a template

`src/viewFields.ts` maps inline ProseMirror steps and selections to source
positions in the main editor. The document owns history and saving. The
existing selection toolbar, comment marks, metadata and rail use the same
positions. The app supplies all comment UI outside the View. Published
pages use the normal inline renderer and contain no private threads.

Edit and select within one field at a time. Paste a single line of plain
text. Use plain mode for new blocks, multi-block selections and comments,
list structure, rows and moving sections. Failed projections leave the
Markdown available. Inspect and validate again after structural changes.

The example [rich.md](../verify-harness/rich.md) and
[rich.view](../verify-harness/rich.view) runs in the app and shared
iPhone editor. Open `/verify-harness/tags.html?rich` on the Vite server
to try it against a synthetic disk. Reload reopens that tab’s saved
Markdown and metadata. A new isolated browser context starts fresh.
Run `node verify-harness/drive-rich.mjs` for the automated workflow.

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
  take sections and values takes a table or list).
- A template with unavailable collections, missing fields or ambiguous parts.
- An `expect` passed: more items than `max-items`, or the first block over
  `max-words` with its words (and how many more are over).

Nothing is refused for fit: the note is saved as sent.
