# Links between documents, phase 2 — the plan (not built)

What comes after the links between documents that shipped in v0.1.136. Only
what is marked **decided** was agreed with the user; everything else is a
question for a design pass with the user, which comes before any building.
Delete this file once the pieces are built, and put what outlives it into the
docs the way every other rule is kept.

People and dates in `@` are built: [`architecture.md`](architecture.md)
*Mentions*. So are backlinks (*Linked from*):
[`architecture.md`](architecture.md) *Linked from*, and which notes link to
a document in [`cloud.md`](cloud.md) *Links*.

## What phase 1 built (v0.1.136, worker 29, D1 schema 11)

- **A link is a plain relative markdown link:** `[launch-plan](../GTM/launch-plan.md)`.
  The note's sidecar `<stem>.meta.jsonl` holds the file id of each link
  as a record: `{"t":"link","id":<destination as written>,"file":<fid>}`.
  People and agents never see a sidecar or an id.
- **The rules are in `src/docLinks.ts`:** `linkKey`, `resolveLink`, `shownWords`,
  and `linksToSave` with its rules 1–4.
  - The iPhone ports them in `ios/DoklinKit/Sources/DoklinKit/Markdown/Links.swift`,
    held to them by `verify-harness/links-fixture.json`.
  - A record whose id is gone greys the link out. It never falls back to the link's path.
- **The editor:**
  - `src/linkMark.ts`: a link's `doklin` attribute and the greying;
  - `src/mentionMenu.ts`: the `@` list of documents, with a warning before
    picking one in a narrower section (`pickNotice`).
- **Following:** a click goes there in the same tab, ⌘-click opens a new tab, and each tab has Back and Forward.
- **Ids that last:** a file keeps its id when it moves to another section, on a
  Mac and through the worker.
- **The worker:**
  - `cloud-worker/src/noteLinks.ts`: `linksIn`, the links in a note's markdown;
  - `agentLinks.ts`: agents' reads and writes;
  - `search.ts`: the D1 `links` table, filled by search's catch-up (`targetsOf`, `linkersOf`).
- **The CLI:** `doklin links <doc> [--from|--to]`.
- **On the live domain:** the `links` index is filled, and the notes synced to
  the user's Mac were given their records by a one-time migration.

**Known gaps:**
- **Version previews:** a link in one (`src/VersionPreview.tsx`) isn't followed.
- **Old apps:** a move across sections on an app older than v0.1.136 gives the
  file a new id, so new apps grey the links to it.
- **Links to a note's html version** (`framework.html` beside `framework.md`):
  the app treats the html file as part of the note, so a save gives such a
  link no record. It counts as a link to the note all the same (**decided**),
  found by its path: on a device (`engine/src/links.rs`) and in the worker's
  `links` index alike.

## Decisions that bind phase 2

- **Decided: `@` is only the editor's way to pick a document.** It is never stored in a
  note's text, so agents learn one kind of link, not two. A person's mention is
  the one `@` a note keeps.
- **Decided: the note's text decides which links there are.** A sidecar only adds ids,
  and only Doklin writes notes.
- **Decided: writing back never reveals (rule 4).** A save never puts the new name
  or folder of a document in My files or in something shared into notes that people
  who cannot open it read.
- **Decided: no legacy code.** No compatibility layers or fallback chains; the one
  exception is a commented one-time migration of stored data.
- **The worker version:** `WORKER_VERSION` moves once per release, from main's number.
- **Mirrored contracts:** a contract kept in two places (TS ⇄ Rust ⇄ Swift) says
  "change both" on each side; change all of them.

## The pieces

### 1. Rewriting links on rename and move

The device that renames or moves a file rewrites the links to it in the notes
it holds, as Obsidian's "update internal links" does. Stored text then stays
current, not just what people and agents are shown.

- **Decided: the mover re-saves each note that links to what moved**, through
  the save's own rule (`linksToSave`, `src/docLinks.ts`), so rule 4 holds by
  construction: the rewrite never reveals the new name or folder of a
  document in My files or in something shared.
- **Decided: the worker rewrites too**, for a browser's move and an agent's
  alike (`moveWithin`, `moveAcross`, `cloud-worker/src/changes.ts`: they are
  one code path). `doklin mv --dry-run` says how many notes it would change.
- **Decided: a note another device holds a lease on is skipped.** Its links
  still resolve by record, and the next save of it writes them current.
- **Decided: each rewritten note is a version of its own in history**, and one
  move by the worker rewrites no more than a set number of notes.
- **Which notes link to what moved** is already answered: `cloud_linkers` on a
  device (`engine/src/links.rs`), `linkersOf` in the worker.
- **Notes this device doesn't hold:** sections the mover isn't in keep stale
  text; their links still resolve by record.

### 2. `[[`

Opens the `@` list, with a "New note “…”" choice in it.

- **Open questions:**
  - **Where the new note goes:** its folder, or Library.
  - **What it lists:** documents only, or people and dates too, as `@` does.

### 3. iPhone: long-press a link to preview it

A context-menu preview of the linked note.

## Order

Rewriting is next (**decided**). `[[` and the iPhone's preview were not asked
for yet.
