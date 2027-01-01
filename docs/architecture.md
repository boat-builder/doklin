# Architecture

## Map

- `src/App.tsx` — the shell: tabs, windows, saving, links, themes. `Editor.tsx`
  wraps Milkdown Crepe; `src/tabs.ts` the tab descriptors.
- `src/backend.ts` — what the UI asks of the platform it runs on;
  `src/mac/backend.ts` — the Mac's answer, through Tauri (*The backend*).
- `src/web/` + `app.html` — the browser's answer, through the workspace's
  worker (*The browser version*).
- `src-tauri/src/lib.rs` — Tauri commands (`read_file`, `write_file`,
  `list_md_tree`, `create_file`/`create_dir`, `move_path`, `copy_path`,
  `trash_file`/`restore_trashed`, `open_external`, the clipboard and window
  commands), macOS open events (`RunEvent::Opened`), single-instance argv
  forwarding, the window session.
- `src-tauri/src/edits.rs` — every write command ends with `edits::touched`,
  which pokes the cloud engine and the versioner (the edit bus); a command
  that renames or moves says which file or folder went where first
  (`edits::moved`), and the engine reads it as the same one
  ([cloud.md](cloud.md) *Inputs*, *Sections*).
- `engine/` — the sync engine and the version store, a crate with no Tauri
  in it, shared with the iPhone app. `src-tauri/src/engine.rs` is the Mac
  app's side of it; `cloud.rs` and `versions.rs` are its Tauri commands.
- `src-tauri/src/untitled.rs` — untitled-note buffers.
- `engine/src/cloud/` + `src/cloud.ts` — sync and publishing ([cloud.md](cloud.md)).
- `engine/src/versions/` + `src/versions.ts` — history ([versioning.md](versioning.md)).

## The backend

- The UI calls `backend` (`src/backend.ts`) and nothing beneath it. Only
  `src/mac/` imports `@tauri-apps/*`, and nothing under `src/` calls `fetch`
  but `src/web/http.ts`: eslint fails both.
- A Rust command or event is named in one place, `src/mac/backend.ts`. A new
  one is a method on the interface first, then its line there.
- A document is one thing: `open`, `save`, `move`, `copy` and `remove` take the
  document's path and carry its sidecar, its view and its html rendition with
  it. The UI never names a `.meta.jsonl` or a `.view`, and never does to a
  document's parts in turn what it did to the document. A note's view
  ([views.md](views.md)) comes with `open` as its file's text, unread, and
  alone from `view`; `removeView` takes it away; the app writes no view
  itself.
- A save is the text and the sidecar together (`writeToDisk` composes the
  sidecar before it writes, for a document that isn't the active one too).
  The text lands only over the `Rev` it was read at and rejects with
  `SaveConflict` otherwise; the sidecar is last writer wins. A `Rev` is opaque
  outside the backend that made it.
- **A save fails whole, and writes the sidecar first.** While the text is
  written, the sidecar holds every record the text on disk or the new text
  uses (`sidecarWhileWriting`, `src/metaFile.ts`); the records it drops go
  once the text is down. A save that stops between the two writes leaves
  records nothing uses, never a text without its records. A browser's save
  is one change to the list, so it needs neither.
- **The editor's markdown ends with a records line** when its note has links
  to documents or mentions people: an html comment marked by a private-use
  character, holding the `link` and `person` records the sidecar is to hold
  for its text (`recordsLine`, `src/docLinks.ts`). It is the editor's form,
  like a comment's inline body:
  `splitLinkRecords` takes it off before anything is written, copied or
  compared with disk (`writeToDisk`, the untitled save, *Copy with
  comments*, the iPhone's `toDisk`). A save's records are the editor's; a
  meta-only write (the rail's) writes the ones of the text on disk
  (`metaLinksRef`), so it never drops a record that text uses.
- What a platform may not have is an optional group on `Backend` (`setup`,
  `sync`, `domain`, `access`, `shares`, `session`, `versions`, `shows`,
  `bannerAsk`, `leaving`, `browserHistory`, `windows`, `untitled`,
  `localFiles`, `updater`, and the one call `paste`), never a flag
  and never a check of which platform this is. The group is asked for where the
  feature comes into view; what is behind that takes the group, or a handler,
  as a prop, and a missing one is a button, a menu row or a shortcut that is
  not there.
- `cloud` holds only what every backend answers of a workspace it shows:
  its status, what changed, who edits what, a page's link, publishing. A
  command that takes a copy of the workspace on the device (`setup`,
  `sync`), the domain's upkeep (`domain`), who may open the workspace
  (`access`: people, devices, agents) or sharing (`shares`)
  goes in that group, never in `cloud` with a refusal behind it. An event a
  backend never raises is in a group it has not got. Sharing lists people
  too, so it is offered only where both `shares` and `access` are answered.
  Something shared that is renamed or moved is still that share on every
  backend: the engine is told on a Mac (`edits::moved`), and
  `Documents.move` asks the worker in a browser (`Saving.moveShare`).
- Where platforms differ in kind and not in ability, the backend says so as
  data: `home` (the one workspace it is for, which the app opens at start in
  place of the last one), `htmlFrame` (a page that arbitrary html is shown
  in, in place of a frame handed the markup), `device` (what a sentence
  calls this device: "this Mac", "this browser"), `documents.removeUndoes`
  (false: the app asks before a delete) and `documents.searchByCase`.
- A shortcut's hint is written with `keys()` (`src/keys.ts`): `⌘` on an Apple
  keyboard, `Ctrl+` on any other. The handlers take either key.
- `leaving.onLeave` is handed the app's flush where a page can go with no
  window to ask first. **The flush must reach `documents.save` before it
  first awaits anything**: it is called as a tab closes, and what it has not
  handed over by the time it returns is lost.
- Nothing calls `backend` at import time: an entry (`src/main.tsx`,
  `src/web/start.tsx`, a harness page) calls `installBackend` and then
  renders.
- `watch` is given the documents on screen, by path, each time the set
  changes. A backend hears of every file each one is or can come to have,
  there or not (`filesOfDocument`, `src/docFiles.ts`): its sidecar, its view
  and the other half of its pair. The Mac watches the folders they are in, so a file
  that comes or goes is heard of; both backends say what a file is to a
  document through `changeOf`.
- **A document on screen follows its pair as it changes**: a page that comes
  beside the note turns on the toggle's HTML side, one that goes takes every
  pane on it back to the note, and a note that comes beside a page makes the
  page's tab the note's, still on the page (`takeNote`; where the note has a
  tab already, that tab is the document's and the page's closes). A tab whose
  page got its note while the tab was not on screen does the same when it is
  next loaded (`OpenedDocument.note`). A note whose file goes from beside its
  page is left as an open note always is: its text stays in the editor.
- `verify-harness/seam.tsx` is a backend of the harness's own (in memory, no
  optional group) that `drive-seam.mjs` runs the real `App` on. Nothing
  typechecks the harness: a required member added to `Backend` is added there
  too.

## The browser version (`src/web/`, `app.html`)

Its sign-in and the worker's routes: [cloud-people-agents.md](cloud-people-agents.md)
*A browser*.

- It is built into the worker's web directory (`buildApp`,
  `scripts/bundle-worker.mjs`, with the Mac frontend's own `vite.config.ts`)
  and ships with the worker: `app.html` at `/app`, its bundles under
  `/app/assets/`. Every address in it is absolute and under `/app`.
- **The page's policy is `script-src 'self'`** (`cloud-worker/web/_headers`),
  so: `app.html` carries no script of its own; nothing in the bundle may
  make script from text; and **a frame given markup (`srcdoc`, `blob:`)
  is held to the page's policy**, which is why an html document is shown in
  `/app/frame` (`Backend.htmlFrame`, `src/web/frame.html`), a page served
  with its own sandbox policy that asks the app for the markup.
- `src/web/gate.js` runs first, as written: plain ES5, never bundled. It
  stops a phone, a tablet and a browser too old for the editor, and
  `main.ts` then imports nothing. What it calls a phone or a tablet is said
  again by the page links go through (`site/public/open.html`): **change
  both**. `main.ts` stays that small; `start.tsx` imports `App` only once
  somebody is signed in.
- `src/web/http.ts` is the only code that fetches. It holds no credential
  (the sign-in is a cookie it cannot read), asks this origin only, and counts
  every request per UTC day as the engine does (`x-doklin-used`).
- **Every request says the page's release** (`x-doklin-client: web/<release>`,
  `package.json`), and a worker of another release refuses it (`410`,
  `cloud-worker/src/clients.ts`): the tab was open across an update of the
  domain. `start.tsx` then covers the page with a Reload, as it does when a
  file the page asks for is gone (`vite:preloadError`). `inert` does not
  reach the app's shortcuts, which listen on the window, so a capture
  listener added before the app's stops every key while the cover is up.
  The reload is `Saving.reload`: what waits is in the drafts, so it goes
  without the leave question, and the page it brings sends them.
- `workspace.ts` holds every section's file list and derives from them what
  the engine tells the UI on a Mac: one `CloudStatus`, the tree, what changed
  elsewhere. A path is the workspace's name as a root, then where the Mac
  app would put the same file (`settle`): `/<Name>/Library/…`
  (`LIBRARY_FOLDER`, `cloud-worker/src/layout.ts`), `/<Name>/My files/…`,
  a private library under its own name, as a device numbers two of one
  name (`/<Name>/Founders/…`, `/<Name>/Founders 2/…`),
  and something shared where it sits — in the folder its parent's list
  names, or under `/<Name>/Shared with me/` for somebody who cannot open
  that parent. A shared document's files are in the folder it sits in,
  under the name it wears there (`At`, `cloud-worker/src/mount.ts`). **A
  path in none of them is in no section** (`place` answers null), and the
  browser changes nothing there. What it sends
  is a section's id and the path inside it, never a UI path. It asks the
  worker by attention with the engine's numbers (`poll_gap`): change both.
  It reads a list as the engine does: the rows changed since the number it
  holds, a page at a time, whole when it holds none or the worker says so
  (`readSection` ⇄ `list::read`, **change both**).
- It reads the worker's answers with the worker's own types:
  `cloud-worker/src/wire.ts`, `manifest.ts`, `layout.ts`, `roles.ts`.
  **Those files import nothing of the worker's runtime; keep them so.** The
  app's typecheck has no Workers types, so one that came to import `env.ts`
  fails it.
- A link is `/app#w=&s=&f=`, taken out of the address by the `shows` group
  and resolved in the lists held (`address.ts`). A page link of this
  domain that the app hands to `openExternal` becomes that address, so it
  opens here. *Copy link* makes the link the engine makes
  (`engine/src/cloud/link.rs`, whose test holds `src/pageLink.ts` to it).
- What a browser has not got is no group at all: `setup`, `sync`, `domain`,
  `windows`, `untitled`, `localFiles`, `versions` (the folder's snapshots),
  `updater`. A document's history (`history`) it has, the domain's. What it
  has that a Mac has not is `session`: the sign-out, which sends what waits,
  ends the sign-in and starts the page again.
- `access` in a browser is the routes a Mac's engine calls, asked from the
  page, with each code made there (`codes.ts` ⇄ `engine/src/cloud/invite.rs`,
  **change both**) and only its sha256 sent. Who the browser is and who is
  here was read once, when the page opened: the People view asks again each
  time it opens (`Workspace.probe`), and so does adding or changing an agent,
  which is how a new role or a new name reaches the rest of the page.
- `shares` in a browser is the worker's routes too, and the picture held is
  changed as each answers, not at the next poll: a share made here is held
  until a poll lists it (`entering`), because a poll asked before it was made
  says nothing of it, which would read as it no longer being shared.
  Sharing is making the share, then a move of the item's files to it
  (`Saving.share`): [cloud-people-agents.md](cloud-people-agents.md) *A
  browser* says what that leaves when it stops part of the way. A share
  that sits somewhere else after an answer is said as `cloud-space-moved`,
  and what waits for its documents is theirs where they are now.
- A folder moved between sections goes 16 files a request (`remaining`,
  `cloud-worker/src/changes.ts`): `Saving.carry` asks until none is left.
- Search is the worker's (`GET /api/web/search`): it does not see what this
  page has yet to send, cannot match case, and answers `202` while its
  mirror catches up, which is asked again a few times and then said. Who
  links to a document is the worker's the same way (`GET /api/web/links`,
  *Linked from*).
- Publishing is the worker's too; after a page is published, stopped or made
  the home page, the section's list is read again.
- `verify-harness/drive-web.mjs` drives the built page, not a dev server.

Writing (`saving.ts`, `merge.ts`, `tabs.ts`):

- **`documents.save` takes the text at once and sends it later**: it is the
  Mac's write to disk, and the send is the engine's sync. A document is sent
  2 s after its last save, at most once in 10 s, and at once when the page
  loses attention. Everything that reads a document reads what is waiting
  for it first. `save` does all of this before its first `await` (see
  `leaving`, above).
- A `Rev` is a mark that moves whenever the text a read would give changes: a
  save, a change taken in from elsewhere, a merge. It does not move when a
  save lands or the document is moved, so a text read before either is still
  the text.
- **A send goes over the stored copy its text was made from, and nothing is
  ever written over a version nobody here has read.** When the copy moved
  on, the two are merged against the text both started from; where they
  overlap, the other version is written beside the document as a conflict
  copy and ours stays. That is the engine's rule and its naming
  (`merge_texts`, `conflict_copy_path`, `engine/src/cloud/merge.rs`): change
  both. `mergeText` treats changes that touch as an overlap, as diff3 does.
- A sidecar is merged by its records, not its lines (`mergeMeta`): two
  replies to one thread are both kept. It never gets a conflict copy.
- What waits is also in `localStorage`, under the tab that holds it
  (`doklin:web:draft:<workspace>:<person>:<tab>:<path>`), and a tab holds a
  Web Lock for as long as it lives. **A tab takes over a draft only when the
  tab that wrote it holds no lock**: two tabs sending one draft would merge
  a text with an older copy of itself. A request made as the page goes
  carries 64 KB (`KEEPALIVE_BYTES`); the draft is what covers a larger note.
- After its own save the page puts the files the worker answered into the
  list it holds, and takes the answer's `seq` when it held the number before
  it (`keep`). A move, a copy and a delete read the section's list again
  instead.
- An empty folder exists on the page that made it and nowhere else, until a
  document is in it.
- The beat is the engine's (`PRESENCE_BEAT`, `beat_ttl`, `ACTIVITY_FRESH`,
  `claim_owed`, `engine.rs`): change both. One tab of a browser polls and
  beats, the one last used (`tabs.ts`: a Web Lock it takes from the others),
  and the rest are told what it was answered. The document the beat names is
  that tab's.
- A change to the tree that fails rejects with the sentence itself, not an
  `Error`: the UI prints `String(e)`, as it does for a Mac's command.

## Saving

- Autosave 600 ms after the last keystroke; `⌘S` lands the pending write.
- Switching, closing a tab and quitting flush. The editor reports its text on
  a debounce of its own, so every flush — and every decision on the app's copy
  of the text — first calls `EditorHandle.flushMarkdown` to catch up.
- `list_md_tree` returns every non-hidden folder (empty ones too) and the
  markdown inside.
- `move_path` refuses to clobber an existing destination, except a case-only
  rename. `create_file`/`create_dir` fail if the name is taken.
- A file tab that isn't markdown or html (a greyed "Show all files" row,
  clicked) holds no document: nothing reads, watches or autosaves it
  (`isUnsupportedTab`), and it can't be split. A rename that changes which it
  is reloads the tab.
- The sidebar's Cut/Copy park entries in the Rust process (`FileClipboard`),
  never on the system pasteboard. Paste takes whichever was copied last:
  files on the pasteboard win once its change count has moved past the one
  stamped at the sidebar's last Cut/Copy (`clipboard_get_files`, `elsewhere`).
- Files from another app, pasted or dropped on the tree (`bringIn`), come in
  as copies of documents only: a document with its parts, a folder through
  `bring_folder`, which makes a folder only where a document lands. What was
  left out is named in one notice. Nothing lands straight under a connected
  `Shared with me`.
- Traps: Finder copies file *reference* URLs (`file:///.file/id=…`), read
  through `filePathURL`. wry hands a Mac's drag point over as points, under
  the name `PhysicalPosition`: the page's own pixels, never divided by the
  scale. A test writes a private pasteboard, never the general one.

## A note as it was written (`src/asWritten.ts`)

- **An edit rewrites only what was edited.** The editor's parser remembers
  the text each top-level block was read from, and each item of a top-level
  list and row of a top-level table, by the node made of it. ProseMirror
  never changes a node in place, so a node still in the document is a block
  nobody edited: the save writes it as that text, with the blank lines the
  file had between it and a neighbour read with it. A note opens as its
  file, byte for byte, whoever wrote it. Every editor (Mac, web, the
  iPhone's page) uses it.
- **A block written fresh keeps the note's spelling**: a list its own marker
  (Milkdown's `marker` and `delimiter`, read off the file and only from it:
  not the one typed to start a list, nor one a paste brings) and
  tightness, a new list the marker of the note's first list (`-` in a note
  with none), a rule `---`, a table compact
  (`| a | b |`) unless every row was aligned when read (`aligned`,
  `src/tableMarkdown.ts`), and no backslash the Markdown does not need
  (`needless`).
- **A reader that changes what a block says marks it** (`markRewritten`): a
  link written where its document is now, a pasted link made to lead from
  here, a person's name as it is now. A marked block is written fresh. A new
  reader that changes a block's words must mark it, or the save keeps the
  file's old words. A block holding a reference link or a definition is
  marked before the readers run: Milkdown makes references links written
  whole and drops definitions, so a save never writes a definition.
- **An attr a plugin sets after the read and the Markdown never says is
  listed in `SILENT`**: Milkdown gives each heading an id and numbers list
  items again, which replaces their nodes. An attr not listed there makes
  every block holding it be written fresh.
- **Where a block as read would read otherwise beside one written fresh,
  it is written fresh**: a list right after a list of its kind (the two
  would be one), indented text under a fresh gap, a fence or raw html the
  file's end closed with a block after it now, a list that cannot
  interrupt a paragraph right under one.
- **A part (`dkPart`, `src/viewSections.ts`) is the block it names**: its
  list's items and its table's rows are kept as a top-level block's are.
- **Kept text is read off the file at the tree's places, so they must be
  the file's.** A remark wrapper that parses changed text (the comments'
  shield) maps every place back (`placedInNote`). A tree whose root does not
  end where the text does, or whose blocks overlap or run past the end,
  keeps nothing: the note is written whole rather than with wrong words.
- Nothing here runs as somebody types; a save formats less, not more. Trap:
  Milkdown's `ParserState.create` and `SerializerState.create` make the base
  class, so the editor's parser and serializer are replaced once both are
  ready (`AsWrittenReady`).

## The title

- A document's title is its file name, without the extension (`docName`,
  `src/tabs.ts`): drawn first in the note's editor (`src/DocTitle.tsx`, put
  there by `src/noteHead.ts`: *Custom views in the editor*), never part of
  the markdown. A note doesn't open with a `# title` line; an agent's write
  that makes one open so is told, never refused or rewritten
  ([cloud-people-agents.md](cloud-people-agents.md) *Notes on a write*).
- Typing there renames the file `RENAME_PAUSE_MS` after the last key and on
  leaving, through `movePath` like any rename. Until then `DocTab.title`
  holds the typed title, so the tab, the tree row and the split header follow
  each key.
- Never renamed to: what a file name can't hold (`titleProblem`,
  `src/titleText.ts`, which the iPhone's editor shares), or a name
  another document in the folder has, its markdown or its html. Left that
  way, the title puts the name back.
- `Untitled` and `Untitled N` show an empty title with the name as its
  placeholder. *New Document* makes the first free one and focuses its
  title: a document is never named in the tree.
- **The title and the html view are siblings in one list**: they never share
  a React key, or a note opened after an html view shows two titles. The tags
  row under the title has a key of its own too (`tags:<tab id>`).
- A note's tags sit right below its title (*Tags*, below). Keys moving between
  the title and the body skip them.
- ↑ and Backspace from the body's first line go to the title through a plugin
  registered last (`src/leaveTop.ts`), so the menus and the editor's own
  keymaps take them first.
- The field clips what leaves its box: its `0.2em` padding, taken back by
  its margin, keeps descenders and accents whole.

## Untitled notes

- `⌘N` opens a note with no file. Its text lives in
  `<app_data>/untitled/<tab id>.md` (entity meta beside it), written by the
  normal autosave; deleted when the tab closes or the note is saved.
- Only the tab descriptor (`id`, `kind`, `path`) is persisted. The title is
  kept in local storage by the buffer's path (`doklin:untitled-title:`) and
  goes with the buffer; a note with a title or text is unsaved. Save offers
  the title as the file name.
- Closing a tab with a title or text asks Save / Don't Save / Cancel. `⌘Q` asks nothing —
  every note comes back unsaved. Closing a non-main window asks per note.
- Untitled notes belong to the window, not a folder: switching folders takes
  them along. No history, no sync, no publishing until saved.
- `orphaned_untitled` at launch reopens any buffer with text that no window
  holds as an unsaved tab in the main window; empty buffers are swept.

## Following links

- A link to a document goes there in its pane's own tab; ⌘-click (Ctrl-click
  off a Mac) opens it in a new tab beside, loaded when it is first shown, and
  nothing else moves. **One tab per file still holds**: a document open in
  another tab brings that tab forward, and the way back to the clicked note
  goes onto that tab's Back.
- A tab's steps (`Steps`, `src/tabs.ts`) are the documents it showed and
  where each was scrolled: never stored (the session keeps the descriptor),
  kept through a rename or move (`repoint`). An untitled note never follows
  in its own tab, which would close it: its links open as `openTab` does.
- **A pane follows in its own tab.** The other pane of a two-document split
  is promoted first. In a same-document split the pane that stays gets the
  document in a new tab beside (`splitOffSameDoc`): the split's tab is never
  the one moving.
- *Copy link*s of this window's workspace are followed in place too
  (`Cloud.follow`: `cloud_follow_link` in `src-tauri/src/cloud.rs`,
  `followLink` in `src/web/address.ts`); one of another workspace's goes to
  `openExternal`, which on a Mac hands it to that workspace's window. A page
  that isn't held is asked of the domain before it is said not to be there,
  since one written a moment ago reaches a device on a poll: both do, change
  both.
- **⌘[ and ⌘] are taken in the capture phase on the window** (`goStep`):
  Milkdown binds them to list indent and table cells, CodeMirror to a code
  block's indent, and only stopping them first keeps a Back from also
  indenting. Tab and ⇧Tab still indent. In an html view the bridge passes
  them out, as it does the app's other shortcuts (below).
- In a browser each follow pushes a numbered entry onto its history
  (`src/web/steps.ts`), and the browser moving between two is a step for the
  tab in front. The app's own Back and Forward go through `history.go` while
  the browser has an entry of the app's that way, so the two never drift
  apart by a step.

## A rename and the links to it (`Documents.relink`)

- `movePath` lands what is typed, moves, then asks `Documents.relink(root,
  from, to, kind)` and does not wait for it: every link opens its document
  by its record meanwhile. The Mac has the engine write the notes on disk
  (`cloud_links_moved`, [cloud.md](cloud.md) *Links*) and says once which
  could not be written. In a browser the worker writes them, with the move
  and in the requests `Saving.relink` makes after it
  (`cloud-worker/README.md`, *The links around a move*), and `relink`
  resolves at once.
- **A browser sends everything that waits before it asks for a move**
  (`Saving.carry`), not only what waits for the thing that moves: the worker
  writes each note over the text it has, and a save still waiting for a
  note it wrote would be merged with that line by line, an overlap when the
  typing is on a link's line.
- **A browser's move waits for the worker's index of links**: asked for
  with `wait: true` (`202 {indexing, pending}`, nothing moved), again while
  `pending` goes down, and without `wait` once two rounds running it did
  not, so a move never waits for ever (`onceIndexed`, `src/web/saving.ts`;
  the CLI's `linked`: **change both**).
- **The note on screen is written under its editor, and that is no change
  to it.** When its file changes somewhere else the app asks the editor
  whether what is there reads in as the text it last saved, each link
  compared by its file and not by how it is written (`readsAs`,
  `src/linkMark.ts`). Then the file is taken as the one typed over: nothing
  is read in again, no conflict is raised, and what is typed since stays
  unsaved text. That holds before the editor has heard of the move and
  after. A link with no file (a folder that doesn't sync) is compared as
  written, so there the note is read again, as for any other change.

## Linked from (`src/LinkedFrom.tsx`)

- The notes that link to a document are listed at its end, on the Mac, in a
  browser and on the iPhone ([ios.md](ios.md)): by name, each with its
  folder, and its section when that is another than the document's. No
  notes, no list. A link in a comment on a note counts as one in its text.
  Which notes link to a document is one rule on every surface
  ([cloud.md](cloud.md) *Links*). A folder is said below its
  section's (`folderWithin`): a private library's goes by the library's
  name, so the caller says when a document is in a section (`inSection`
  here, `doc.section` in the `@` list).
- `Documents.linkers(root, path)` answers them, workspace-relative as
  `documents` lists paths: the Mac off the notes on disk (`cloud_linkers`),
  a browser from the worker's index (`GET /api/web/links`, with search's
  `202` while it catches up). A browser's answer is a request, so one is
  kept for as long as the page knows of no change to the workspace's files
  (`Workspace.turn`, `linkersOf` in `src/web/backend.ts`): going back to a
  note asks nothing.
- The list is asked for when its document is shown, when the tree is read
  again (`treeRefreshToken`: a sync applied, a move) and when
  `Documents.onLinksSaved` says another note saved here may link somewhere
  else. A Mac says so of every write of a note's text or its sidecar. A
  browser says so only of a send that carried the note's sidecar: every
  link the editor or a comment saves to a document has a record, so no
  other send changes who links to what, and asking costs a request. A note's own save never asks.
- A row opens its note as a link to it does (`followLinker`, which shares
  `followTo` with `followLink`). One whose note is gone opens nothing, and
  the list is read again.
- **Under a note the list is in the scroller**, after the editor: a short
  note shows it without a scroll. **An html page scrolls inside its own
  frame**, so there the list is a bar along the pane's foot, closed until
  pressed (`bar`), and `.html-view` ends where the bar begins. Both by the
  pane's column (below), which the list comes last in.
- **The pane's scroller is a column** (`.editor-wrap`, a flex column): the
  list keeps its own height, and the note (`[data-milkdown-root]`, its
  title and tags inside) or the page (`.html-view`) takes what is left,
  so a note shorter than its pane fills it. No height is measured and
  written back to the pane (see *No custom property set from script*,
  under the editor's rules). A box in the column that is centred by its
  margins says its width outright: such a box is not stretched.
- **Nothing sticks inside the pane's scroller but a table's header row.**
  What stands over a pane's document (a change on disk, who else holds the
  note, which old version is shown) is in `.pane-banners`, above the
  scroller; `VersionPreview` puts its banner there through a portal
  (`bannerSlot`). The scroller's top is where a table keeps its header in
  view (`tablePane.ts`), in a note, a sheet and an old version alike.
- The title, the tags (both in the editor) and the list are the note's
  column: beside comment cards (`.has-comments`) all three move left with
  the text. Beside the
  markers' lane (`.has-comment-lane`, below) nothing moves: the text's own
  right padding gives the lane back.

## Windows and session

- A link to a page from outside the window it is clicked in
  (`doklin://open#…` from macOS, or `open_external` for one of another
  workspace) is turned into its file's path by the engine
  (`src-tauri/src/links.rs`, `cloud_link_target`), at once whatever sync is
  doing, and then opened like any external open. One whose page is not on
  this Mac yet goes to its workspace's window as a `link` show: a notice
  with a turning ring says it is on its way and the page opens by itself
  when sync brings it (`awaitPage`, `cloud_await_link`), else the notice
  says why it never came; dismissed, it is no longer waited for. A link that
  opens nothing says why in a dialog, since it can arrive with no window
  up.
- External opens (Finder, `doklin open`, cold or warm start) are placed by
  `src-tauri/src/external_open.rs` against the connected roots in
  `cloud.json`. A path inside a connected workspace goes to that workspace's
  window: a file as its tab, a folder selected in the sidebar. A
  workspace root, or any other folder, focuses its own window or opens one; a
  file of no workspace is focused where it is already a tab, else gets its
  own window — never attached to a workspace it is not in.
- What a window must show is queued per label and drained by the window
  (`take_window_shows`, the `shows` group) once ready and on each
  `window-shows` ping, never emitted as data: a window still restoring or
  just spawned has no listener.
  Before the main window takes its folder, the first folder asked for becomes
  its own (`PendingOpen`); a window the session restores is reused.
- `<app_data_dir>/session.json` holds every window's folder, tabs, active tab
  and frame. Non-main windows respawn from it; a window closed mid-session is
  pruned. The main window takes only its frame from it — its tabs restore from
  `localStorage`, keyed by workspace folder.
- `session.json` parses whole or not at all: a `TabKind` the build doesn't
  know loses every window's tabs, not just that one. The `localStorage`
  session filters unknown kinds out.

## Frontmatter

- A note has a block only when line 1 is `---` (trailing whitespace ok) and a
  later line is `---` (`src/frontmatter.ts`); a note that merely opens with a
  rule has none.
- Milkdown never sees it — it would read the block as a rule and a heading.
  A load splits it off (`adoptFrontmatter`); every write prepends the block as
  last read, byte for byte. An external change whose body equals
  `lastDiskMdRef` touched only the block: adopt it and the snapshot, leave the
  editor and its caret.
- The app reads and writes the block's tag lines and nothing else in it
  (*Tags*, below). The rest shows as the file has it, in a closed
  *Frontmatter* disclosure under the tags. The worker leaves the block off
  published pages with the same splitter.
- A save of the open note writes when the body or the block differs from the
  disk's (`lastDiskMdRef`, `diskHeadRef`): a tag change is a write with the
  body unchanged.

## Tags

- **A note's tag is an unindented `key: value` line of its frontmatter**,
  and the workspace's tag list says which keys are tags, which values each
  takes and what they mean. The rules (what a pair is, how a line is written
  and quoted, names and values, how the list changes, the search's tokens)
  are `src/tags.ts`'s, ported for the iPhone (`Markdown/Tags.swift`, but for
  how the list changes, which the engine does there) and to the sync engine
  (`engine/src/cloud/tags.rs`), which checks the list, counts who is put in
  a person tag, and reads a note's lines for the Mac's search, all held to
  `verify-harness/tags-fixture.json`: **change all three**.
- **A tag takes values, a day or a person** (`kind`: none, `date`,
  `person`), and its kind is never changed: every note's line would turn
  marked. A date tag's line holds a day, `2026-12-20`, shown as "Dec 20". A
  person tag's line holds a person's name, `owner: Maya Chen`, and whom it
  means is the note's person record for that name, the one a mention of
  them has (*Mentions*): a save keeps it as it keeps a mention's
  (`personTagMentions` beside the comments' bodies), and a person picked
  for a tag is filed as a comment's pick is. A line keeps the words it was
  written with through a rename, as a comment does; its chip shows the
  person's name now, grey once removed, and a search goes by whom it
  means. `me` and a name one person has are the person (`personFilters`);
  any other name is held to its words. Being put in one tells the person
  once, as a new mention does; being taken out tells nobody.
- **Four tags are automatic**: *Created*, *Created by*, *Edited* and
  *Edited by* (`AUTO_NAMES`, names no other tag takes) are a document's
  facts (`DocFacts`, `factsOf` over its files' rows: the first made, the
  last changed), never a line. The domain keeps them ([cloud.md](cloud.md));
  an edit not synced yet is this device's person at the disk's time.
  `Documents.facts` has them by path (the engine's `cloud_facts`, a
  browser's own lists), and `Documents.facts(root, path)` one document's: who
  edited it last is over it (`EditedChip`), the way into its history
  ([versioning.md](versioning.md)). A search filters, says and orders by them whether or
  not the list has them; the list holding one (Settings' *Automatic*) only
  shows it as a chip nobody sets. *Info…* (the tab's and the tree's menu)
  always shows them. A day compared with a time is that whole day here
  (`withSpans`, `localSpan`); a browser's search sends its zone.
- **A tag's line is the first line keyed by its name**, whatever the case. A
  later line for the same name is plain frontmatter. A line that isn't a pair
  (a list, a map, an empty value, a line with an indented run) gives the note
  no value, and setting the tag replaces it.
- **The list is a connected workspace's, never a file**: Library's
  list's `tags` ([cloud.md](cloud.md)), read from the status
  (`CloudStatus.tags`). A folder that isn't connected has no tags: no chips,
  no *+ Tag*, and Settings' *Tags* says why. People change it in Settings'
  *Tags* (`TagsSettings.tsx`) or a note's own dialogs (`TagDialogs.tsx`),
  through `Cloud.setTag` and `removeTag`; the status is read again before
  anything goes on, so what shows next is the list with the change.
- **The writers hold notes to the list; readers never do.** A value the list
  doesn't have stays the note's, shown marked. Only the chip's menu sets a
  tag here.
- **A write touches the tag's line alone**: replaced in place, added before
  the closing fence, or a new block at the very top; cleared, the line goes,
  and a block left empty goes with it unless the body would then read as a
  block. The block's own line endings are kept.
- **A tag change on the open note** saves through the save path, after any
  write in flight. With nothing typed it is the new block over the body as
  the disk has it, never the editor's rendering of it (Milkdown rewrites a
  `-` list as `*`).
- **A tag change on any other note** (a rename) reads it and writes over the
  rev it read, once more on a conflict. A note in the other pane takes the
  new block and rev: a write of the window's own is never reported back.
- **A rename changes the list twice**: the new name or value in place, the
  old kept beside it (an old name at the end, while the list has room), then
  the notes, then the old leaves. Notes are found with the search
  (`name:value`, or a name with any value), asked again until it finds none
  it hasn't tried. Removing a value or a tag rewrites nothing.
- **Search splits its tokens off** (`searchQuery`) and sends them beside the
  text, spelled as the list spells them, a person tag's with whom it means;
  the backends never read the list.
  With tokens and no text, every note that has the tags is a result, with no
  lines. In a browser the worker answers them from its index
  ([cloud-people-agents.md](cloud-people-agents.md) *Search*).
- **A Drive file takes the same tags, as rows on the domain, never lines**
  ([drive.md](drive.md) *Tags, descriptions and search*): its
  panel shows the documents' row, menus and dialogs (`TagsRow` with `file`,
  `NewTagDialog` with `forFile`: **never a second set**), each change asked
  of the worker (`Drive.tags`), whose answer is the file from then on. The
  worker holds a file to the list; nothing here does. A rename tells the
  Drive after the notes and before the old name leaves the list
  (`Drive.renameTag`: each renamed value under the old name, then the
  name); where the domain can't be reached the list is still finished and
  the notice says the Drive's files keep the old.
- **The search finds the Drive's files beside the documents** where the
  workspace has a Drive (`WorkspaceSearch`'s `drive`). A browser's one
  search answers both (`Documents.searchesDrive`; every other caller of
  `Documents.search` asks for `only=docs`); the Mac searches documents on
  the device and asks `Drive.search` beside them, which fails on its own:
  offline it says the engine's `SEARCH_OFFLINE` (⇄ `src/driveWords.ts` ⇄
  `DriveWords.swift`: **change all three**). The Drive is sent the tokens as
  typed (`whereOf`): the worker finds whom a name means and what a day is.
  A folder's filter bar (`DriveFilterBar.tsx`) is the same `Drive.search`,
  held to the folder (`within`); nothing of it is saved.
- **No tags** on untitled notes, html-only documents, or in the html view.
  Read-only where the note is: a leased note, the other pane, a version.
- **Promoting the other pane changes nothing under the pointer.** It is
  promoted on a press, so a read-only row with no tags keeps its room, and
  every pane gets the *Add Tag…* token (a read-only row takes a bump in and
  opens nothing): a row appearing, or the menu opening and taking focus,
  would move the note, and the click (on a link, say) lands somewhere else.

## Boards

- **A folder whose `boards.json` says so is shown as a board** (`src/boards.ts`
  has the format and the rules; `src/Board.tsx` draws it). Its tag's values
  are the columns, and every document directly in the folder is a card in
  the column of its value. A card moved to another column sets the note's
  tag; moved within its column, it changes only `boards.json`. Only the apps
  read the file: no note, frontmatter or agent surface says how a folder is
  shown, and agents never see the file.
- **A board's layout never changes under a card**: the tag's own columns are
  always there, in the list's order, and a drag adds no column and takes
  none. What has no column of the tag's comes after them, each only while it
  has cards: the notes with no value (*No Status*), then a marked column per
  value the list lacks. Cards leave those and none enters, by a drop or by
  *+ New* (`takesCards`).
- **Every card starts in a column of the tag's**: a folder made a board, or
  a board grouped by another tag, asks first (`fillQuestion`), then gives
  each note with no value the tag's first (`unvalued`; `fillFirst`,
  `src/boardCards.ts`), and only then writes `boards.json`. A note another
  device holds is left as it is and said so. A note that turns up later with
  no value is never written: it waits in *No Status*.
- **The rules are held to one answer**: `src/boards.ts` and `src/rank.ts`,
  their iPhone port (`Markdown/Boards.swift`) and the engine's merge
  (`engine/src/boards.rs`), by `verify-harness/boards-fixture.json`: **change
  all three**.
- **The file's bytes are canonical** (`serializeBoards`), and its keys a newer
  app wrote are kept. A file without the header, with another `v`, or that
  isn't JSON makes no board, and is never rewritten.
- **Cards are keyed by file name**, whatever its case. A rename made in the
  app keeps the card's key (`followCard`); one made elsewhere leaves the card
  unranked, at the end of its column. Every write drops the keys whose file
  is gone (`pruneBoard`).
- **What a board reads costs no read per card**: names are the folder's
  listing; each note's tags come in one call (`Boards.cards`): the disk on a
  Mac, one `/api/web/tags` request in a browser, asked again only when the
  folder's notes changed. A browser sends a note's save a little later
  (`saving.ts`): a note with text waiting has that text's pairs, never the
  worker's, or a card just moved would show where it was until the save went.
- **A drop ranks the column's unranked cards first**, in the order shown, so
  what was seen stays; the note is written before `boards.json`. A board's
  write never conflicts: over a file that moved on, the two are merged by
  record (the engine's merge on a Mac, `mergeBoards` in a browser).
- **A board is a tab of its own** (`kind: "board"`, the folder's path): no
  document is read, watched or autosaved for it, and it can't be split. A
  card opens after it, and closing that tab comes back to the board.
- **The sidebar never opens a board's folder**: its row, with the board's
  mark where a chevron would be, opens the board, and nothing else opens it
  (a reveal, a card's menu, a drag hovering). What is in it is on the board;
  something shown from inside it shows on its row, and a card's *Rename…*
  selects its note's title. A folder that stops being a board opens.
- **A list's heading is never a board** (Library, a private library, My
  files, Shared with me);
  a shared folder's top is a folder row, and can be.
- **Renaming a tag rewrites every board grouped by it**, after the notes and
  before the old name leaves the list. An html-only document has no tags, so
  its card sits with the notes that have no value and never changes column.

## Mentions (`src/docPeople.ts`, `src/personNode.ts`, `src/mentionMenu.ts`, `src/atList.ts`)

Who is told of one: [cloud.md](cloud.md) *Notifications*.

- **A mention's text is `@Maya Chen`**: an `@` and the person's name as the
  directory has it. The `@` is kept so that anyone reading the text can tell
  a mention from a name: people, agents, other editors, a search. It is the
  one `@` a note keeps: a date leaves words, a document leaves a link. No
  member id is in the text, as no file id is.
- **The sidecar says whom it means**:
  `{"t":"person","id":<the name, folded>,"member":"m-…"}`, one record per
  name for the whole document: its markdown and every comment on it. As
  with a link, the text says it and the record only finds the person again
  after a rename, or when a second person takes the same name. Read and
  written in `metaFile.ts` ⇄ `MetaFile.swift`, merged in `sidecar.rs` ⇄
  `mergeMeta` (**change all four**; `comments-fixture.json`'s `meta` and
  `mergeMeta`). One name filed under two people on two sides keeps the
  lowest member id (`merge_people` ⇄ `mergePeople`).
- **Folded** (`foldName`): ends trimmed, each run of spaces one space, each
  character lowered on its own, never by its neighbours, so every port
  folds alike (a whole-string lowering makes a final sigma another letter).
- **A mention in text is found by one rule** (`mentionsIn`): an `@` at the
  start or after a space, punctuation or a symbol, then a name in any case,
  then the end or anything but a letter or a digit; the longer of two names
  that fit; any run of spaces inside a name but never a line's end; a
  backslash before punctuation read past (markdown's escape, also before
  the `@`: a name with `_` or `*` in it is stored escaped).
- **The rules are held to one answer**: `foldName`, `mentionsIn` and
  `peopleForSidecar` are ported to Swift (`Markdown/Mentions.swift`), and
  `mentionsIn` with the count of new mentions (`proseOf`, `mentionCounts`,
  `newlyMentioned`) to Rust (`engine/src/cloud/mentions.rs`), held by
  `verify-harness/people-fixture.json` and `mentions-fixture.json`:
  **change all three**. The worker runs the module itself (`agentPeople.ts`).
- **What a save writes** (`peopleToSave`, which has no port: an iPhone's
  note is saved by its editor's page, which is this code):
  1. A mention picked from `@`, or pasted from another note, gets a record
     from the person it was made with.
  2. A mention that has a record keeps it, written as `@` and that person's
     name now: a rename reaches the text at the next save.
  3. An `@` followed by a name that exactly one person here has (any case,
     nobody removed) and no record gets one. That is how a mention typed by
     hand, and an agent's, become mentions. A name two people share, or
     nobody has, stays text.
  4. A record whose words are gone from the document is dropped.
- **In the editor a mention is one node** (`personNode.ts`, wired by
  `linkMark.ts`): a pill the caret does not enter and Backspace removes
  whole. Text becomes pills when a note is read (`readPeople`), each pill
  is written `@` and its person's name now (`writePeople`), and the records
  ride the editor's records line beside the links'. A rename while a note
  is open goes with `relinkDocument`, out of the undo history. A mention
  typed by hand is a pill the next time the note is read.
- **A pill shows the person's name now**, grey for somebody removed (`gone`
  in the directory). Somebody the directory does not list yet shows as
  written, not grey. A public page shows the words, with no pill.
- **A comment keeps the words it was written with** through a rename; its
  pill shows the name now (`mentionParts`). Its mention is found by the
  document's records, else by a name one person has; its record stays under
  the words it says, so a document can hold two names for one person. The
  sidecar's records are the note's and the comments' together
  (`peopleForSidecar`): a save of the text drops the ones nothing uses; a
  write of a comment alone drops none, since it does not read the text.
  Somebody picked in a comment's box is filed at once (`pickedInComment`,
  `src/App.tsx`), which is how a name two people share means the one
  picked.
- **A comment links a document as a note does**: `[words](destination)` in
  its body, on one line, with no title (`linksInWords`, `src/docLinks.ts`).
  Mentions and such links are all a comment's words are read for: nothing
  else in a comment is markdown, and a link that is not to a document stays
  the words it is (`wordsParts`, `src/commentWords.ts`). Its file is a
  `link` record like the text's, and the text and the comments share **one
  record per destination**: where both write one destination they mean one
  file (`linksForSidecar`). A comment keeps its words through a rename or a
  move; what it shows, and what a click opens, follow the file. A document
  picked in a comment's box is filed at once (`pickedDocInComment`), and so
  is an agent's, by the worker ([cloud-people-agents.md](cloud-people-agents.md)
  *Document API*): whoever writes a link knows the file it means. A link
  typed by hand has no record, and a later write of the sidecar gives it
  one by its path only where that path is the same file for everyone who
  reads the document: in the document's own section, or in Library
  (`opensForReaders`). Anywhere else it goes by its path, as a link without
  a record always did. A save of the text keeps the records its comments
  use; a write of a comment alone drops none.

The `@` list:

- **Three groups: Date, People, Documents**, of three, five and six rows at
  most; in a comment's box *Your agents*, of five, after People. With
  nothing typed its first row is *Today*, so Enter on a bare `@`
  writes today's date. Where it opens is `opensAt`: after a space or
  punctuation, never inside a word (an email address stays one), in code or
  in a link's words.
- **The people are the directory's** (`Cloud.directory`, `cloud_directory
  {root, fresh}`; `peopleOf`, `src/cloud.ts`, leaves the agents out): never
  an agent, never somebody removed, and the person themself like anybody.
  The list opening asks `fresh` (`LinkContext.asked`), so somebody invited
  a minute ago is in it ([cloud.md](cloud.md) *Notifications*). A note in no
  section, an untitled one and a folder that does not sync offer no people
  (`LinkContext.people` null).
- **Your agents are the reader's own that Doklin can call** (`callable`,
  `src/docAgents.ts`: `webhook` on the directory's row), and only in a
  comment: a note's text offers none, nor does a comment in the Drive.
- **Who can open the note comes first** (`LinkContext.readers`, from
  `audienceOf`, `src/cloud.ts`: everyone in Library, its person alone in My
  files, a share's `members` and `above`), then a line, then everyone else.
- **Picking somebody below the line warns and offers Share**
  (`cannotOpenNotice`; `LinkContext.notify(message, share)` names the
  person): the app's toast opens the Share dialog on that one document with
  them entered (`ShareTarget.pick`), also when it sits in a folder shared
  with others, and nothing is shared until the author confirms there. The
  mention is written either way, and until the document is shared the
  person is told nothing.
- **Two people of one name in one document**: the list warns
  (`sameNameNotice`), and the first keeps the words.
- **One list wherever an `@` is typed.** A note's text (`mentionMenu.ts`)
  and a comment's box (`CommentsRail.tsx`, `useAtBox`) ask one answer
  (`atRows`, `atEnded`, `atNone`, `src/atList.ts`) and are drawn by one
  list (`AtListView`, `src/atListView.ts`): a rule for one of them alone is
  a bug. Only what a pick writes is its place's own. A note takes a pill or
  a link. A comment's box takes plain words, since it is a plain field: a
  date as words, `@Name`, a document as the link a note's markdown writes
  (`wordsLink`); they show as a pill and a link once the comment is posted.
  The iPhone's note is this code in its editor's page; its comment fields
  are native and ask a port (`Markdown/AtList.swift`), held to
  `verify-harness/at-fixture.json`: **change both**.

Agents in the comments (`src/docAgents.ts` ⇄ `DocAgents.swift`, `src/useAgentTags.ts`):

- **A tag of an agent is words in the sidecar and nothing else**: no record,
  no id. It is a pill for the one person whose agent it is, in what they
  wrote themself (`agentsIn`), and plain words to everybody else. A person
  of the same name wins it (`taggable`).
- **Posting is what calls** (`onSaid`, `Editor.tsx`; `onSaid`, `App.tsx`): a
  comment first posted, a reply, or an edit that newly tags one. What was
  there before calls nobody, whoever wrote it.
- **The line under a tag is its writer's alone** (`tagLines`): it is what
  the domain says became of the call, with one thing to do about it, and
  goes once that agent has written in the thread. An agent's own entry says
  *Agent* beside its name (`byAgent`).
- What they say is held to `verify-harness/webhooks-fixture.json`.
- **The pointer chooses a row only by moving** (`AtListView.pointer`): a
  list that opens, or is drawn again, under a pointer at rest leaves the
  choice with the keyboard. A browser tells a row the pointer is on it when
  the row appears under it, and Enter would then pick that row: the wrong
  person, who would be told.
- **Dates** (`src/docDates.ts`): `@today`, `@tomorrow`, `@yesterday`, a
  weekday (`@friday` is the next one) or a typed date, words in any case. A
  typed date is a month's name, short or whole, with a day on either side
  of it ("dec 5", "5 December"), or the day first in numbers: `dd/mm`,
  `dd/mm/yy`, `dd/mm/yyyy`, and the same three with `-`. With no year it is
  this year's; `yy` is 20yy; one digit will do for a day or a month; a date
  that does not exist offers nothing. Picking writes the date as words
  ("November 28, 2026"), with no record and no `@`, and tells nobody. A
  typed date has a space in it, and a space with nothing to pick otherwise
  ends the list: it stays open while what is typed could still become a
  date (`dateBegun`).
- Every editor on a page has a list of its own (`.doc-mention-menu`): a
  drive with more than one finds the one that is not hidden.

## Notifications (`src/Notifications.tsx`, `src/web/banners.ts`, `src-tauri/src/banners.rs`)

What a row is and who is told: [cloud-worker/README.md](../cloud-worker/README.md)
*Notifications*. What the engine answers: [cloud.md](cloud.md) *Notifications*.

- **The bell** is in `SidebarHeader` (`src/Sidebar.tsx`), with the unread
  count ("99+" from 100, `unreadLabel`). The list takes the sidebar's
  column, as Search does (`sidebarMode`, `src/App.tsx`), newest first, with
  *Mark all as read*.
- **`openNotification` (`src/App.tsx`) is the one way a notification
  opens**, from a row, a toast or a banner: a document in its tab, a shared
  folder or a private library shown in the tree, a mention on a Drive file
  or a person tag of one (`drive`) in the Drive's viewer, with its Comments
  for a mention and its Details for a tag
  (`driveStore.openTold`; a file gone since says the Drive's `GONE`),
  and a sentence for what
  has nowhere to open: something not here yet (`notificationNotHere`,
  `src/cloud.ts` ⇄ `NotificationWords.notHere`: **change both**). A private
  library left with nobody opens Library's *Recently deleted*, where
  whoever may take it over does (`libraries.recover`); anybody else, and
  the iPhone, is told by that sentence how long it is kept. It
  marks the row read. The list stays in the sidebar beside a document its row opened.
- **A row, a toast and a banner say one sentence**, the engine's (`text`):
  nothing here words a notification.
- **The list is never blank**: it shows the newest page this device last
  read the moment it opens (`notificationsHeld`), then reads the newest page
  and puts it in its place. It reads again only when the status says
  something it did not do itself (`known`, set by a read alone): a mark made
  in it costs no second read. A page that cannot be read says why above
  what is held.
- **What is new is said once, by one of two**: `cloud-notified` carries
  `front` (a window of the workspace has focus; `document.hasFocus()` in a
  browser). With `front` the app says it, in a toast that leaves on its own
  (`pushNews`); without, the device's own banner does. More than three at
  once are one line, "4 new notifications", which opens the list
  (`NOTIFIED_EACH`, `src/cloud.ts` ⇄ `EACH_MOST`, `src-tauri/src/banners.rs`:
  **change both**).
- **A Mac's banner** (macOS-only, `banners.rs`, handed the event by
  `MacHost::emit`) posts through `UNUserNotificationCenter`, which asks the
  person the first time. It is titled with the workspace's name and plays
  the default sound (the person turns it off in System Settings); its id is
  its row's, its thread the workspace's folder, and its `userInfo` the
  notification as the engine wrote it. Choosing one brings the workspace's
  window forward, or opens it (`show_chosen`, `external_open.rs`), with a
  `Show` of the kind `notification` carrying that notification, which the
  window hands to `openNotification`. The one line for many is the kind
  `notifications`: the list.
- **A browser's banner** (`src/web/banners.ts`) posts through the
  Notification API once the person has allowed it; the list offers *Show
  notifications on this computer* until they are asked (`Backend.bannerAsk`:
  the permission needs that click). Choosing one asks the app for the same `Show`.
  The tab's title carries the count before whatever the app titled it
  ("(2) Plan.md", `retitle`, `src/web/backend.ts`).
- ***Show banners*** (Settings) is the device's, for every workspace on it,
  on until turned off (`Cloud.banners`, `Cloud.setBanners`). Off, nothing
  new is said, toasts included, and nothing is kept to say later; the bell
  still counts.
- Traps: an unbundled `tauri dev` build cannot post a macOS banner, and
  asking for the notification center there raises, so `bundled`
  (`banners.rs`) goes by the app's path: a development build has an
  identifier (its Info.plist is embedded) and still no bundle. A page nobody
  is looking at answers `document.hasFocus()` differently in each browser
  engine. A hidden tab stalls `requestAnimationFrame`: nothing about a toast
  waits on one. Of what a Mac's banner is posted with, macOS hands a banner
  chosen back its id, its thread and its `userInfo`, and nothing else it needs.
  `targetContentIdentifier` is iOS-only (`API_AVAILABLE(ios(13.0))` in the
  SDK header) and comes back empty, though a Mac has the property and keeps
  it through an in-process round trip: check a `UNNotificationContent`
  property's availability in the header, and a click on a bundled build. A
  Focus mode that doesn't allow Doklin sends its banners quietly to
  Notification Center (`usernoted` logs `interruptionSuppression: delay`;
  read it with `/usr/bin/log`, since zsh has a `log` of its own).

## Editor traps

- A picture a note names by a path is asked for nowhere (`pictureAddress`,
  `Editor.tsx`): pictures do not sync and nothing reads one. Left to the page,
  the path would be asked of whatever serves the page, which in a browser is
  the workspace's worker, at a request against its day each. A picture on the
  web is asked for as written.
- Links (`src/linkOpen.ts`): a followed click always `preventDefault`s — a
  navigation would replace the app. `http(s)`/`mailto:` go to `open_external`
  (a *Copy link* of the workspace excepted: *Following links*); path-shaped
  hrefs resolve through `src/docLinks.ts`; other schemes are dropped; a
  `javascript:` href must never run. A ⌘-press on a link is taken from
  ProseMirror, which would select the block; ⌥- and ⇧-clicks, a drag and a
  double click stay the text's. The html rendition posts its clicks out
  through `htmlBridge.ts` (`follow`), with the href as written: the frame
  resolves a path against its own page (`/app/frame` in a browser), where
  it would pass for a web address. A link the editor marks closed (its file
  can't be opened here) is never followed by its path, which may be
  somebody else's file: the host says the engine's sentence.
- Links to documents (`src/linkMark.ts`): Crepe's link mark carries one more
  attribute, `doklin` (the file id, and what the link was read and shown
  as). **Every link the editor holds that opens a document holds its
  file**: one with a record by the record, one without by the document its
  path leads to (`fileByPath`, the save's rule 3), when it is read in,
  typed, pasted, or a document comes to be there (`linkBindPlugin`). Held
  by its path alone, a link loses its document at the next rename and the
  note is saved without its record. The note's records and its place in the
  workspace must be in the editor's ctx before Crepe parses (`linkRecords`,
  `personRecords`, `links`), and a change of
  `links` relinks in place, outside the undo history. A relink is not an
  edit: the editor reports the text as it stood through `onChange`, then the
  relinked text through `onRelinked`, which the host takes as its baseline
  only when nothing was unsaved. Trap: what the editor writes for a link
  goes by `links`, so "as it stood" is said before the editor takes the new
  one (the iPhone's `follow`, `src/ios-editor/main.ts`, the same). The
  mark's `toDOM` writes no id into the
  page, and nothing on a clipboard holds the records line (*the clipboard*,
  next).
- Drive files in a note (`src/driveEmbed.ts`, `driveEmbedView.ts`): a
  picture whose address is a Drive file's *Copy link* is never Crepe's
  `image-block` or `image`: it is `drive_embed` (alone in its paragraph,
  under the note, a quote or a callout) or `drive_embed_inline` (anywhere
  else: a chip), whatever workspace the link is of. Crepe would write a
  picture's ratio where the name is; ours is in the title, written only once
  the block was resized, so a note is read and written byte for byte.
  - A step kept out of the undo history is not written out (Milkdown's
    listener passes it by): a link rewritten for an upload started over
    (`renameFileId`) is followed by a step that changes nothing, which is.
  - A node view is made while `view.isDestroyed` still says true (the view
    is being made): a view keeps its own word for having been destroyed.
  - Crepe's slash menu finds an entry by its label alone
    (`label.toLowerCase()`): the picker's entry is found by more words
    through its label's own `toLowerCase` (`pickerLabel`, `Editor.tsx`).
  - Files pasted or dropped are the Drive's, not Crepe's upload of pictures:
    `configureEmbedPaste` answers in the view's own props, asked before any
    plugin's. A drop is taken from the window's drag (`Drive.onDrag`), which
    carries what can be uploaded; the editor's own drop is only refused.
  - Crepe resets every `button` under `.milkdown`: the block's styles are
    written under `.drive-embed` to outweigh it (`styles/driveEmbed.css`).
  - `verify-harness/drive-thedrive-embeds.mjs` holds it.
- The clipboard (`src/clipboard.ts`): a copy, a cut and a drag out of the
  editor hold one selection in three versions, for the app pasted into to
  pick from. Nothing else decides what a copy holds.
  - `text/plain`: a selection inside one block (part or all of a paragraph,
    a heading, a list item, a cell) is its words; one that spans blocks is
    the markdown. No text ends with a line break.
  - `text/html`: the editor's own document in plain tags, with nothing of
    the app in them (`tidy`; the iPhone's reader writes the same tags,
    `Copying.swift`: **change both**). Left out where a selection inside one
    block has no formatting, so words alone land in the style of where they
    land. A link to a document and a mention are their words.
  - `application/x-doklin-note` (`NOTE_TYPE`, `linkMark.ts`): the markdown
    exactly, where the note is, and its link and person records. A paste
    into a note reads this one first (`configureNotePaste`), so a paste
    between notes depends on neither of the others. Every copy writes it:
    without it Milkdown's paste takes the html.
  - Comments are in none of the three.
  - *Copy as Markdown* (`copyAsMarkdown`) writes the markdown as the text
    and no html. It is a command its host runs, not a key of the editor's (a
    code block takes its own keys): ⇧⌘C in the window's key handler
    (`App.tsx`), the Edit menu's item on the Mac (`menu-copy-markdown`; the
    menu takes the key, so the web view never sees it there), the selection
    menu on the iPhone (`window.doklin.copyAsMarkdown`). It runs the
    browser's own copy, which WebKit allows only in a key, a click or a
    script the app evaluates itself (a menu event, the iPhone's bridge):
    nothing is awaited before it.
  - A drag's text is the copy's (`clipboardTextSerializer`, a view prop, so
    it is asked before Milkdown's clipboard plugin); its html stays
    ProseMirror's, which a drop into another window of the app reads whole.
  - A copy inside a code block is CodeMirror's own: the code, with no fence.
  - `verify-harness/drive-copy.mjs` holds it (also in the iPhone's page), in
    Chromium and with `ENGINE=webkit`.
- The `@` list (`src/mentionMenu.ts`) opens on an `@` typed through
  `handleTextInput`, never on the caret landing after one. Only a person's
  mention keeps its `@` in the text (*Mentions*, above).
- The mentions are read out of a note's text after its comments are
  (`criticRemark` before `linkPlugins`, in every editor): a comment has to
  be whole in one run of text to be found, and its body is no place for a
  pill.
- **What a comment says never reaches the markdown parser**
  (`shieldComments`, `src/criticMark.ts`). In the editor's markdown a
  thread's entries sit inline in their anchor's paragraph, and a body
  holding a web or email address, `*emphasis*`, `` `code` `` or a link
  would be cut into nodes before the comment was found, and the thread
  lost. Every parse (a note read in, one replaced, a paste) first writes
  each body as a private-use character, its words in hex, and the
  character again; the tree pass reads them back, and puts back any shield
  no comment took (in code, where a comment is only text). Anything new
  that parses the editor's markdown must go through the same parser.
  A shield is longer than its words, so every place in the parsed tree
  (offset, line and column) is taken back to the note's own before
  anything reads it (`placedInNote`): Milkdown reads each bold's and
  italic's marker from the note at its node's place, and from a place a
  shield moved it read a letter or nothing, which the next save wrote in
  place of the stars. A new parse wrapper that changes the text keeps
  the tree's places the note's own too.
  `verify-harness/comments-fixture.json` (`editorRead`) holds it.
- **A comment's marker holds words and nothing else** (`criticRemark`'s
  writer, `src/criticMark.ts`), since a comment is found only where
  `{==anchor==}` is one run of plain text. Milkdown hands the writer a
  thread's mark around bold or a link (it merges the runs either side of
  `**`), around code or a picture, and around a lone space it has emptied
  (it writes a mark's edge spaces outside it). Written as it stands, any of
  these is a marker the parser cannot find, and the whole thread shows in
  the note as text. So the comment goes inside every part with words in
  it, each run of words is a marker of its own (the id joins them again)
  with its edge spaces outside it, and anything else, spaces alone
  included, is written bare. A new comment
  is put on the words of a selection only (`createThread`): none on code or
  a picture, and none at all when a selection has no words.
  `verify-harness/drive-meta.mjs` holds it.
- **A comment is signed by its person** (`signsAs`, `src/cloud.ts` ⇄ the
  iPhone's `CommentsModel.author`, **change both**): in a workspace, by the
  name the domain gives them, as a browser and an agent sign; by this
  device's name (`authorName`) only in a folder that is no workspace, or
  before the domain has named them. An entry keeps the name it was signed
  with.
- Milkdown's `toMarkdown` handlers are stateless: the serializer's state is
  reused and a handler can run twice.
- Nothing that comes and goes as somebody types may restyle the whole note:
  in a note with 12,000 cells that is 100 ms each time.
  - The caret is an element (`prosemirror-virtual-cursor`) that comes and
    goes as the editor's first child. A rule on the editor's children that
    counts them (`:nth-child(1 of …)`) or goes by a neighbour's tag
    (`h1 + *`) has the engine restyle every block after it each time. The
    first block and the headings say what they are (`dk-first-block`,
    `dk-heading`, `src/blockClasses.ts`), and their rules weigh what the
    ones they replaced did (`App.css`).
  - No custom property on a class the editor takes and loses
    (`.ProseMirror-focused`, `.ProseMirror-hideselection`), and no `*` rule
    under one: every element in the note is restyled.
  - No custom property set from script above the note's blocks (the pane,
    the editor's host, a table's block) for what is measured as the note is
    used: every element under it takes the property, WebKit styles each of
    them again, rows out of view too, and a read of the page after it has
    that done on the spot. A standard property that does not inherit, taken
    by `inherit` down to where it is used, has that chain alone styled
    again (a sheet's column widths: `grid-template-columns` on the table's
    block, `tableSheetFrame.ts`), and what one cell needs is on its
    decoration. A registered property (`@property`, `inherits: false`)
    handed down by `inherit` keeps stale values in WebKit, and a rule
    changed in a constructed stylesheet is the same whole restyle. What
    the page's own layout can say is never measured: the note fills its
    pane as the last box of the pane's column (*Linked from*).
  - The editor's stylesheet is `src/styles/crepe.css`, not Crepe's
    `common/style.css`. `scripts/editor-styles.mjs` writes it and
    `src/styles/prosemirror.css` from the packages (`--check` in CI; run it
    after an update of Milkdown or prosemirror-view), without
    prosemirror-view's `.ProseMirror-hideselection *::selection`, which
    Crepe's reset outweighs and which costs that restyle.
- A table cell is not a positioned box, but while something lies over it
  (`styles/table.css`): WebKit gives each positioned box a layer and tests
  every one against the blinking caret's on each change.
- No `overflow: auto` on a box in the note that is as tall as what it holds,
  such as a code block's scroller. Inside a flex or grid box (CodeMirror's
  editor, the note's pane) WebKit settles an auto scrollbar after the
  layout and then lays out that box alone, so the boxes around it keep the
  size they had with the bar or without it: an empty strip under short
  code, a long line cut off under its bar. A code block's style says
  whether it scrolls, `scroll` or `hidden`, from CodeMirror's measuring
  (`src/codeScroll.ts`, every editor's code blocks);
  `verify-harness/drive-code-scroll.mjs` checks it, with `ENGINE=webkit`.
- The focused pane has no editor until its tab's document is installed
  (`editorHere`, `App.tsx`): one made while the document is read would be
  made of the last note's text and thrown away.
- `patches/` (pnpm's `patchedDependencies`, in `pnpm-workspace.yaml`),
  each dropped when the Milkdown it is upgraded to has it:
  - transformer: it lists every node and mark type again for each node it
    reads or writes. The patch keeps the list (not in Milkdown by 7.26.1).

  pnpm 9 refuses that file ("packages field missing or empty"): the repo
  needs pnpm 10 (`engines` in `package.json`).
- An editor closed right after it opened, or right after an edit, leaves
  nothing behind that runs on it (a list item's selection put back a frame
  after it is drawn, the change report 200ms after an edit: Milkdown
  cancels both since 7.21.3). `verify-harness/drive-reopen.mjs` closes
  editors (the app's and the iPhone's) in those moments and fails on any
  page error. Its view closes with its first part (`viewClosesFirst`,
  `src/crepeParts.ts`), where Milkdown would destroy it last, some moments
  after the parts it draws with are gone. So `view.isDestroyed` is enough to
  ask before telling an editor something from outside it.
- Every editor is Crepe's builder with the features `src/crepeParts.ts`
  lists, never Crepe's own class, which brings in every feature it has
  (the MDX editor, the AI's), used or not.
- Tables (`src/tables.ts`, which sets up `src/tableCells.ts`,
  `src/tableClipboard.ts`, `src/tableMarkdown.ts` and
  `src/tableCommands.ts` in every editor, the iPhone's page too): nothing
  typed, clicked or pasted in a cell changes the table's shape or the note
  around it. A selection in a table is a caret or text
  inside one cell, or a `CellSelection`. One that would be neither (text
  across cells, or from the note into part of a table) is made one of them in
  `appendTransaction`, and every key is written for one of the two.
  - Nothing of a table is Crepe's. An editor makes its Crepe with the Table
    feature off and calls `setUpTables`, the one place that says what a
    table uses; the slash menu's Table entry is `Editor.tsx`'s own
    (`insertTable`). The node view (`TableNodeView`; `tableResize.ts` extends
    it with the column widths) holds the rows and nothing else, as
    `.dk-table` around `.dk-table-scroller`. What a table needs in every
    editor to work at all is `src/styles/table.css`, and a sheet
    `src/styles/sheet.css`, which each editor's entry imports; how a table
    looks is each editor's own stylesheet (`App.css`,
    `src/ios-editor/editor.css`). The shared files come first in a bundle:
    a rule of theirs that must win over an editor's outweighs it, and never
    counts on coming later.
  - What a table's menus hold is one list (`src/tableMenus.ts`): the Mac's
    menus and the iPhone's panel (`src/ios-editor/tableBar.ts`) both draw
    it, so neither has an entry the other lacks.
  - The pane a note scrolls in is asked of `src/panePlace.ts` (`paneOf`,
    `portOf`, `watchPort`): `.editor-wrap` on the Mac and in a browser, the
    page itself in the iPhone's web view. Nothing of a table or a sheet
    looks for `.editor-wrap`.
  - `setUpTables` removes the GFM preset's `keepTableAlignPlugin`, which
    walks every cell of every table after every change. So nothing puts a
    column's alignment right afterwards: whatever makes or moves a cell
    gives it its column's (the header cell's), as `tableCommands.ts` does,
    and a table from another app is put right as it is pasted
    (`pastedTables`).
  - A table's grips, bars and drop line (`src/tableGrips.ts`, the Mac and a
    browser only) are a layer beside ProseMirror's element, placed from where
    the cells are on screen. Never inside the table: ProseMirror would read
    them as content, a press on one would move the caret, and the table's
    sideways scroller would cut them off. So the layer is placed again
    whenever a cell may have moved: the state changed, the pointer reached
    another cell, a table scrolled or changed size, the editor took or lost
    the focus.
  - Crepe's block handle (the + and the grip at a block's left) stands
    beside what shows of a block, never on it (`src/blockHandle.ts`): a
    table's beside the table's own left edge, centred on its first row.
    Crepe's own place for it is beside the block's element, which for a
    table is the text's column with the room for the column grips on top,
    and its placement turns over to a block's end once the start is out of
    view. A table grown into the margin keeps clear the lane the handle
    stands in (`--dk-table-clear-left`, `App.css`): a change to the
    handle's size or its distance from the block changes that length too.
  - The handle stands in the note's side padding (`--doc-side`) at every
    window size, so the pane's edge never cuts it: what it reaches (its two
    buttons, sized in `App.css`, and `besideGap`) stays less than that
    padding. A small window takes room from above and under the note, never
    from its sides. A table's own grips go once the pointer is further out
    than what stands beside the table (`REACH`, `tableGrips.ts`): past its
    left edge that is half a grip, and then the handle.
  - The plugin asks for a menu with `TABLE_MENU_EVENT` on the editor's
    element, and with a null detail says an open one is overtaken. The host
    draws it (`src/TableMenu.tsx`) and calls `tableMenuClosed` when it closes
    one itself: without that the plugin takes the next Esc for a menu that is
    gone. A menu never takes the focus (`ContextMenu` prevents it on every
    press): its entries act on the editor's selection.
  - A right-click is answered in `handleDOMEvents`, before ProseMirror has
    read what the click did to the browser's selection (WebKit selects the
    word under it): whether the cell is part of the selection is judged by
    the state from before the click.
  - What rearranges a table (`tableCommands.ts`) takes its rows as a list and
    puts them back in one step. Each command keeps the header row first, a
    row under it and a column, answers false where it cannot (which greys the
    menu entry), and is one undo step: it closes the history before itself,
    and a plugin put after every other (`stepsPlugin`,
    `editorStateOptionsCtx`) closes it after. After every other, because
    what a plugin appends once the history is closed (the paragraph a table
    at the note's end gets under it) is a step of its own to undo.
  - The menu's Cut and Copy are `document.execCommand`, so the same handlers
    answer as for the keys. Its Paste asks the platform for its own
    (`Backend.paste`): on the Mac the web view's `paste:`, which is the paste
    ⌘V makes and asks nothing. Where there is none (a browser) it reads
    `navigator.clipboard` and hands the editor a paste event of its own.
    WebKit asks the person about such a read of anything another app
    copied, which is why the Mac never makes one, and a browser may refuse
    it; the editor then says so (`onNotice`).
  - Keys while typing (Return, Tab, ⇧Tab, ⌘A, ⇧Return, Esc) and the keys for
    rows (⌘⌥↑ ⌘⌥↓ insert, ⌥⇧↑ ⌥⇧↓ move, ⌘⇧⌫ delete) are entries in
    Milkdown's keymap, the last plugin, above its own for the same keys, so
    an open `@` list has them first. A key for rows is taken anywhere in a
    table, also where it can do nothing: left to the browser, ⌘⇧⌫ deletes the
    cell's text. Keys while cells are selected are a plugin put first
    (`editorStateOptionsCtx`), ahead of prosemirror-tables.
  - Sorting reads a column one way for all of its cells: numbers, dates or
    words (`src/tableSort.ts`, tested by `verify-harness/table-sort.test.mjs`).
  - A line break in a cell is the tag `<br>` in the markdown, and an empty
    cell is empty. Left to Milkdown, every `<br>` is dropped on the way in
    (outside a table it still is), a break in a cell is written as a space
    and an empty cell as `<br />`.
  - A table's colours, its stripes and what a sheet of it keeps in view
    are comments in its cells (`<!-- row: red -->`,
    `<!-- freeze: header -->`), and nowhere else: nothing beside the note,
    nothing kept on a device, and no command of `doklin`.
    `src/tableColour.ts` says what a marker is and what several come to. A
    public page reads with that file itself (`cloud-worker/src/render.ts`),
    and the iPhone's reader says it again (`TableColour.swift`, **change
    both**); `verify-harness/table-colour-fixture.json` holds the three to
    the same answers for the same markdown. A new kind of marker is read by
    all three before any editor writes it, or a reader that does not know
    it shows the comment's source: a public page's worker is a version
    behind until its domain updates it.
  - In the editor a colour is an attribute of what it colours (the table's
    `striped`, a row's `colour`, a cell's `colour`, a header cell's
    `column`), and what is kept in view the table's `frozen`, read out of
    the cells and written back by `src/tableMarkdown.ts`. So whatever makes
    a row or a cell from another gives it that one's attributes, or the
    colour is lost on the way.
  - A tint is a cell's `background-image`, over its ground, which is its
    `background-color`. A rule that sets a cell's `background` in one word
    (a header's, a sheet's, a hover's) takes every tint off it. A column's
    tint is one rule made for its table (`src/tableTints.ts`), never
    something written on each of its cells.
  - A colour chosen is the last word on what it covers (`setColour`): a
    row's or a column's takes its cells' own off, and a column's gives a
    cell its own where a row's colour would lie over it. Cells copied say
    the colours they showed; what is pasted into cells leaves the table's
    colours as they were.
  - `configureTablePaste` is used after `configureNotePaste`: a paste
    while the selection is in a table reaches neither that one nor
    Milkdown's, which cut the table at the caret. Copied cells are a markdown
    table in `text/plain` and a `<table>` in `text/html` (`copiedCells`,
    which the clipboard asks before anything else); one cell is its text.
  - The slash menu stays shut in a table: every entry is a block. Crepe has
    no setting for it, so `keepSlashMenuOutOfTables` wraps the plugin spec
    Crepe registers, found by its name (`CREPE_MENU_SLASH_SPEC`).
  - A sheet (`src/tableSheet.ts`; the app's side `src/sheets.ts`) is the
    note's own editor showing one of its tables, never a second editor or a
    copy, so what is typed there is typed in the note. Its tab is a view of
    the note, not a tab of the document machinery: nothing is loaded,
    watched or saved for it, and the active tab stays the note's.
  - Whether an editor opens sheets is its host's word (`SheetHost.open`,
    null for no), held by no state of the editor. A host that changes it
    (an iPad as a keyboard is attached or taken away,
    `src/ios-editor/sheet.ts`) gives the editor a transaction, or what
    offers a sheet (the table's button, its menu) still shows the old
    answer.
  - A sheet's rules for what is in the editor hang on
    `.ProseMirror.dk-sheet-on`, the plugin's own attribute, there in the
    same change as the sheet. `is-sheet` on `.milkdown` is set by the frame
    a moment later in that change: a rule for the table hung on it lets
    the table be laid out once as the note's, whole.
  - A table is drawn a row at a time, in the note and as a sheet
    (`src/tableFit.ts`): every row is a grid box of its own that the
    browser skips while out of view, and all of them take their columns
    from one list of widths on the table's block. The widths are said,
    never found by laying the table out: a column with a width is that
    wide, one with none as wide as what it holds, measured once a cell.
    Nothing may make the browser lay out the whole table: no `:has()` at
    the pane's or the editor's level (every key slowed down in a big
    table), and no walk with `table.nodeAt` or `forEachCell`, which are
    O(rows²) in a big table; walk the rows.
  - Which rows are drawn is said too (`dk-row-kept`, a decoration;
    `src/tablePane.ts`): the ones within a pane's height of what the pane
    shows. Left to the browser a row is drawn a frame late in WebKit, and
    one that turns out taller than it was taken to be moves the page under
    the reader. No frame draws more new rows than the pane shows (`fill`).
  - A scroll listener only asks for a frame; what it has to do to the page
    it does there. WebKit keeps no place (scroll anchoring) over a layout
    made while a scroll event is handled, a microtask of it included.
  - A place in a note is kept by what is there (`src/panePlace.ts`), never
    as a `scrollTop`: every distance down a note with rows not yet drawn is
    a guess until they are.
  - What lies over a table (the copy of its header row, the shadow where
    more lies sideways) is beside it, in `TABLE_OVER`, never in it. The
    header row itself cannot stick in the note: it is in the table's
    sideways scroller. In a sheet the pane scrolls both ways, so the row
    and the first column can stick themselves, and each does only where
    the table says so (`frozen`): a table that says nothing keeps neither.
    Every rule that sticks one hangs on what says it, `dk-sheet-frozen-header`
    and `dk-sheet-frozen-column` on the table's block and
    `has-frozen-header` and `has-frozen-column` on `.milkdown`, and what is
    measured from the header row or the first column (the open cell cut off
    under it, a place kept, a cell scrolled to) asks `sheetOf().frozen`
    first. Only a sheet freezes: the note, a public page and the iPhone's
    reader draw a table as they did.
  - A row drawn in a sheet is cut off at nothing (`contain: none`). A row
    that is, is painted as a piece of its own, and Chromium then makes a
    layer of every stuck first cell and another of the rest of each row
    after it: a frame of scrolling took three times as long.
  - A sheet shows spare cells past its table (`src/tableSpare.ts`), which
    are nothing in the note: no node, no element of their own. One selected
    is a selection of its own kind (`SpareCell`, as a gap cursor is) that
    stands at the table's end in no cell, so no command, menu or key made
    for a table's cells takes it for one. Only what is typed or pasted
    there makes the table bigger, and never a key that only moves. Only a
    sheet has them: a `SpareCell` anywhere else (the note has the
    selection back that an undo keeps) becomes the table's nearest cell.
  - The table grown under typing is ONE step over the whole table
    (`growToType`), so the text typed next lies inside what it changed and
    one undo takes back both; `grewToType` keeps `stepsPlugin` from closing
    the step between them. Rows and columns added one command at a time
    would be undone one at a time.
  - A sheet's table is bigger than its cells: its rows end in a column for
    the spare ones, and its `tbody` keeps room under the rows
    (`tbody::after`, as tall as the block's `grid-template-rows` says, taken
    by name like the widths). The spare rows the frame draws lie over that
    room, not after the table: a stuck header row stays no further than its
    `tbody` goes. Measure a sheet's cells and rows, never its `table` or
    `tbody`.
  - The bar over a sheet (`SheetBar.tsx`) is the app's, outside the
    editor, and holds nothing of a table: the editor says what its tools
    show (`SheetTools`, `src/sheetTools.ts`, through `SheetHost.tools`
    whenever that changes) and the bar asks for one by its name
    (`EditorHandle.sheetTool`). What a tool shows and does is the menus'
    own list (`src/tableMenus.ts`), as the iPhone's panel is
    (`ios-editor/tableBar.ts`). `enableSheetTools` is used before
    `enableSheets`, which puts its plugin in front of every other.
  - A press on a tool leaves the focus in the editor (its `mousedown` is
    prevented), and ProseMirror prevents every Esc it is given: a layer
    opened from the bar never hears Esc through `useDismiss`. A tool's list
    listens for keys ahead of the editor.
  - A comment is on words, and a sheet cuts a cell to one line. So a cell
    that holds one is marked (`dk-sheet-commented`, a decoration), and the
    comments of the cell that shows all it holds stand beside it
    (`CommentsRail`'s `beside`): a sheet has no rail. One asked for in a
    sheet goes on the words selected in the cell typed in, else on all the
    words of the cell the selection started in (`commentPlace`); a cell
    with no words takes none, since a comment's marker holds its words.
  - What offers a sheet says where it will be (`SheetHost.opens`,
    `sheetOffer`): a tab of its own on the Mac and in a browser, the note's
    place on an iPad. The name and the picture come from there.
  - A read-only view showing a sheet takes keys through `handleDOMEvents`
    (a view that cannot be changed runs no `handleKeyDown`) and the focus
    through `focusSheet` (`tabindex`). An editable one is always given
    `view.focus()`, even when it has the focus: that call also puts the
    page's selection back, which a right-click on selected cells needs.
  - Find looks through what the editor shows: the note, or the sheet's
    table (`scopeOf`, `searchPlugin.ts`). The sheet's plugin is in front of
    every other, so what a transaction left on screen is known when the
    find's state is made.
  - A second view of the same note (a split on one note, a sheet beside
    its note) follows the live editor's document (`follow`, `Editor.tsx`)
    and is asked for no markdown. Made again from the saved text it would
    lose its place and its sheet, and cost a whole parse of the note.
  - `verify-harness/drive-table-cells.mjs` (typing, selecting, the
    clipboard; also in the iPhone's page) and
    `verify-harness/drive-table-tools.mjs` (grips, menus, sorting, the keys
    for rows) hold all of it, in Chromium and with `ENGINE=webkit`;
    `drive-sheet.mjs` the sheet in an editor, with its times at 12,000
    cells, `drive-sheet-app.mjs` the sheet in the app,
    `drive-table-wide.mjs` a wide or long table in the note, and
    `drive-table-touch.mjs` a table in the iPhone's page (a finger's grips,
    the bar's keys, the panel, an iPad's sheet). None runs in CI. `measure-table.mjs` times a big table in the note or as a sheet
    (`SHEET=1`), and with a style rule added (`CSS=`).
- Figure blocks (```` ```mermaid ```` flowcharts in `src/flowchartBlock.ts`,
  ```` ```svg ```` drawings in `src/drawing.ts`): the block is picture *or*
  source, never both, driven by `:focus-within` plus the `.dk-figure-editing`
  class (`src/figureBlock.ts`). A ```` ```mermaid ```` block of any other kind
  is not a figure: it stays a code block over a `.dk-figure-note`, which must
  never match the `:has(.preview .dk-figure)` rules.
- Flowcharts are drawn by `src/flowchart/` (pure: no DOM, nothing async; the
  public pages' module and the iPhone app run it too): Mermaid's flowchart
  syntax in, a scene out (`scene.ts`: rectangles, paths, lines of text), which
  `sceneSvg` writes with nothing a drawing may not hold and the iPhone's
  reader draws natively (`Scene.swift` mirrors it: **change both**). What is
  drawn is what `doklin help drawings` lists; `classDef`, `style`,
  `linkStyle`, `click` and `init` are read and dropped. Every caller names the
  frame it lays out for: 760, or a phone column's own width. A flowchart that
  would be shown under three quarters of its size is laid out again with
  every part that does not fit its room (the whole, or a group laid out by
  itself) turned the other way, and the narrower picture is kept
  (`place.ts`): a row of boxes is a column on a phone, whatever direction the
  source names. Change the renderer and
  `verify-harness/flowchart-fixture.json` together
  (`flowchart.test.mjs --write`, then look at the pictures).
- `dagre-d3-es` is pinned to one exact version, and only its `src/dagre` and
  `src/graphlib` are imported. It is the dagre Mermaid runs, so boxes land
  where other Mermaid renderers put them, and it keeps the boxes of a rank in
  written order (`@dagrejs/dagre` reverses them). An upgrade re-lays out every
  flowchart people wrote. Its `d3` dependency must never reach a bundle.
- A flowchart's words are measured with no page: `src/flowchart/interWidths.ts`
  is written from the bundled Inter by `scripts/inter-widths.mjs` (`--check`
  in CI). Run it when the fonts change.
- Drawings go through `sanitizeDrawing` (`src/drawingSvg.ts`, pure, also run by
  the worker): an element/attribute allowlist re-serialized from its own
  parse, and every `id`/`url(#…)` prefixed per drawing so two drawings never
  share a marker. Colours are `--dg-*` tokens — a contract documents depend
  on: never rename one, only add. The drawing grammar agents follow is
  `doklin help drawings` (`cli/src/help.rs`); `verify-harness/drive-drawing.mjs`
  renders its examples, so change the two together.
- Callouts (`src/callout.ts`; the kinds, meanings and icons in
  `src/calloutTypes.ts`, which the worker, the iPhone and `doklin help
  writing` share): GitHub's `> [!NOTE]` alerts. Only a top-level quote whose
  first line is the marker alone becomes one; anything else stays a quote,
  as GitHub shows it. The stringify handler writes the marker itself — left
  to remark it is text and comes back `\[!NOTE]` — and writes it as it was
  read (case, a blank line after it); a new or re-picked one is uppercase.
  Milkdown has already turned the marker's line ending into a `break` node
  when the transform runs. The title is a node-view widget, never text; a
  click on it sends `dk-callout-pick`, which `CalloutPicker.tsx` answers (the
  iPhone's page has its own). `verify-harness/drive-callouts.mjs` opens and
  saves the help's examples byte for byte, so change the two together.
- The outline (`src/DocOutline.tsx`) reads headings off the document, never
  the DOM (Crepe's block handle sits first among the editor's children), and
  is fixed to the window at the pane's box, measured on the comment rail's
  tick. It sits right, or left while the comments hold the right (their
  column or their markers' lane), or nowhere when neither side has room.
- Milkdown's listener reports a change 200 ms after it and never cancels that
  wait, so it also calls an editor destroyed in the meantime.
  `Editor.tsx` listens to `updated`, checks `editor.status` first and
  serializes there. Subscribing to `markdownUpdated` has Milkdown serialize
  on that wait instead, and writing a paragraph asks for the view, which
  throws once the editor is gone.
- Sidebar and tab drags are pointer-based: Tauri intercepts HTML5 drag.
- Zoom (`⌘+`/`⌘-`/`⌘0`) scales the markdown editor through `--doc-zoom` and
  the html rendition through its frame's bridge; app chrome never scales.
- **Keys pressed in the html rendition stop at its frame**: the window's
  key handlers never see them. The bridge matches the app's shortcuts as
  they do (`appShortcut`, `htmlBridge.ts`: change both) and passes them out
  by name (`APP_SHORTCUTS`, `src/keys.ts`); both paths run `runShortcut`.
  The page keeps `⌘F`, `⌘S`, `⌘⌫`, `⌘C`/`⌘X`/`⌘V` and `⌘Z`.
- **A page can fake any shortcut it passes**: its own scripts post whatever
  the bridge can. So only a shortcut that is harmless when faked goes in
  `APP_SHORTCUTS`, and the app takes one only while the frame holds focus.

## Custom views in the editor (`src/viewSections.ts`, `src/viewDraw.ts`, `src/viewIslands.ts`, `src/noteHead.ts`)

The format and the structure a view sees are in `views.md`.

- `<!-- part: name -->` above a block is read in every note, on the Mac, in
  a browser and on the iPhone's page, into a `dk_part` node around the
  block; `partOfComment` (`src/viewSelector.ts`) decides which comment
  names a block, for the editor and the fit check alike. Of two in a row
  the second names the block and the first stays an html block. The
  comment is written back as it was read (its spacing, a blank line after
  it or none). A `dk_part` is a real box, never `display: contents`:
  Crepe's block handle takes a first child's parent for the block.
- Only a note whose view is shown, and reads, is folded (`dk_lead`,
  `dk_section` holding its heading and a `dk_body`); a part above a heading
  becomes its section's. Folding and lifting are wrap and lift steps out of
  the history; the fold's one `appendTransaction` refolds only after a step
  that changes blocks, never after typing. Folded or flat, the Markdown is
  the same, byte for byte: a section writes the `dk_part` its heading had
  in the flat note, so a note kept as written stays so while its view is
  shown.
- Code that goes through a note's blocks uses `eachNoteBlock` (through
  sections and parts), and a depth check uses `noteDepth`: the outline, the
  sheet's heading lookup, the iPhone page's block index, callouts. Never
  `doc.forEach` or `depth === 1` for "a block of the note".
- Enter in a section's heading, Backspace at the start of a body, Delete at
  the end of a block before a fold's edge, and either across a fold run
  their base chain on the flat note, then apply one `ReplaceStep` over the
  difference (`findDiffStart`/`findDiffEnd`): undo then takes the steps it
  takes in a plain note. Never run Milkdown's keymap on a flat state: its
  commands act on the live view (`commands.call`).
- Milkdown writes an empty paragraph as `<br />` unless it is the
  document's last child; `configureSections` writes it empty when it is the
  note's last block. Override `paragraphSchema` with `ctx.update`, never
  `extendSchema`: that registers paragraph again after heading, and Enter
  then makes headings. The trailing paragraph asks the note's last block,
  not the document's last child.
- `viewSections` is used after every other Markdown reader: remark's
  transforms run in the order they are used, and a part wraps blocks the
  others made (callouts, drive embeds).
- **The title and the tags are in every note's editor** (`src/noteHead.ts`),
  viewed or plain, so a view styles them as the rest. They are two elements
  the host owns (`noteHeadSlots`, one pair per pane side), put in at
  position 0 as raw widgets, sides -3 and -2: a positive side would let a gap
  cursor stand above the title, and text put in at 0 would go above them.
  `stopEvent` and `ignoreSelection` keep the editor out of them, and
  `tabIndex = -1` keeps a press in their blank space off the editor's root
  (Enter would act on a hidden selection). App renders `DocTitle` and
  `TagsRow` into them through portals.
- **A head is in one editor at a time.** `showHead` takes it from the
  editor that holds it before putting it in another: an editor being
  replaced lives on, unmounted later than the next one is made, and two
  editors redrawing the same elements take them from each other on every
  update, without end. An editor lets its head go when it unmounts, and a
  head is put in only by the editor its `Editor` made last.
- **Crepe's theme reaches the head**: `.milkdown button` takes away a
  button's border and ground, `.milkdown :focus-visible` its outline, and
  the editor's text settings (`white-space: pre-wrap` and the like) are
  inherited. App.css puts each back for the head, by a selector that
  outweighs Crepe's; check a change there with the computed styles of the
  head's elements against the same elements outside an editor. A selection
  there takes the note's colour.
- Crepe's caret (`.prosemirror-virtual-cursor`) is a widget at position 0,
  among the head. The editor's form of a view's selectors
  (`src/viewEditorCss.ts`) counts no widget among a block's siblings, and
  its `+` steps over up to two.
- **Drawing** (`src/viewDraw.ts`, on top of the fold): a part's name goes on
  its block as a class by a node decoration, tabs and toggles keep which is
  shown in the plugin's state, out of the history. What shows follows the
  caret, a find's hit and a comment made active (its card picked). When what
  shows changes with no edit, the plugin tells the editor (`onMoved`), and
  the comment cards are placed again: the editor's root keeps its size
  then, so no resize says so. A comment whose words are hidden has its card
  by the nearest thing holding them that shows (the tab's label, the
  section's heading).
- **Islands** (`src/viewIslands.ts`, rules in `views.md`, *Islands*) are
  widgets the drawing makes, keyed by the island's own text, so redrawing
  keeps their frames; a frame moved in the DOM loads again. One registry
  per editor holds the frames, listens for their messages (by
  `event.source`), and feeds each when its block's node or the theme
  changed, at most every 100 ms; it goes with the drawing plugin's view.
  `Editor`'s `islandPage` is `Backend.islandPage`. A widget at the
  editor's root is taken out of the view's layout (`position: absolute`)
  unless it is an island's box.
- **The view switch** (`src/NoteViewSwitch.tsx`, at the right of the tab
  bar and in a split pane's header) is for a note with a view only. Shown
  or plain is per note on each device, never synced (`src/viewChoice.ts`,
  `doklin:notes-shown-plain`). Its dot is `fitOf` over the note as it
  stands; its words and the prompts it copies are in `src/viewWords.ts`,
  which the iPhone mirrors. App keeps each open note's view text and reads
  it again on a `view` change.

## Where comment cards stand (`src/commentsRoom.ts`)

- **The cards stand beside a document only while its pane leaves the text a
  width that reads**: the column (`--comments-gutter`), the side padding
  and 60% of the zoomed measure (`cardsBeside`). A narrower pane (half a
  window, a small one) gives them a lane at its edge instead
  (`--comments-lane`): a marker per thread, the text in the column it has
  with no comments, and the open thread's card over the text under its
  marker (`CommentsRail`'s `over`). A note and an html page go by the one
  rule; a sheet's cards stand beside its cell whatever the width.
- The answer is the pane's measured width (its scrollbar included, so a
  scrollbar the change brings or takes cannot turn it back) and the zoom,
  asked again as either changes, never as anything is typed. Not a
  container query: that has WebKit style the whole note again on every
  resize (`tablePane.ts`). The pane's classes are set in the same frame
  (`placeCards`, `placeHtmlCards`), so the text is never a frame squeezed;
  the cards follow when React next renders, and till then cards drawn for
  the other place are hidden (App.css).
- **Nothing in a ResizeObserver's callback has React render (`flushSync`)**:
  it renders every update the app has waiting (a split's divider one step
  further), and a box that changes size mid-answer, at or above the depth
  the page just answered, cannot be delivered that round: the page reports
  a ResizeObserver loop error. Likewise every observer stops watching a
  node as it leaves the page (`CommentsRail`'s one ref per card): a node
  that left and is still watched reports 0×0.
- The lane is outside the note's room, as the column is: a wide table stops
  short of it.
- The card over a document is a layer (`useDismiss`): its close button, Esc
  and a press outside put it away, after the box being written in has
  blurred (an edit is kept, an empty draft dropped). A press in the
  document is its own (`own`, the trigger): its words open and close
  cards themselves. With the caret in the note ProseMirror takes every
  Esc, so the editor answers it (`criticEscapePlugin`).

## Comments on an html page (`HtmlView.tsx`, `htmlBridge.ts`)

- **The script leaves the page as it found it.** It sets no attribute and
  adds no element: words are tinted through `CSS.highlights`, its rules are
  an adopted sheet, and its own `<script>` is gone before the page's run.
  Everything a person presses (cards, a part's marker, the Comment button,
  the picking bar) is drawn by the app outside the frame. Document zoom on
  `<body>` is the one thing it writes.
- **Comments sit beside the page**, in the same cards and stacking a note
  uses (`CommentsRail`). The frame's box gives the column `--comments-gutter`
  (or, in a pane with no room for it, the markers' lane: above) only while
  comments are shown and the page has a thread, so the first thread
  reflows the page: a draft card takes its place from the script's next
  `layout`, never from the click. Beside the lane a part has no marker at
  its corner: its lane marker outlines it.
- The script says where a thread is **on the page**, not on screen, and the
  page's scroll apart (`scroll`); the app moves its layers by a transform as
  each scroll arrives. Every box goes through the script's one `box`, which
  carries the zoom correction; a range's rects too.
- **The page is all that scrolls**, and the cards follow it. The wheel over
  the column scrolls the page; when the browser scrolls the column itself
  to show something in a card (the caret, a control the Tab key lands on),
  the view hands that move to the page (`scroll-by`) and puts the column
  back, or every card would sit that far from its place. Nothing scrolls
  past the page's end, so the rail keeps a card above it (`floor`, from the
  script's `pageHeight`).
- Outside picking, the page's clicks are its own. Picking (`C`) pauses the
  page's presses, links and selection, and a click anywhere in a part picks
  it. A part is a box of its own with words, an id, or a picture's name; one
  with none of them is not offered, because nothing could find it again.
- Keys pressed inside the frame never reach the app, so the script passes
  out `C`, `⇧C`, `⌘⌥M` and Esc (`key`) beside the app's shortcuts (above),
  and the app takes one only while the frame holds focus. Nothing else
  crosses.
- What arrives from the frame is positions and quoted words, checked and cut
  to an anchor's limits (`anchorFromFrame`) before it is saved: the sidecar
  is synced to every device.
- Without `CSS.highlights` (Safari before 17.2) no words are tinted; the app
  outlines them while their card is open (`painted`).
- How a thread finds its place, and what the worker and the iPhone answer
  from the file: [cloud-people-agents.md](cloud-people-agents.md), *Comments*.

## Popups

- Every modal, panel, popover and menu closes through `useDismiss`
  (`src/dismiss.ts`) — never a keydown or outside-click listener of its own.
  Only the top layer answers an Esc or a press outside; every layer but a
  menu also has a close button.
- A control inside a layer that takes Esc for itself (an inline rename, a
  find field) calls `preventDefault`, and the layer stays.
- A layer whose trigger toggles it passes an element that contains the
  trigger, or the press on the trigger closes it and the click reopens it.
  A press in a sandboxed frame (`pressedOutside`) is the layer's own when
  its trigger holds the frame.

## Themes

- Every palette, the type scale, radii and motion live in
  `src/styles/tokens.css`; components carry no theme literals (code blocks use
  `--code-*` tokens via `src/codeTheme.ts`).
- The worker imports `tokens.css` for public pages and reads it by selector
  (`cloud-worker/src/theme.ts`): keep it a flat list of rules with the
  `:root`, `:root, [data-theme="light"]` and `[data-theme="dark"]` blocks, or
  the worker tests fail.
- Appearance is the theme and Full width, both per app. The document's faces
  (serif `--font-heading`, sans `--font-text`) are fixed tokens, not reader
  choices. Its 680px `--doc-measure` is the column's cap: Full width
  (`data-full-width` on `<html>`) lifts it and keeps the side padding, and
  anything sized to the column (a drawing) holds to the measure instead of
  the pane. Public pages always use the column. Heading sizes are fixed px ×
  zoom.
- Bundled fonts (Inter, Literata, Roboto Mono, OFL) are named in
  `src/styles/fonts.css`; the worker imports each file by name
  (`cloud-worker/src/theme.ts`) — change both.
- Code block placeholders must match the mounted editor's height exactly
  (App.css "Code block placeholder parity"); the tools row floats out of flow.
- `localStorage` keys: `doklin:theme`, `doklin:full-width`.
