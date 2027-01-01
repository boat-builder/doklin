# Versioning

Two stores. **The domain** keeps what each note said, with who wrote it, whoever wrote over it: a person in any app, an agent (*A note's versions*). **A device** keeps snapshots of each open folder, mirrored to the bucket when connected: the whole folder's history, and a note's where no domain is or none was asked yet. A note's history is one list of both (*The one list*).

Code: the domain's `cloud-worker/src/versionKeeping.ts`, `noteVersions.ts`, `history.ts`, `agentVersions.ts`, asked by `engine/src/cloud/kept.rs`; a device's `engine/src/versions/`, mirror `engine/src/cloud/versions.rs`, worker `cloud-worker/src/versions.ts`. Sync: docs/cloud.md. Inspect a local store: `scripts/versions.sh [-w] <folder>`.

## A note's versions (the domain)

- **A version is what a note said, under the revision it had while it said it**: the number `if-rev` takes and every read says. Not consecutive: a rename is a revision, and so is every save between two versions. One is named by its section and its revision (`rev` alone in the CLI, whose list is one note's).
- A row of `note_versions` names copies the bucket had already (`blobs/<fid>/<hash>`): the note's, its sidecar's and its view's then. Nothing is stored twice. The sweep leaves a copy while a row names it.
- **Kept in the batch of the change that writes something else over the note** (`keepStatements`, from `changeStatements`), so no writer can skip it and a version is never there without the change. What was there is kept when somebody else writes over it, when it had stood `STOOD_MS` (2 min), when the last one kept is `EVERY_MS` (10 min) old, when the new text is much shorter, or when either side is a text the note had before. Otherwise it was a pause in typing.
- **Nothing says of a change that it is a restore.** One that says what an earlier version said, with something else between, is *Restored from* that one in a list (`from`), whoever did it and with what. A restore is a write like any other: what it replaces is kept first, and taking it back is another.
- They thin out with age (`SLOT`): an hour, every one; two days, the last each person wrote in every 10 min; 30 days, in every hour; a year, every day; then every week. A named one stays. Done to a note as a version of it is kept, never in the sweep. A section's cloud horizon (*Retention*, below) takes older ones in the daily sweep, and so does a note no list has any more.
- A note's versions stay in the section they were kept in. Its history is read across the sections the reader can open: whoever it is shared with reads it from when it was shared, whoever shared it reads all of it.
- Markdown notes only. An HTML document's history is a device's snapshots; a Drive file's versions are the Drive's own ([drive.md](drive.md)).
- **Putting one back** brings the words, the records of the sidecar then beside what the sidecar holds now (`withRecordsOf`), and the view then where it had one. A device does it to its own file and syncs it (below); the worker does it for a browser (`POST /api/web/restore`) and an agent (`doklin revert`, `POST /api/agent/versions`), and both hold it to the revision read. An agent is told to read a version before it puts it back, and reads it with `doklin read --version <n>`.

## The one list

- `versions_history` is the domain's versions, and what snapshots add to them (`one_list.rs`): everything from before the domain kept any, and what was written here while it could not be reached. A snapshot nearer to a domain version than that one's slot, or that says the same, adds nothing. `here: true` asks no domain: the rail shows that at once if the domain takes over 600 ms.
- The first row is the document as it is now (`current`), in every list. It is who last changed it, and never a version to restore.
- Who made a version is the domain's word (`by`, a person's or an agent's id, named by the directory). A snapshot knows only which device took it (`device`): it says "On <device>", never a person.
- The domain not answering (10 s) is `partial`, said in the list, never an empty list.
- A surface hands a version back as it came (`VersionAt`: `{ts, hash, path, kept}`), to read, name or restore it. `kept` says where the domain has it; without one it is looked for in the local store, the mirror, then the store the section was shared from.
- A name on a domain version is everybody's; on a snapshot, this device's.
- A browser has the domain's versions alone (`src/web/history.ts`).

## How it is shown, on every app

- **The way in is who last changed the note**: in the Mac's and the browser's top bar (`EditedChip`), under the title on an iPhone. Also the note's own menu everywhere, and the Mac's File menu (⌥⇧⌘H: ⌥⌘H is macOS's Hide Others). Nothing of it stands over the text.
- An old version opens in the note's place, with what putting it back would change marked in it: green comes back, red and struck goes away. One document woven of both texts, by blocks, items and rows, then words (`versionChanges.ts`). It is read-only: an old version can't be saved over the note. `flushPendingAutosave` first.
- Restore asks nothing, since nothing is lost: it says what it did and offers *Undo*, which restores `RestoreOutcome.replaced`. *Make a copy* puts the old text in a note beside this one.

## Rules

- Only `retain::sweep` deletes from a local store, by the ladder; besides it, only `stores::forget` (whole store, user-asked, refused while its folder is open) and `cloud-cache/` pruning. File deletes, restores, disconnect and wipe never do. Bucket `versions/`: only the cloud sweep and a wipe.
- Stores live in `<app_data>/versions/`, never in a workspace.
- In a connected workspace each section — Library, My files, every share — has a store and a versioner of its own, mirrored to its section's own `versions/` (Library's to the bucket's root `versions/`), which only its people read. The workspace's root has none (`cloud::keeps_own_versions`), so a stray at the root has no history. **A section's store is keyed by its section** (`section_key`: `<wsId>-<space id | library>`), not by its folder's path: a share moves, and a shared document has no folder of its own. Where each section is, and what of that folder it is, is the engine's to say (`SectionTable`, published by `set_reaches`): a store walks by its section's reach, so what is shared from inside a section is never in that section's snapshots from then on — otherwise it would reach people who cannot open it. A shared document's store is called by the document (`Store::display`: its path without an extension), and that is its `root` in every versions command.
- A folder not moved into the Library layout yet (marker without `layout`) keeps its old store at its root. The move renames that store to Library's key and sets its index's `root` (`cloud::layout`, step 6): every snapshot path, local and mirrored, is already relative to Library. While the move runs nothing versions the root.
- **A share's store starts when it is shared.** What its files were before is in the store of the section it was shared from, which the people it is shared with cannot reach — there is nothing to filter. Whoever can open a share reads all of its history, people added later included. For somebody whose device has the store it came from, a document's snapshots read on into that one (`walk_of`, `carry_on`; the parent's `mounts[id].was` is where it was), and a version held only there is read and restored from there (`then_of`). For anyone else it starts at the share.
- What was shared from inside a section is not deleted from it: its *Recently deleted*, a snapshot's diff and a snapshot's restore leave out what the section's reach no longer holds (`snapshot_at`, `workspace::deleted`). The app's *Recently deleted* for a section lists each shared folder inside it from that folder's own store, each file restored in its own, and the deleted shares this person can restore, which the domain keeps ([cloud-people-agents.md](cloud-people-agents.md) *Spaces*).
- A share that leaves this device takes its store with it (`forget_store`), and a workspace's copy taken off a device takes every section's (`delete_copy`).
- The versioner is independent of the cloud engine: own watcher plus `edits::touched`, own `scan_local`, path-keyed snapshots (no sync file ids); works with no cloud.
- **A move is written down, never inferred from a deletion** (`versions/moves.rs`). Snapshots are keyed by path, so the index keeps a log beside them (`moves`): each `{after, from, to}` says the newest snapshot when it was made — it and every older one hold what moved at `from`. Told by `Core::moved` (the app's every rename and move: the Mac's `move_path`, the iPhone's `moved` command) and by sync (`EngineConfig::moved`: a rename it applies in `apply_file`, a file `relocate` takes to another section) through `VersionBus::moved`, to the store the move left (`to` null when it went to another store's folder or none: not deleted from here); a move nobody told of (the Finder, a shell) the capture finds by Git's rule against the last capture (`by_content`: one gone, one new, same bytes). A new move on either app or in sync must tell it too. In the index and not the snapshots, so thinning loses no move; kept while *Recently deleted* reads back to it (`keep_recent`).
- **A document's snapshots are followed back through the same log** (`history.rs`, `moves::was_at`): under the name and in the folder it had at each, so a rename and an edit between two captures lose nothing.
- *Recently deleted* reads each snapshot's paths through the moves made after it (`moves::now_of`): what was renamed or moved is not listed, and what was deleted after it moved is listed — and restored — under the name and in the folder it had last, once.
- Write order: blobs → snapshot → index (`write_atomic`). Sweep order: index → snapshots → blobs. A crash leaves orphans, never a row missing bytes.
- A restore is one Rust command (`versions_restore_file`, `versions_restore_snapshot`): capture `pre-restore`, write through the app's write path, capture `restore` with `restoredFrom`. Never a capture plus `write_file` from the frontend: the cadence can land between them. Undo is another restore (of `replaced`, or `preRestoreTs` + same paths). History never branches.
- A document put back brings its sidecar's records as they were with that version, written before the text and beside what the sidecar holds now (`Then`, `with_records_of` ⇄ `withRecordsOf` in `src/metaFile.ts`, **change both**), and a note its view then, where it had one: one it had none of keeps the view it has. Recently Deleted lists a document's files as one row and restores them together, the sidecar and the view first, under one name (`deletedDocuments`, `src/RecentlyDeleted.tsx` ⇄ `DeletedDocument.group` on the iPhone, **change both**).
- A snapshot restore checks every blob first, writes via `Host::write_file` (the app's own write path: `write_workspace_bytes` on the Mac; never through `String`), and trashes via `workspace::trash_or_remove` plus `Core::touched`.
- The engine only reads a local store (it writes only `cloud-cache/`). Bucket `versions/` never references sync `blobs/<fid>/`; `gc_blobs` knows nothing of snapshots.
- A snapshot's `by` is the device that took it (`cloud::device_name`), not the author.
- Sync takes no snapshot before it writes over a note: the words it replaces were the domain's, which keeps them.

## Capture and retention (a device's store)

- `interval`: at most one per `CAPTURE_MIN_INTERVAL` (10 min) of activity. `closing`: `SESSION_IDLE` (2 min) after the last edit. Automatic capture is wall-clock bounded, whatever the filesystem does.
- Forced: `seed` (empty index), `closing` when a folder's last window closes and at quit (`flush_all_blocking` in the `RunEvent::ExitRequested | Exit` arm; a Dock Quit skips `begin_quit_flush`), `manual` (pinned; unchanged → pins the newest row), `pre-restore`, `restore`.
- Same digest as the newest row → nothing written.
- Ladder (UTC buckets, last in each): under 1 h all, under 24 h hourly, under 30 d daily, under 365 d per ISO week, then monthly. Newest and pinned always survive; the rest past the horizon goes.
- Local horizon: `index.json` `horizonDays`, else `settings.json` (`DEFAULT_HORIZON_DAYS` 90). Cloud horizon: cloud index `horizonDays`, default null (forever).

| Constant | Value | File |
| --- | --- | --- |
| `GC_GRACE` / `SWEEP_EVERY` | 1 h (blob mtime) / 6 h | `versions/retain.rs` |
| `DELETED_WINDOW_MS` | 30 d behind newest snapshot | `versions/workspace.rs` |
| `MIRROR_EVERY` / `CLOUD_SWEEP_EVERY_MS` / `CLOUD_GC_GRACE_MS` | 1 h / 24 h / 1 h | `cloud/versions.rs` |
| `MAX_SYNC_ENTRIES` | over → `too-large`, no snapshot | `cloud/scan.rs` |

## Local store

```
<app_data>/versions/
  settings.json               {version, enabled, horizonDays}
  <key>/                      "r-" + first 16 hex of sha256(canonical root, as `paths::stored` writes it)
    index.json                {version, root, createdMs, lastCaptureMs, lastSweepMs, horizonDays?, snapshots[], moves[]?}
    snapshots/<ts13>.json.gz  {version, ts, reason, restoredFrom, by, files: {path: {h, s, m}}}
    blobs/<hh>/<sha256>.gz
    cloud-cache/<id>.json.gz  mirrored snapshots; a droppable cache
```

- Row: `{ts, reason, files, bytes, digest, pinned, label, restoredFrom}`. `ts` is unique (collision → last + 1). `digest` = sha256 over `<path>\0<h>\n` in path order.
- Move: `{after, from, to}`, store-relative, a file or a folder (it takes what is in it); `to` null = out of this store. In the order they were made; absent when there are none.
- `h` = full sha256 (sync `hash16` is its first 16 chars). `s`/`m` are the stat cache.
- `horizonDays` has three states: absent = settings default, `null` = forever, a number = days (`Option<Option<u32>>`, `chosen_horizon`).
- Reasons live in `store.rs`, `src/versions.ts` (`snapshotReasonWord`), the worker's `REASONS` and the iPhone's `HistoryWords.reason`; change all four (the worker 400s an unknown one).
- `scripts/versions.sh` duplicates the key derivation. A moved folder starts a new store — except the move into Library, which re-keys it.
- Under `Setup::anchor` (iOS, where the app's folder gets a new path on an update) the key and the index's `root` are relative to it (`engine/src/paths.rs`), so a store survives the move.

## Cloud store

```
versions/index.json                           {version, horizonDays, snapshots: [row + id, device]}
versions/snapshots/<ts13>-<deviceId>.json.gz  create-only, local gzip bytes
versions/blobs/<sha256>                       create-only, local gzip bytes
```

- The index is CAS: GET answers `x-versions-etag`; PUT needs `x-base-etag` (`"*"` creates; 428 without one, 412 on a lost race). Local bookkeeping stays local. `device` is the device id.
- Mirror (after a changed cycle, and every `MIRROR_EVERY`), per local row the index lacks, oldest first: skip if the nearest older cloud row has the same digest (unless pinned) or the cloud ladder would drop it (`ladder_keeps`; else upload and sweep loop); else PUT blobs that neither this pass sent nor this device's own indexed snapshots reference (`named_blobs`), the snapshot, then CAS the index. Never skip a blob on a persisted "already uploaded" set: any device's sweep deletes a blob once nothing indexed references it, and the uploader, still holding it locally, never hears.
- Sweep: daily per device (`last_cloud_sweep_ms`). Index CAS, then dropped snapshots, then unreferenced blobs older than `CLOUD_GC_GRACE_MS` (none at all if any retained snapshot can't be read — it may name any blob; the sweep still counts as done, since an error would re-page the listing every pass), then a create-only PUT of every referenced blob the listing lacks that the local store holds. Deletes sit outside the CAS, so a sweep can still collect an old blob another device re-references mid-sweep (a create-only PUT does not refresh its age); this repair is what closes that, within a day.
- A document's snapshots are local and cloud rows walked as one set (`history::retained_set`; same ts and digest = one row, local wins).

## Contracts (change both sides)

- `versions/{status,history,workspace,stores}.rs` + commands in `versions/mod.rs` ⇄ `src/versions.ts` (types) and `Versions` in `src/backend.ts` (the commands, answered by `src/mac/backend.ts`) ⇄ the iPhone's `Payloads.swift` (status, history, workspace)
- `NoteHistory`, `NoteVersion` in `cloud-worker/src/wire.ts` ⇄ `cloud/kept.rs`; `Kept` in `kept.rs` ⇄ `src/versions.ts` ⇄ `Payloads.swift`
- `STOOD_MS` and `SLOT` in `cloud-worker/src/versionKeeping.ts` ⇄ `one_list.rs`
- What a history says: `src/historyWords.ts` ⇄ the iPhone's `HistoryWords.swift`
- What a restore would change, and how it is marked: `src/versionChanges.ts` ⇄ the iPhone's `VersionChanges.swift`; its colours `--back-tint`, `--gone-tint` in `App.css` ⇄ `Theme.swift`
- `cloud/versions.rs` ⇄ `cloud-worker/src/versions.ts` and `layout.ts`
- `VersionsMirror` in `cloud/status.rs` ⇄ `src/cloud.ts`
