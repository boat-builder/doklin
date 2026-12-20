# Custom views — the build plan (not built)

Not built past the format. Read only to build what is left; each pull
request removes its part from this file, and the last one deletes it. The
format is in `views.md`. The approved design (with Sherin's decisions, the
safety table and the migration list) is the plan document Sherin reviews;
this file holds what building takes.

The build is one stack of pull requests, each on the one before, none
merged until all are ready. Then the HTML files are moved out (see *Before
the release*), the stack is merged from the bottom in one go, and one
mandatory release ships every app and the worker together.

## The spike to port from

Branch `claude/project-thread-h0wa6c` (never merged) proves the editor side
in Milkdown, on the Mac's WebKit and in Chromium: `src/viewSections.ts`
(the fold), `src/viewDraw.ts`, `src/viewIslands.ts`, `src/styles/views.css`,
the `customView` prop in `Editor.tsx`, `view` on load in
`src/ios-editor/main.ts`, and drivers `verify-harness/spike-views*.mjs`,
`spike-island.mjs`. Its parser is superseded by `src/viewFile.ts`. What it
found, and each later pull request must keep:

- **Edge keys.** Enter, Backspace and Delete at a section's edge run the
  command on the flat note, then apply one `ReplaceStep` over the
  difference (`findDiffStart`/`findDiffEnd`). Whole unfold and refold steps
  break undo grouping.
- **Milkdown writes an empty paragraph as `<br />`** unless it is the last
  child: override paragraph's `toMarkdown` with
  `ctx.update(paragraphSchema.key, …)` in `.config`.
  `paragraphSchema.extendSchema` re-registers paragraph after heading, and
  Enter then makes headings.
- **The trailing plugin** must ask the flat last block
  (`trailingConfig.shouldAppend`).
- **Specificity.** The app's CSS (0,3,1) beats a view's: scope a view by an
  id. Behaviours go under `.milkdown .ProseMirror.dk-viewed`, with
  `!important` only where a hidden tab or closed section must stay hidden.
- **Crepe's DOM is not the structure.** List items and tables carry
  wrappers; the drawn note must still match `noteOutline` (lists and tables
  reached with a space, as `views.md` says).
- **Code that assumes top-level blocks**: `DocOutline`, the table sheet's
  heading lookup, the iPhone page's block-index restore, callout depth
  checks. Each walks into sections, or runs on the flat note.
- **Drivers.** Big tables' rows are not in the DOM off screen: select by
  document position and `scrollIntoView`. Install a page listener in an
  awaited `evaluate` before `keyboard.type`. On a Mac, End does not move the
  caret (Meta+ArrowRight).

## Pull request 2: the view file in sync

`<stem>.view` joins the files a note carries, in the engine (`sidecar.rs`'s
naming, `DOCUMENT_SUFFIXES` neighbours, rename/move/delete), the worker and
`src/docFiles.ts` (`filesOfDocument`, `changeOf`: a `view` part). It moves
with its note on rename, move, share and delete, and is snapshotted in
version history as the sidecar is. It is never searched, linked or
commented on. iPhone: `DoklinKit` carries it the same way.

## Pull request 3: agents

- `--view` on `doklin read`, `write` (refused with the reader's sentence),
  `rm`; the document API the same. `read` says on stderr that a note has a
  view.
- Every Markdown write of a note with a view answers `fitOf` in the worker
  (about 3 ms on a 1,000-row note in node, most of it marked's block lexer:
  mind Workers Free's 10 ms with whatever else the write lexes). `ls` and
  `info` say "custom view" or "custom view, no longer fits".
- `doklin help views`: the format (`views.md`), the tokens, and the rules an
  agent follows (write the note first; style kinds, not instances;
  structure before parts; tokens, never literal colours; reading order is
  the note's; never hide words; scripts only in islands; say what the
  layout holds with `expect`; works at 390 px).
- A document's name is taken literally; no `--md`, no `--html` (PR 9 takes
  them out).

## Pull request 4: sections in the editor

The fold from the spike, on the Mac and in the browser, with no view drawn
yet. Part comments become classes on their block. Notes with no view never
fold. The speed check on the 1,000-row note, folded against plain (spike:
a letter in a cell 70 against 69 ms on the Mac's WebKit).

## Pull request 5: the Mac and the browser draw views

The scoped stylesheet (`viewCss` with the editor's id), tabs, toggles and
values; the box clips what is drawn. The token list (colour and type that
follow light, paper and dark) goes into `views.md` and `doklin help views`.
The toggle at the right of the tab bar (view and plain note, one tap), its
caret menu (copy a prompt to change the view, remove the view, which asks
first), the dot when the view no longer fits (`fitOf`), copy a prompt for a
note with none. The choice is per note on each device, not synced. A tab or
closed section opens when the caret, a find hit or a comment lands in it.

## Pull request 6: islands

A sealed same-origin page (`sandbox="allow-scripts"`, strict CSP, no
`allow-same-origin`), fed its block's data and the theme; it can say only a
height and "put the caret here". Trusted Types
(`require-trusted-types-for 'script'; trusted-types doklin-island`) plus
removing the RTC constructors close WebRTC, which CSP does not; a `srcdoc`
child frame otherwise gets them back. A host page with no CSP (the Mac's
Tauri window, the iPhone page) lets an island navigate itself out: refuse
subframe navigations natively (wry's navigation handler sees every frame;
on iPhone a `WKNavigationDelegate`).

## Pull request 7: iPhone and iPad

A note with a view is read in the editor's web page, not the native reader
(choosing the plain note goes back to it). More menu: the same entries and
dot. Editing in place, islands with the navigation guard. Simulator check
on GitHub's macOS runner.

## Pull request 8: public pages

The worker renders the outline from the Markdown, applies `viewCss` and the
page's existing script for tabs and toggles. Islands stay off on public
pages until each app's guard is proven there. Visitors get no switch.

## Pull request 9: HTML removal

The HTML version of a document goes from every layer: `.html` as a
document file in the engine and worker, the pair model and "html is
behind", the Mac and browser's HTML view, its comment bridge and the
MD/HTML switch, page comments in the sidecar, the document API's HTML
version, text from HTML for search, framed public pages and their raw
address, `--html` and `--md`, the iPhone's page view and Note/Page picker.
The docs are rewritten as if Markdown was always the only format. The
Drive's viewer for `.html` files stays (it is a Drive file, not a
document).

## Before the release

The HTML files in Sherin's workspace move to the Drive just before the
merge, with today's CLI, one at a time (size and SHA-256 checked before any
removal), per the plan document's list; the other people's files are moved
by their own agents. The release waits until no space holds an HTML
document.

## After the release

The views for the moved notes, from the instructions note. Then this file,
the plan document and the mock-up are deleted.
