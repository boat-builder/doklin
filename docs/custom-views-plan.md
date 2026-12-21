# Custom views — the build plan (not built)

Not built past the format, the view in sync, agents' `--view`, the
editor's sections, drawing and islands on every app (the iPhone's in
`ios.md`), public pages, and the stage that keeps html readable while
people move off it (*The html that is left*). Read only to build what is
left; each pull request removes its part from this file, and the last one
deletes it. The format is in `views.md`, the editor's sections, drawing and
switch in `architecture.md` (*Custom views in the editor*). The approved
design (with Sherin's decisions, the safety table and the migration list)
is the plan document Sherin reviews; this file holds what building takes.

The build is one stack of pull requests, each on the one before, none
merged alone. The order:

1. Parts 1 to 8 and *The html that is left* merge from the bottom in one
   go, and one mandatory release ships every app and the worker together.
   No html is moved first: every html document stays where it is, readable
   in every app.
2. People move their html pages to views, each with a prompt for their
   agent (*Before pull request 9*).
3. Once no space holds an html document, pull request 9 merges and a
   second mandatory release ships it.

## What the spike found

Each later pull request must keep:

- **Specificity.** The app's CSS (0,3,1) beats a view's: scope a view by an
  id. Behaviours go under `.milkdown .ProseMirror.dk-viewed`, with
  `!important` only where a hidden tab or closed section must stay hidden.
- **Crepe's DOM is not the structure.** List items and tables carry
  wrappers; the drawn note must still match `noteOutline` (lists and tables
  reached with a space, as `views.md` says).
- **Drivers.** Big tables' rows are drawn only near the screen: scroll
  until the row is there (`drive-views.mjs`'s `caretAfterFound`), or select
  by document position. Install a page listener in an awaited `evaluate`
  before `keyboard.type`. On a Mac, End does not move the caret
  (Meta+ArrowRight).

## The html that is left

A stage, not a design: it exists so the release does not wait for the
move, and pull request 9 takes all of it away. Until then:

- **Html is read and removed, never written.** The worker refuses an html
  write on the document API (`html_closed`, and `html_only` for a write
  that names no version of an html-only document; `agentDocs.ts`), so a
  CLI of any age is refused; `doklin write` and `edit` refuse `--html`
  before asking (`written_version`, `cli/src/commands.rs`). Reading,
  commenting on and removing an html version stay: the move needs them.
- **Agents are sent to views.** Every refusal names `doklin help views` and
  `doklin help html`; a markdown write that leaves an html version behind
  says so in `notes` (`HTML_BEHIND_NOTE`); `doklin help html` is the whole
  of what an agent is told about html, and no other help text teaches it.
- **The apps show html only where there is some.** The MD/HTML switch
  (`ViewToggle`, `src/App.tsx`) is drawn for a document with an html
  version and for no other. Over an html page, where the person may change
  the workspace, a line says what became of such pages (`HTML_LEAVING`)
  with *Copy a prompt* (`viewPrompt("move")`); the tab's menu, and the
  page's menu on an iPhone, offer the same prompt in place of the one to
  make a view. The words are `src/viewWords.ts` ⇄ `ViewWords` (Swift),
  held to `verify-harness/views-fixture.json`: change both.
- **An `.html` file put in a synced folder by hand still syncs.** The
  engine is untouched: stopping it there is pull request 9's change to
  what a document file is, not a rule to add twice.

## Pull request 9: HTML removal

Merged only when no space of any workspace holds an html document, and
shipped by a mandatory release of its own, with its own worker version.

The HTML version of a document goes from every layer: `.html` as a
document file in the engine and worker, the pair model and "html is
behind", the Mac and browser's HTML view, its comment bridge and the
MD/HTML switch, page comments in the sidecar, the document API's HTML
version, text from HTML for search, framed public pages and their raw
address, `--html` and `--md`, the iPhone's page view and Note/Page picker.
*The html that is left* goes with it: the refusals and the note in the
worker, `doklin help html` and the words that point to it, the line over a
page, the move prompt and its words on every app.
A document's name is then taken literally: a name that ends like a file's
(`node.js`) is a document, and one a Drive file also has is named as both.
The docs are rewritten as if Markdown was always the only format. The
Drive's viewer for `.html` files stays (it is a Drive file, not a
document).

## Before pull request 9

Each person's agent moves that person's html pages, from a prompt they are
sent: a page that is a note's look becomes the note's custom view (the
note says everything the page said, then the html version is removed), and
a page that is no note's look (an app, a game, a file to hand out) goes to
the Drive as a file. Sherin's own pages follow the decisions in the plan
document's list. Nothing is moved for anybody: a person sees the note in
its view before its html goes.

Pull request 9 waits until every space is checked to hold no html
document.

## After pull request 9

The editor moves to Milkdown 7.26, by a plan of its own. Then this file,
the plan document and the mock-up are deleted.
