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

All three are pure (no DOM), so the worker runs them as the apps do.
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
everywhere. `noteOutline` builds it from the Markdown (frontmatter and
comment markup left out); the fixture writes it as `tag.class(children)`.

| In the Markdown | In the structure |
|---|---|
| The note | `div.note` (a stylesheet writes `.note`) |
| Blocks before the first heading | `header`, holding them |
| A heading and what follows, up to a heading of its level or higher | `section.level-N` holding `hN` and `div.body`; deeper headings nest in the body |
| Paragraph | `p` |
| List | `ul` or `ol`, then `li`, each holding its blocks (a tight item is one `p`) |
| Task item | `li.task` with `data-checked="true"` or `"false"` |
| Quote | `blockquote` holding its blocks |
| Callout (`> [!TIP]`) | `div.callout.callout-<kind>` holding `div.callout-body` |
| Code block | `pre` |
| Drawing (`svg`) or Mermaid flowchart | `figure` |
| Table | `div.table`, then `table`, `tr`, `th` (the first row), `td` |
| Rule | `hr` |
| Inside a block | `strong`, `em`, `del`, `code`, `a`, `img`, `br` |

The title and tags are not in the structure: they stand outside the note's
text. Structure classes are `note`, `body`, `table`, `task`, `callout`,
`callout-<kind>`, `callout-body` and `level-1` to `level-6`; the attributes
are `data-checked` (from the Markdown) and `data-active`, `data-open`,
`data-value` (set as a view is drawn).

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
- Inside lists and tables the apps draw wrappers of their own: a step that
  touches `li`, `tr`, `th`, `td` or `table` is a space, never `>`, `+`, `~`;
  `li`, `tr` and `table` never ask where they stand (`:first-child`,
  `:nth-child()`…). `td` and `th` may: their position is the column.
- `.note` only starts a selector, takes nothing but pointer pseudo-classes
  and a pseudo-element, and steps only inward (` ` or `>`).
- In a rule's `for`: no pointer pseudo-classes, no pseudo-elements, no
  inline tags, no attribute but `data-checked`. A rule picks blocks of the
  note as written.

## The stylesheet

Plain CSS, checked once when the view is read. Refused:

- `<` anywhere; escapes outside strings; nesting; `!important` (Doklin's
  hidden tabs and closed sections stay hidden over it).
- At-rules but `@media`, `@container`, `@supports` and `@keyframes`.
- `url()` holding anything but `data:` or `#fragment`; `image-set()`,
  `cross-fade()`, `element()`, `image()`, `src()`, `expression()`;
  `behavior`, `-moz-binding`. A view loads nothing.

`viewCss(view, scope)` writes it as a page puts it on: `.note` becomes
`scope.selector`, every other selector is looked for inside it,
`position: fixed` becomes `absolute`, and each `@keyframes` the view
defines (and its uses) takes the `scope.animations` prefix. The page
around it still clips the note's box.

## The fit check

`fitOf(viewText, note)` answers every Markdown write of a note with a view
and is the app's "no longer fits" dot, so they always agree. An agent hears
it from the write that caused it, a view's own write, and `doklin info`; a
listing says it as the search index last read the two (`search_text.misfit`,
[cloud-people-agents.md](cloud-people-agents.md) *Document API*). It never
draws: one pass over the outline. It reports, one sentence each, never
twice:

- The reader's refusal, when the view cannot be read.
- A part's comment that is wrong (see Parts).
- A part the view names that no block has.
- A rule that matches nothing, or the wrong kind of block (tabs and toggles
  take sections; values a table or list; an island a block or section,
  never a body, header, item, row or cell).
- An `expect` passed: more items than `max-items`, or the first block over
  `max-words` with its words (and how many more are over).

Nothing is refused for fit: the note is saved as sent.
