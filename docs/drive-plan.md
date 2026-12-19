# The Drive — the plan (not built)

Not built. This file is the contract every phase of the Drive builds against: a
change to a route, a shape, a table, a limit or a sentence is made here first,
in the phase that needs it. Delete it once the Drive is built; its lasting
rules move to `cloud-worker/README.md`, `cloud.md`, `cloud-people-agents.md`,
`architecture.md` and `ios.md` (phase 20).

The Drive is built in 20 phases, stacked and never merged until the last, and
ships as one release (*Phases*, at the end).

## What people get

- **A place for files that are not documents**, beside the documents and never
  inside them: exported assets people share (SVG, PNG, PDF, MP4, GIF, WebP,
  MOV, WebM) and any other file, which is stored and shown by an icon.
- **Online only.** Nothing syncs and nothing merges. A file is uploaded, and
  downloaded when it is opened.
- **The documents' sections are its top level**: Library (everyone), each
  private library (its people and their agents), My files (the person and
  their agents). Each section's Drive has its own folders, apart from that
  section's document folders. A Drive folder or a single Drive file can be
  shared with people as a document can; it shows in *Shared with me* in
  their Drive (*Sharing a folder or a file*).
- **Every upload is a new version, and every version is kept.** A person is
  asked only when their upload would bury a version they have not seen
  (*Replacing a file*).
- **Deleted files sit in Recently deleted** for `DELETED_KEPT_MS` (30 days),
  as a deleted share does, then the daily sweep removes them.
- **Where it shows**: a switch at the top of the sidebar on the Mac and in a
  browser; a fifth tab, Drive, on the iPhone and iPad; `doklin drive …` in the
  CLI. The Drive is never a row of the document tree.
- **Thumbnails and a viewer, links, comments, then search and tags** come in
  that order (*Phases*).

## Rules

1. **Nothing of the Drive enters the documents' file list or the poll.** The
   `files` table, `GET|POST /api/files`, the poll and the engine's sync cycle
   never name a Drive file. Text sync works with D1's `drive_` tables empty,
   and the Drive is unavailable while D1 is down.
2. **Every Drive route sits behind the documents' gate** (`openSpace`,
   `OPEN_CTE`, `spaces.ts`): a section the caller cannot open, a file that is
   not there and an id that never was are one `404 {"error":"not found"}`. The
   apps hand it to the UI as a refusal with the code `gone` and one sentence
   (engine `GONE` ⇄ `src/driveWords.ts`); a Drive tab whose place is gone
   opens Library and says so. An agent reaches what its person reaches; a workspace agent Library and the
   private libraries it is on.
3. **Bytes go through the Worker**, never on a signed R2 link: no domain holds
   an R2 key. Every route streams, never reads a body whole, makes ≤ 50 bucket
   calls and costs what it touches (`cloud-worker/README.md`, *File list*);
   the worker's tests check each Drive query's plan.
4. **The Worker never hashes file bytes.** The uploader sends the SHA-256;
   the Worker stores it and whoever downloads checks it.
5. **Only the Worker makes thumbnails**, once per version, after the upload
   has landed. An upload never fails because of its thumbnail.
6. **Only the purge of a file deleted `DELETED_KEPT_MS` ago, the erasing of a
   section and the wipe remove a version.** One function removes stored
   bytes (`removeStored`, `driveSweep.ts`); the purge checks each version's
   own `at` as well and leaves a file with one younger than 30 days.
7. **No feature switch.** `WORKER_VERSION` is the only thing read off a
   worker. An app built with the Drive on a domain whose worker is behind
   shows the update badge it already shows, and its Drive view says "Update
   this workspace's worker to use the Drive." in place of asking a route that
   is not there. `doklin drive` on such a domain is exit `7`.
8. **Clients keep no copy of a limit, of the file-type table or of a refusal's
   words.** Limits come in `limits`, a file's kind and viewer in its row, and
   a sentence in the answer's `error`.
9. **A listing is read when it is shown**: on opening a folder, on a refresh
   the person asks for, and after a change this client made. No timer and
   nothing in the poll. Drive transfers count as bulk requests (`pace.rs`):
   while bulk waits, uploads wait, and a download is refused with a sentence.
10. **No stand-in for a later phase.** The Drive ships as one release, so a
    screen is built once, in the form its design shows. A phase never builds
    a temporary version of what a later phase delivers (an icon where a
    thumbnail will be, a download where the viewer will be); it leaves that
    part out, or the phases are ordered so it is there.

## Ids and names

| Thing | Id | Minted by |
| --- | --- | --- |
| A Drive file | `d-` + 12 hex | the Worker, when its first upload starts |
| A Drive folder | `g-` + 12 hex | the Worker |
| A version, and the upload that becomes it | `v-` + 16 hex | the Worker, when the upload starts |
| A version's number | `1`, `2`, `3`… per file, never reused | the commit |
| A link for another tool | `k-` + 8 hex | the Worker |
| A comment | `c-` + 12 hex | the Worker |

- A document's file id is `f-` + 12 hex (`newFileId`, `commit.ts`), so **the
  `d-` prefix alone says a file id is the Drive's**, wherever a link, a link
  record, a notification or the `links` and `tags` indexes hold one
  (`isDriveId`, `layout.ts` ⇄ `link.rs` ⇄ `src/pageLink.ts` ⇄
  `cli/src/link.rs` ⇄ `Workspaces.isPageLink`: **change all**).
- People see a version's number; the id is what the bucket and the caches are
  keyed by. A file keeps its id through a rename, a move and a move to
  another section.
- **A name** is one path segment by the documents' rule for a shared item
  (`validItemName`, `layout.ts`): trimmed, no `/` or `:`, no leading `.`,
  ≤ `MAX_ITEM_NAME_LEN` (200) characters. A path is ≤ `MAX_PATH_LEN` and
  ≤ `MAX_PATH_DEPTH` segments, the file's name among them and its section's
  not, so a folder is at most `MAX_PATH_DEPTH` − 1 deep and a folder's move
  counts what is beneath it; past either is `400`. Any extension is taken, a
  document's (`.md`) too: the Drive stores it as a file.
- **Files and folders of one folder share its names**, compared as the
  documents' `path_key` is (lower-cased): a second `Logo.svg` or a folder
  called that is `409`.
- **A file's type is its name's extension**: what follows the last dot,
  ASCII-lowercased, `""` when there is none. Never the uploader's word, and
  never the name of the file a new version was dropped from.
- **"Keep both" names** the new file `<stem> 2<.ext>`, then `3`…, the first
  number that is free in the folder. The Worker picks it and the answer says
  it.
- A section holds ≤ `DRIVE_MAX_FOLDERS` (2,000) folders, so its folder tree is
  one answer. There is no cap on files but the storage cap.

## Bucket

```
drive/<file id>/<version id>          a version's bytes, in every section; immutable
drive-thumbs/<file id>/<version id>   the larger thumbnail (WebP) of drive/<file id>/<version id>
```

- **One prefix for every section.** A Drive file's id is unique in the
  workspace, so a key never names a section: a move to another section
  changes rows and copies no byte, and what keeps a section's files to its
  people is the gate on its rows, never the key. Documents keep
  `spaces/<id>/`; the Drive never writes there.
- The key is fixed when an upload starts, as the file the upload was aimed at
  and the upload's own id. A version row says where its bytes are (`stored`,
  `<file id>/<version id>`): its own key, except a version made by *Make
  current* (the older version's) and one that "Keep both" or "Replace" put on
  another file than its upload was aimed at. **Bytes are removed only when no
  version row names them.**
- Thumbnails sit outside `drive/`, so a bucket lock on `drive/` never holds
  one. A thumbnail is its stored object's (`drive-thumbs/<stored>`): a
  version that names another's bytes (*Make current*) has that one's, and
  it is removed with its object, in the same call.
- **The bucket lock is optional and never checked** (the Worker cannot see
  it). Setup and the Cloud panel recommend a 30-day R2 lock on the prefix
  `drive/`, which covers every section's files.
- A delete a lock refuses is never an error to the caller: the key is noted
  (`drive_leftovers`, with when its object was stored) and the sweep tries
  again.
- Trap: R2 refuses a held key deleted on its own (`10069`), but among
  several keys it passes over a held one and answers as if it went. So
  `removeStored` never sends a `drive/` key it does not know to be free
  with others. A lock holds by age (or holds everything): the youngest key
  not known goes alone first; gone, every older one is free; refused, the
  line is found by halving, a key a call. The free ones then go in one call
  with the thumbnails; what is not known stays, noted. A run of the sweep
  carries what it learnt from duty to duty. Two objects of the same age are
  never taken to be on the same side of the line.

## D1

One step of `STEPS` (`schema.ts`) makes every `drive_` table, the number after
the one `main` has when the stack lands; each phase adds its tables to that
one step while the stack is unmerged. `space_id` `''` is Library, as in
`files`. All times are ms.

```sql
drive_sections ((space_id) PK, bytes, files)
    -- a section's Drive: the bytes its versions hold (each stored object once), its live
    -- and deleted files. Made by the first upload or folder there, so the sweep finds every
    -- section that holds anything. The cap is checked against SUM(bytes).
drive_folders ((space_id, id) PK, parent, name, name_key, by_id, at,
               placed_by, placed_at, deleted_at, deleted_by, deleted_with)
    -- parent '' = the section's top. placed_* = who last named or moved it (Sent again).
    -- deleted_with says how it was deleted: '' itself (what Recently deleted lists), else the
    -- folder whose delete took it; NULL while live.
    -- by (space_id, parent, name_key) WHERE deleted_at IS NULL, unique;
    -- by (space_id, deleted_at) WHERE deleted_with = '';
    -- by (space_id, deleted_with, parent, name_key) WHERE deleted_with IS NOT NULL
drive_files ((space_id, id) PK, folder, name, name_key, ext, n, version_id, size, sha256,
             by_id, at, created_by, created_at, description,
             placed_by, placed_at, deleted_at, deleted_by, deleted_with)
    -- n, version_id, size, sha256, by_id, at = the current version's (edited, edited by);
    -- created_* = version 1's; description: plain text, trimmed, newlines kept, at most
    -- DRIVE_DESC_MAX characters ('' none).
    -- by (space_id, folder, name_key) WHERE deleted_at IS NULL, unique; by (id), unique:
    -- an id is the workspace's, whichever section holds it;
    -- by (space_id, deleted_at) WHERE deleted_with = '';
    -- by (space_id, deleted_with, folder, name_key) WHERE deleted_with IS NOT NULL
drive_versions ((space_id, file, n) PK, id UNIQUE, size, sha256, stored, bytes, by_id, at, made_from)
    -- stored = '<file id>/<version id>' of the object that holds it; bytes = size when this
    -- row is the first to name that object, else 0 (what drive_sections.bytes sums);
    -- made_from = the number Make current took it from, else NULL. by (stored)
drive_seen ((member_id, space_id, file) PK, n)
    -- the newest version of the file this person opened or uploaded, on any device.
    -- by (space_id, file)
drive_uploads ((id) PK, space_id, file, folder, name, size, sha256, r2_upload, by_id,
               started_at, touched_at, state, answer)
    -- id = the version it becomes; file = the file its key is under; folder, name = where it
    -- was aimed by name, both '' when it was aimed at a file; state open | stored (the bucket
    -- holds it whole, no version yet) | done; answer = the commit's, {status, body} as JSON.
    -- by (touched_at); by (space_id)
drive_parts ((upload, n) PK, etag, size)
drive_thumbs ((space_id, version) PK, file, state, small, w, h, tried_at)
    -- state pending | made | failed | later; small = the small thumbnail, base64 WebP, or
    -- NULL; w, h = the picture's own size when Cloudflare said it. by (state, tried_at).
    -- A row is a version's, what it says its stored object's: making one writes every row
    -- that names the object (drive_versions by stored); Make current copies its source's.
    -- No row: the version's thumbnail is `none` (or `self`, which has none)
drive_links ((hash) PK, id UNIQUE, space_id, file, n, kind, by_id, at, until, revoked_at)
    -- hash = sha256 of the link's secret; kind download | view. by (space_id, file);
    -- by (until); by (by_id)
drive_comments ((space_id, id) PK, file, thread, n, by_id, at, body, people,
                resolved_at, resolved_by)
    -- thread = the id of the comment that began it (its own for that one); n = the file's
    -- current version when it was written; people = JSON [{name, id}], whom its @names
    -- mean (name folded, as a sidecar's person record); resolved_* on the comment that
    -- began the thread. by (space_id, file, thread, at)
notifications by (file_id)
    -- the documents' table (step 14), indexed in this step: a Drive file's mentions, which
    -- its purge and its section's erasing remove
drive_mounts ((space_id) PK, parent, folder, item, name_key)
    -- a Drive share (spaces.kind 'drive'): the space it sits in, that Drive's folder it shows
    -- in ('' the top), the folder (g-) or file (d-) that was shared, and its name's key there.
    -- by (parent, folder, name_key); by (item)
drive_guard (shared)
    -- fails a batch (CHECK shared = 0) whose folder holds a share, as guard_fail fails others
drive_leftovers ((key) PK, made)
    -- bucket keys nothing names any more that could not be removed yet; made = when the
    -- object was stored (a version's at, an upload's touched_at), the order a lock lets
    -- go in. by (made)
```

- A name taken by a file, a folder or a share sitting there is found by three
  point reads in the batch that would take it, and refused through
  `guard_fail` (`clash`), as a path is.
- `by_id` is a member's id, or an agent's.
- **Tags and search** (phase 17; no table and no step of their own). A Drive
  file's tags are rows of the documents' `tags` table, `(space_id, fid = its
  d- id, name lower-cased, value as the list spells it, folded, member)`, and
  they are **the tags themselves**, not a mirror of anything: a note's tags
  are lines of its text, a file's are these rows. Its name (with its
  extension), a newline and its description, lower-cased, are its row of
  `search_text` (`signature` NULL). **Trap:** the documents' catch-up
  (`mirrorRound`, `pairRows`, and `unlisted`, which drops the rows of files
  gone from a list) never touches a row whose `fid` is a `d-` id, and the
  documents' search reads none (`search.ts` ⇄ `cloud-worker/README.md`:
  **change both**).
- `search_text` is written in the batch that makes version 1 and in each that
  renames the file or changes its description (a restore under a "Keep both"
  name too). Both rows are kept through a delete and a restore: the Drive's
  search reads live files only, so Recently deleted is never searched. They
  move with the file to another section (`space_id`, in the move's batch, a
  Drive share's making too), and go with it: the purge, `eraseSpace` and the
  wipe remove them.
- The four automatic properties are columns of the file's row: Created =
  `created_at`, Created by = `created_by`, Edited = `at`, Edited by =
  `by_id`. A tag or a description changes none of them and makes no version:
  it is not an edit, and no row records who made it. No new index: `kind`
  filters as `ext IN (…)` from `driveTypes.ts`.
- Removing a person deletes their `drive_seen` rows and revokes the links
  they and their agents made; what they uploaded keeps their id, shown as
  somebody gone.
- The planner does not pick the two indexes of deleted rows over a section's
  own: what reads deleted files or folders names its index (`INDEXED BY`),
  and so does what reads a file's comments, *seen* rows or links by
  `(space_id, file)`.

## Shapes

```
folder  = {id, parent, name, by, at, deletedAt?, deletedBy?}
file    = {id, space, folder, name, size, type, kind, view, version, sha256, by, at,
           createdBy, createdAt, description, tags: [tag], thumb: {state, small?, w?, h?},
           seen?, threads?, deletedAt?, deletedBy?}
tag     = {name, value, known, person?}
found   = file + {trail: [{id, name}], inName?, line?}
version = {id, version, size, sha256, by, at, madeFrom?, thumb}
upload  = {id, file, size, partBytes, parts, received: [n], state}
link    = {id, kind, file, version, by, at, until, url?}   kind "download" | "view"
share   = {id, kind, name, by, owner, people, file?}   kind "folder" | "file"
```

- `space` is `""` for Library. `type` is the extension; `kind` the icon to
  show and `view` how the viewer shows it (*File types*); `thumb.state` is
  `none | self | pending | made | failed | later`, with `small` (a `data:`-ready
  base64 WebP) when one was made.
- `version` is the current version's number; `seen` the caller's (a person
  only; absent for an agent, `null` when they saw none); `threads` the
  comment threads not resolved (from phase 15).
- `tags` is on every answer that carries a file (phase 17), in the list's
  order: each listed tag the file has a row of, named as the list spells it,
  `known` as a note's (`noteTagOf`, `src/tags.ts`), `person` the member id a
  person tag's row holds. A row whose name the list no longer has is not
  shown, and stays. The automatic four are never in `tags`: they are the
  file's own fields.
- `found` is a search's row: `trail` the folders it is in, in its section;
  `inName` when its name holds the text; `line` the first line of its
  description that holds it, when the description matched.
- A `share` is a Drive share: `by` who made it, `owner` whose My files it is
  in at the end of its chain (`""` in a private library), `people` the
  member ids it is shared with, and for a shared file `file`, its row.
- An agent's answers also carry `path`, the literal path that starts with the
  section, and `byName`, `createdByName` (*Agents*).
- These are `wire.ts` types (`DriveFile`, `DriveTag`, `DriveFound`…)
  mirrored by the engine (`engine/src/cloud/drive.rs`), the app
  (`src/drive.ts`), the iPhone (`Models/Drive.swift`) and the CLI
  (`cli/src/drive.rs`): **change all**.

## Routes for a device and a browser (`src/drive.ts`…)

`D` is `/api/drive` for Library and `/api/spaces/<id>/drive` for a private
library, a My files or a Drive share the caller can open. A document's share
has no Drive: `404`.
A person's device (its bearer) and a browser's sign-in (the routes join what
`web.ts` answers a browser on) call these; any person may (`work`). An
agent's bearer is `403` here, as everywhere off `/api/agent`. Bodies and
answers are JSON except bytes. D1 down → `503`.

```
GET    D/folders  {folders: [folder]}: every live folder of the section
POST   D/folders  {parent, name} → 201 {folder}; 409 {code: "exists"}; 400 a name, the depth,
       or DRIVE_MAX_FOLDERS
PATCH  D/folders/<id>  {name?, parent?} → {folder}; 400 into itself; 409 {code: "exists"};
       409 {code: "moved_on"} when it was renamed or moved while this was asked (a file's too)
DELETE D/folders/<id>  → {deleted: {folders, files}}: it and everything in it, in one batch
POST   D/folders/<id>/restore  → {folder, restored: {folders, files}, rest?}: it and what its
       delete took, under its name or, when that is taken, a "Keep both" name
GET    D/list?folder=<id>[&after=]  {folder: {id, name, trail: [{id, name}]}, folders: [folder],
       files: [file], shares: [share], next?}: what is directly in it (`folder=` empty: the
       top), files by name, DRIVE_PAGE_ROWS (100) a page, each with its small thumbnail;
       `after` is the page before's `next`, and `folders` and `shares` (the Drive shares
       sitting in it) ride the first page alone
GET    D/deleted[?after=]  {folders: [folder], files: [file], trails, shares?, next?}: Recently deleted, newest
       first: what was deleted itself, never what a folder's delete took with it;
       DRIVE_PAGE_ROWS a page, folders and files together, `after` the page before's `next`;
       trails = where each was: its folder's id (`""` the top) → [{id, name}] down to it,
       deleted or not
GET    D/files/<id>  {file, trail, usedIn: [{space, file, path}], usedInMore?, links: [link]}:
       usedIn = the documents the caller can open that link to it (phase 14; ≤ 50, then
       usedInMore: true); links = its unexpired download links
GET    D/files/<id>/versions[?after=]  {versions: [version], next?}: newest first, 100 a page
GET    D/files/<id>/bytes[?v=<n>]  the bytes (Downloads)
GET    D/files/<id>/preview[?v=<n>]  the larger thumbnail, image/webp; 404 none (phase 9)
PATCH  D/files/<id>  {name?, folder?, description?} → {file, links?}: rename, or move inside the
       section; 409 {code: "exists"}; links = the first round of a rename's links (phase 14);
       description (phase 17) its new one, "" none
POST   D/files/<id>/tags  {set: [{name, value | null, person?}], today?} → {file, told?}
       (phase 17, Tags, descriptions and search)
DELETE D/files/<id>  → {file}, in Recently deleted
POST   D/files/<id>/restore  → {file, rest?}: where it was, under its name or, when that is
       taken, a "Keep both" name; a file that is not deleted is answered as it is
POST   D/files/<id>/current  {version, ifRev} → {file}: version's bytes as a new newest version
       (madeFrom); 409 {code: "moved_on"} when the current version is not ifRev
POST   D/files/<id>/move  {to: {space, folder}} → {file}: to another section
       (A move to another section)
POST   D/folders/<id>/move  {to: {space, folder}} → {folder}: the same, a folder
POST   D/seen  {file, version} → 204: the caller opened that version; never moves back
POST   D/uploads · GET|DELETE D/uploads/<id> · PUT D/uploads/<id>/parts/<n> ·
       POST D/uploads/<id>/commit   (Uploading)
POST   D/files/<id>/links  {kind: "download"|"view", version?, hours?} → 201 {link} with url
DELETE D/links/<id>  204: revoked, by anyone who can open the section, however often it is
       asked while the link's time is not up; 404 for one past its time or not the section's
GET    D/files/<id>/comments · POST D/files/<id>/comments · POST|DELETE D/comments/<thread>
       (Comments, phase 15)
POST   D/links/words  {file, from, to, after?} → {rewritten, left, next?, skipped?}: the next
       round of a rename's links (phase 14)
GET    /api/drive/open/<secret>/<name>  no bearer: a link's bytes, also HEAD (Links for other
       tools)
GET    /api/drive/places  {sections, shared}: the Drive's places (Sharing a folder or a file)
GET    /api/drive/search?…  {files: [found], more, where}: Drive files by text, tags, kind and type
       (phase 17)
POST   /api/drive/tags/rename  {name, to?, value?, toValue?} → 204: a tag or a value renamed on
       every Drive file (phase 17)
GET    /api/drive/storage  superadmin (`workspace.manage`): the storage view (Limits)
PUT    /api/settings/drive  superadmin (`workspace.manage`); {maxFileBytes?, capBytes?} →
       {limits}; 400 with a sentence outside the bounds
```

- A folder or a file under a deleted folder is `404` on every route but
  `deleted`, `restore` and the deleted folder's own `list`. A deleted file answers `GET D/files/<id>` (with
  `deletedAt`), its versions, its bytes and `restore` to anyone who can open
  its section, and nothing else.
- `restore` and *Recently deleted* are for anyone who can open the section,
  as a deleted file in a section is.
- The first `POST D/uploads` to the caller's own My files makes it, as `PUT
  /api/spaces/private` does; every other route there is `404` until it is
  made.
- A move's `to.space` is `""` for Library, and a section the caller cannot
  open is `404` as one that is not there.
- `GET` changes nothing (a browser's rule, `ALSO`): that is why *seen* is a
  `POST` of its own. An app sends it when a person opens a file in the viewer
  or downloads it to open it; a commit records it for the uploader. The
  viewer sends it only when it shows the current version; looking at an
  older one, or at a preview in the grid's panel, sends nothing.

## Agents (`src/agentDrive.ts`; agent bearer only)

Under `/api/agent/drive/`, the same operations by path. A path is literal and
starts with its section, by the documents' rule (`agentPlace.ts`):
`Library/Brand/logo.svg`, `My files/…`, a private library by its name. A
section's own name is its Drive's top. An agent reaches what its person
reaches; a workspace agent Library and the private libraries it is on, and
no My files. `Shared with me/<name>/…` reaches a
Drive share, named as a Mac names something shared (`shownNames`); a
document's share is not there. A path in no section is told its choices as a document's is. Missing scope →
`403 {error, need, scopes}`. `dry=1` / `dryRun: true` on every change.

```
read:
GET  ls?dir=[&deep=1][&deleted=1][&after=]  {dir, folders: [folder], files: [file], shares:
     [share], next?}; dir "" = {dir, sections: [{path, kind}]}, the sections with a Drive as
     the document API's tree names them, and `Shared with me` (kind `shared`) while it holds
     a Drive share; `shares` = the Drive shares sitting there, each with `path`, never
     descended into (deep lists those beneath, by path, too); deep = everything beneath, by path, `after` then a count of files;
     `folders` rides the first page alone; deleted = that section's Recently deleted (`dir` is
     the section alone), each with its id, the path it had and `deletedByName`
GET  ls?dir=&(where=|kind=|type=|sort=)…[&deep=1][&after=]  {dir, where, folders?, files: [file],
     next?} (phase 17, Tags, descriptions and search)
GET  info?path=[&v=<n>][&after=<n>]  {file, versions: [version] (newest 20), next?, usedIn:
     [{path}], usedInMore?, links: [link], link, thumbnail?}: link = its Copy link (pinned with v; `link`
     and `v` from phase 14); thumbnail = its small one's data: address (phase 9); `next` =
     the number to pass as `after` for the 20 older versions, absent at the last page; every
     page carries the rest of info
GET  get?path=[&v=<n>]  the bytes + x-doklin-path, -file, -version, -sha256, -size, -name
POST link  {path, version?, hours?, dryRun?} → 201 {link} with url, `path` and `byName`: a
     download link (it hands bytes outside, and an agent that reads could do the same); a dry
     run → 200 {dryRun: true, link: {version, until, path}}: no url, and no link made
GET  comments?path=  (phase 15)
edit:
POST   uploads  {path, size, sha256?, ifRev?, force?, dryRun?} → as D/uploads; a dry run →
       200 {dryRun: true, path, created, version}: what it would make. The path's folders
       are not made on the way: 404 "There is no folder Library/Brand/2026. Make it with
       doklin drive mkdir."
GET|DELETE uploads/<id> · PUT uploads/<id>/parts/<n> · POST uploads/<id>/commit {sha256, ifRev?,
       force?}
POST   tag  {path, set: {<tag>: <value> | null}, today?, dryRun?} → {path, tags, set, removed,
       told?} (phase 17)
POST   describe  {path, description, dryRun?} → {path, description} (phase 17)
POST   folder  {path, dryRun?} → 201 {folder}: every folder of the path that is missing;
       409 {code: "exists"} when none is
POST   move  {from, to, dryRun?} → {kind: "file"|"folder", from, to, links?, nowSeenBy?};
       `to` ending in `/`, or a section's own folder, = into; a folder never onto another
       (409); nowSeenBy = "everyone" | [names] when the section or the share changed
DELETE item?path=[&dry=1]  → {kind, path, files?, usedIn?}: a file, or a folder and all in it
POST   restore  {path} | {id} → {kind, path, renamedFrom?, rest?}: path = the newest deleted
       thing that had it, and also names a file or folder that a folder's delete took;
       `path` in the answer is where it is now and renamedFrom the name it had, when a
       "Keep both" name was taken; what is there and not deleted is answered {kind, path}
POST   current  {path, version, ifRev, dryRun?} → {file}; a dry run → {dryRun: true, file}: the
       file as the change would leave it, after the same refusals
DELETE link?path=&id=<k-…>[&dry=1]  → {removed: id, path}: revoked, as D/links/<id>; 404 when
       the file has no such unexpired link. It needs `edit`, as making one needs `read`:
       anyone who can open the section revokes a link, and an agent is no different
comment:
POST comments {path, body, thread?} · POST comments/resolve {path, thread, resolved}
     (phase 15)
```

- `read`, `edit` and `comment` are the documents' scopes; there is no `write`
  scope.
- `GET find` (`agentDocs.ts`) takes a Drive file's id too and answers
  `{path, drive: true}` (*Links*).
- `GET info`'s file carries `tags`; `GET search` (the documents' route)
  answers Drive files beside documents, and `GET tags` and `POST tags` are
  the one list (*Tags, descriptions and search*).
- An agent has no *seen*: it replaces with `ifRev` or `force`, and is never
  asked `keepBoth` or `restore`. Its uploads are `by` the agent, and never
  move its person's *seen*.
- A dry run of `folder` answers `{dryRun: true, path}` and of `move` the
  move's answer with `dryRun: true`; both refuse what the change would.
- The CLI: *The CLI*, below.

## The CLI (`cli/src/drive.rs`)

`doklin help drive` is fixed: `cli/src/help.rs` gains it as the topic
`drive`, word for word as below (the approved design). `doklin help` gains a
Drive block listing the commands, and `doklin help agent` three lines: the
Drive is where files that are not documents go, replace with `--if-rev`, make
a download address only when asked. Phase 17: `doklin help`'s `search` line
becomes

```
  search <text>                documents and Drive files by name or text   [--in folder] [--limit n]
                               [--where tag=value] [--docs | --drive] [--kind k] [--type ext]
```

and `doklin help tags` gains one sentence: "A Drive file takes the same
tags: doklin help drive."

| Command | Route | Notes |
| --- | --- | --- |
| `drive ls [folder] [--deep] [--deleted]` | `ls` | No folder: the sections. It reads every page. `--deleted` needs a section |
| `drive ls [folder] [--deep] [--where tag=value]… [--kind k] [--type ext] [--sort tag]` | `ls` with `where`, `kind`, `type`, `sort` | Phase 17. No folder with `--deep`: the whole Drive. `--where` and `--sort` as the documents' `ls` |
| `drive info <file>` | `info` | |
| `drive versions <file>` | `info`'s `versions`, then the pages | |
| `drive get <file\|folder> [-o <file\|folder/\|->] [--version n] [--force]` | `get`; a folder: `ls?deep=1`, then each | Into the current folder under its name. A folder comes as itself: `-o kit/` makes `kit/Brand/…`. `-o -` writes one file to stdout, its facts to stderr |
| `drive put <local>… <to> [--if-rev n \| --force]` | `uploads` | Several files and folders; a folder goes as itself, hidden files left out |
| `drive mkdir <folder>` | `folder` | One that is there is exit `0` |
| `drive mv <from> <to>` | `move` | |
| `drive rm <path>… [-r]` | `item` | |
| `drive restore <path\|id>` | `restore` | |
| `drive revert <file> --to <n> --if-rev <current>` | `current` | |
| `drive link <file> [--version n]` | `info`'s `link` | The link alone on stdout |
| `drive link <file> --download [--hours n] [--version n]` | `link` | The address alone on stdout |
| `drive link rm <file> <id>` | `DELETE link` | |
| `drive comments <file>` · `drive comment <file> -m` · `drive reply <file> <thread> -m` · `drive resolve <file> <thread> [--reopen]` | `comments`, `comments/resolve` | Phase 15 |
| `drive tag <file> <tag>=<value>…` | `tag` | Phase 17. `<tag>=` removes it. `doklin tag` stays the documents': one path may name a folder of each |
| `drive describe <file> -m "…"` | `describe` | Phase 17. `-m ""` clears it |
| `search <text> [--docs \| --drive] [--kind k] [--type ext]` | the documents' `search` | Phase 17: documents and Drive files, documents first; `--kind` and `--type` mean `--drive`. Its JSON gains `drive` and `driveMore` and loses nothing |

- **A destination's last slash decides.** `to` ending in `/`, or a
  section's own name, is a folder to put into under the local name;
  anything else is the whole path. `put` and `mv` make the destination's
  missing folders (`folder`). `to` without a slash that names a live folder
  is exit `5`: "Library/Brand is a folder. To put logo.svg into it, end the
  path with a slash: Library/Brand/". Several locals, or a local folder,
  with a `to` that is no folder is exit `2`: "To put 3 files, name the
  folder they go into, ending in a slash: Library/Brand/".
- **`--if-rev` goes with one file.** With several it is exit `2`:
  "--if-rev names the version one file replaces. Put that file on its
  own." `--if-rev` and `--force` together are exit `2`.
- **A put of several goes through all of them.** Each file is answered by
  the replace rules on its own; what was refused is said, the rest lands,
  and the exit is the first refusal's. JSON on stdout: `{put: [{from, path,
  version, size, sha256, created, unchanged?, replaced?: {version, byName,
  at}, usedIn?}], refused: <count>, madeFolders?}`; each refusal is one
  line on stderr, `{error, code, exit, path, current?}`.
- **`get` never writes over a local file that differs.** Same SHA-256:
  "logo.svg is already version 5 of Library/Brand/logo.svg. Nothing was
  downloaded." (exit `0`, no bytes asked for: `info` first). Different:
  exit `5`, "logo.svg is already on this machine and is not version 5 of
  Library/Brand/logo.svg. Say -o <another name> to keep both, or --force to
  replace it." Its answer: `{path, version, size, sha256, byName, at,
  saved, unchanged?, current?}` (`current` when `--version` named an older
  one); a folder: `{got: [these]}`.
- **`rm` of a folder that holds anything needs `-r`.** The CLI asks
  `item?dry=1` first; without `-r` it is exit `2`: "Library/Brand/Old
  drafts is a folder that holds 3 files. To remove it with everything in
  it, say doklin drive rm -r "Library/Brand/Old drafts". It can be restored
  for 30 days." A removal's note says how to restore it, and names the
  documents whose links now say the file was deleted.
- **`revert` without `--if-rev`** is exit `2` and tells the number: "Say
  which version is current as you see it: --if-rev 7 (Maya, today 10:02).
  Then nothing newer is put aside without you knowing." Its answer gains
  `noLongerShown: [{version, byName}]`, the versions after `--to`.
- **`drive link`** prints the link alone on stdout and a sentence on
  stderr: "Opens Library/Brand/logo.svg in Doklin, for whoever may see it.
  Not for anyone outside the workspace: that is --download." With
  `--download`: "Anyone with this address can download version 5 of
  Library/Brand/logo.svg until tomorrow 10:02. It is shown this once.
  Switch it off with doklin drive link rm Library/Brand/logo.svg k-1a2b3c4d."
  `--hours` without `--download` is exit `2`.
- **A move to another section** says who sees it now, from `move`'s
  `nowSeenBy`: "It is now seen by Sherin and Maya."
- **A verb that is not one** is exit `2` with the one that is: `upload`,
  `cp` → `put`; `download`, `cat` → `get`; `list` → `ls`; `delete`, `del`
  → `rm`; `move`, `rename` → `mv`; `undelete` → `restore`; `rollback`,
  `current` → `revert`; `history` → `versions`; `stat`, `show` → `info`;
  `share` → `link`; `label`, `tags` → `tag`; `desc`, `description`, `note`
  → `describe`. "There is no doklin drive upload. Did you mean doklin
  drive put? (doklin help drive)" `find` and `search` are told the
  documents' command: "There is no doklin drive search. Did you mean
  doklin search … --drive? (doklin help drive)"
- **A shared folder or file itself** is not removed or moved to another
  section by an agent (`409 {code: "shared"}`, exit `5`): "Brand kit is
  shared with your person. Only its people remove it or leave it, in the
  Doklin app." The sentence never suggests removing what is inside it.
- **Progress** goes to stderr: one line that updates in a terminal;
  otherwise a line at each tenth of a file of more than one part. A put
  that was cut off resumes when the same command runs again: the upload's
  id is kept in the login's folder beside the file's path, size and
  modified time (*Uploading*, 3), "Going on from 350 MB of 1.2 GB."
- **Words for a terminal** (`cli/src/text.rs`): a file's row is `version n
  · size · who, ago`; a time in a sentence is the machine's clock, "today
  10:02", "yesterday 10:02", else the date. `size` gains GB. A file's row
  gains two lines beneath it when it has them (phase 17): its tags, `status:
  Final · owner: Maya Chen`, then its description. A listing with `--where`
  ends "3 files under Library/Brand have status: Final." or "No file under
  Library/Brand has status: Final."
- **`drive tag`** says "Library/Brand/logo.svg: status Final, owner
  Sherin." (what it set, then "channel removed"), and whom it told: "Sherin
  is told." A refusal is the documents' sentence, with their code.
  **`drive describe`** says "Library/Brand/hero-loop.mp4 is described." or
  "… has no description now."
- **`doklin search`** lists two groups when both have something, Documents
  then Drive, each under its name: a Drive file's line is its path and its
  row, `Library/Brand/logo.svg · version 5 · 24 KB · Maya, 12 minutes ago`,
  then its description's matching line.
- No prompt anywhere, and no confirmation: everything `rm` does is undone
  by `restore` for `DELETED_KEPT_MS`.

`doklin help drive`, word for word:

```
DRIVE

The Drive holds the workspace's files that are not documents: images, video,
PDFs, design exports, anything. Every upload of a file is kept as a version.
People see them in the Drive of the Doklin app, with a preview. Nothing is
synced to anybody's machine: a file is uploaded, and downloaded when wanted.

The Drive sits beside the documents, never among them. `doklin ls` lists no
Drive file and `doklin drive ls` no document, and a folder of one is not a
folder of the other: the Drive's Library/Brand is not the documents'.

A file is named by its path, extension included, from its section down, as a
document is (doklin help sections). A name with a space goes in quotes:
  Library/Brand/logo.svg            "My files/Exports/q3 report.pdf"
  Founders/Deck/cover.png           "Shared with me/Brand kit/logo.svg"
A folder may end in a slash. As a destination, the slash decides:
  …/Brand/        into the folder Brand, under the name it has
  …/Brand/a.svg   exactly this path
A command that takes a file also takes its link (doklin drive link).

Looking
  drive ls [folder]             what a folder holds; with no folder, your sections
                                [--deep] everything beneath   [--deleted] Recently deleted
                                [--where tag=value] [--kind image] [--type svg] [--sort tag]
  drive info <file>             size, type, who, versions, tags, description, the documents
                                that use it, links
  drive versions <file>         every version: number, who, when, size
  drive get <file|folder>       download into the folder you are in   [-o <file|folder/|->]
                                [--version n] an older one   [--force] replace a local file
  drive comments <file>         its comment threads

Changing
  drive put <local>… <to>       upload files or folders        [--if-rev n | --force]
  drive mkdir <folder>          make a folder, and any above it that are missing
  drive mv <from> <to>          rename or move a file or a folder
  drive rm <path>…              move to Recently deleted       [-r] a folder that holds things
  drive restore <path|id>       bring back what rm removed, within 30 days
  drive revert <file> --to <n>  make an older version the newest again   --if-rev <current>
  drive link <file>             its link, for people in the workspace
           --download           instead, an address anyone can fetch it from   [--hours n] [--version n]
  drive link rm <file> <id>     switch a download address off
  drive comment <file> -m "…"   start a thread on a file
  drive reply <file> <thread> -m "…"
  drive resolve <file> <thread> mark a thread done            [--reopen]
  drive tag <file> <tag>=<value>…   set a file's tags; <tag>= removes one
  drive describe <file> -m "…"      say what a file is, for people and for search; -m "" clears it

Uploading
  doklin drive put logo.svg Library/Brand/              a new file, version 1
  doklin drive put out/*.png "My files/Exports/"        several files
  doklin drive put out Library/Campaigns/               a folder, as itself: Library/Campaigns/out/…
  doklin drive put new.svg Library/Brand/logo.svg       under another name
  Folders of the destination that are missing are made, by put and by mv. `get`
  of a folder works the same way round: get Library/Brand -o kit/ makes kit/Brand/….

  When the file is already there, put makes a new version only if you say which
  version yours replaces: the number you got it at.
    doklin drive get Library/Brand/logo.svg             says: version 4
    doklin drive put logo.svg Library/Brand/ --if-rev 4
  If somebody uploaded version 5 meanwhile, the put is refused (exit 5) and
  nothing is lost: get theirs beside yours (get … -o theirs.svg), make your
  change on it, and put that with --if-rev 5.
  Whoever sees the file's section has the new version at once, and so does
  every document that links it.
  --force makes yours the newest whatever is there. Use it only when told to:
  their version stays in the history, but people stop seeing it.
  Bytes that are already the current version upload nothing (exit 0).
  A large upload that was cut off goes on where it stopped: run the same put.

Removing
  rm moves a file, or with -r a folder and all in it, to Recently deleted. For
  30 days `doklin drive restore <path>` puts it back as it was, every version;
  after that it is gone for good. `doklin drive ls --deleted <section>` lists
  what can be restored, each with an id, for when two deleted things had one
  path. Restoring one file of a removed folder brings back that file alone, in
  its folder as it was; the rest of the folder stays in Recently deleted.

Links
  drive link <file> prints the link people in the workspace open in Doklin: the
  one to hand a person, in a chat or a mail. It shows the newest version to
  whoever may see the file, and survives a rename or a move. In a document,
  link a Drive file with it: [the logo](<link>). `doklin drive info` lists the
  documents that do, under "used in" (read one with doklin read <doc>): they
  show a new version the moment you put one, and a deleted file when you rm.

  drive link <file> --download prints an address that hands the file's bytes to
  anyone who has it, signed in or not, for 24 hours (--hours, up to 72): for a
  tool outside Doklin that has to fetch the file. It is of one version, and is
  shown once: info lists it by its id, never its address again. Make one only
  when asked; `link rm` switches it off.

Tags and descriptions
  A Drive file takes the workspace's tags as a document does (doklin help tags): the
  same list, the same values, days and people, the same --where and --sort.
    doklin drive tag Library/Brand/logo.svg status=Final owner=me
    doklin drive tag Library/Brand/logo.svg due=friday channel=
    doklin drive ls Library/Brand --deep --where status=Final --kind image
    doklin drive ls --deep --where "edited>=monday" --where "edited by=me" --sort -edited
  A file holds its tags beside it, never inside it: a new version keeps them, and so
  does a rename or a move. Created and Created by are its first version's, Edited and
  Edited by its newest's. Tagging or describing a file changes neither, and makes no
  version.
  --kind is what a file is: image, vector, pdf, video, audio, design, text, sheet,
  slides, archive, font or file. --type is its extension. Neither is a tag.

  A description is a sentence or two saying what the file is. People read it under
  the file's name, and search finds the file by it. Write one when you upload
  something whose name does not say what it is. Nothing writes it for you.
    doklin drive describe Library/Brand/logo.svg -m "The primary mark. Blue on light."

  doklin search finds documents and Drive files together: a file by its name, its
  description and its tags, never by what is inside it.
    doklin search logo                          both, documents first
    doklin search logo --drive --kind image     Drive files alone
    doklin search logo --docs                   documents alone

Who sees it
  A file is seen by whoever sees its section or the shared folder it is in.
  Moving it elsewhere changes that, so move between sections only when asked.
  You cannot share a file or a folder, stop sharing one, or remove one that is
  itself shared (exit 5): people do that in the Doklin app. What is inside a
  shared folder is its people's work: remove from it only what you are told to.

Every change takes --dry-run. Output is JSON when it is not going to a terminal
(or with --json). A file's `version` is its current one, `byName` and `at` who
uploaded that and when, `createdByName` and `createdAt` its first; a time is
milliseconds since 1970; an `id` never changes. A refusal is one sentence on
stderr that says what to do next. Exit codes are doklin's: 2 bad usage, 3 not
there, 4 not permitted, 5 a conflict (the file moved on, the name is taken,
the thing is shared), 1 a file too large, a full Drive, or a download that
arrived damaged and was not saved.
```

## Uploading

```
POST D/uploads  {file} | {folder, name, id?}, size, sha256?, ifRev?, force?, keepBoth?, restore? →
     201 {upload} | 200 {unchanged: true, file} | a refusal (Replacing a file)
PUT  D/uploads/<id>/parts/<n>  bytes, Content-Length → {n, received}
GET  D/uploads/<id>  {upload}: `received` is what to skip when resuming
POST D/uploads/<id>/commit  {sha256, file? | folder?, name?, ifRev?, force?, keepBoth?, restore?} →
     201 | 200 {file, version, created, unchanged?, keptBoth?, restored?, usedIn} | a refusal
DELETE D/uploads/<id>  204: dropped, its parts with it
```

1. **Start.** `{file}` means a new version of that file (a drop onto it);
   `{folder, name}` a file by that name in that folder (`folder` `""` the
   top). The Worker runs the checks of *Replacing a file* with what it is
   told, so a refusal comes before a byte is sent; passes the size against
   `limits.drive`; mints the upload's id; opens R2's multipart upload at the
   key; and answers `partBytes` and `parts`. An uploader that knows the
   SHA-256 already (the CLI hashes first) sends it, and one equal to the
   current version's is answered `unchanged`: no upload is made.
2. **Parts.** Part `n` (from 1) is exactly `partBytes` long, the last one
   what is left; anything else is `400`. Parts go in any order, up to
   `DRIVE_PARALLEL` (3) at once, each a request of its own under Workers
   Free's 100 MB body cap. The Worker pipes the body to `uploadPart` and
   records the part's etag (`drive_parts`): the binding cannot list parts.
   The same part again replaces it; a part sent to an upload that is whole
   already (`stored`, `done`) is answered and changes nothing.
3. **Resume.** The uploader keeps the upload's id beside the file's path,
   size and modified time. `GET D/uploads/<id>` says which parts landed; it
   sends the rest. Only the upload's maker reaches it; anybody else, and a
   dropped one, `404 {code: "upload_gone"}`.
4. **Commit.** The uploader sends the SHA-256 it computed while sending.
   The Worker runs the checks again as things stand now, and on a question
   answers `409` **without dropping anything**: the upload stays, and the
   same commit with the answer in it (`ifRev`, `keepBoth`, `restore`, or
   `file` for *Replace*) settles it with no byte sent twice. When it passes,
   the Worker completes the multipart upload (`state` `stored`), then writes
   one batch: the version row, the file's row, the section's bytes, the
   uploader's *seen*, the thumbnail's `pending` row (from phase 9; until
   then every `thumb` is `{state: "none"}`), the upload's `done` and its
   answer. A batch that loses a race answers the question it lost to.
   Parts missing → `409 {code: "parts", missing: [n]}`. An object R2 made
   of another size than the upload was started with is dropped with its
   upload: `400`. The answer's `version` is the new version, in its shape.
5. **Dropped.** `DELETE` drops an upload at once (*Cancel*). The sweep drops
   one not touched for `DRIVE_UPLOAD_KEPT_MS` (2 days): the multipart upload
   aborted, or the stored object removed, and its rows. A `done` upload's
   rows go a day after.

- Sizes: `1 ≤ size ≤ limits.drive.maxFileBytes`. An empty file is `400 "<name>
  is empty, so there is nothing to upload."`.
- `partBytes` is `DRIVE_PART_BYTES` (50,000,000). R2 wants every part but the
  last the same size and ≥ 5 MiB; a file is ≤ 10,000 parts.
- The cap is checked at the start and again in the commit's batch, against
  the bytes versions hold; uploads under way do not count.
- A commit whose SHA-256 is the current version's writes nothing of the
  file: `{file, unchanged: true}` with no `version`. The upload's bytes are
  dropped and its row is `done` with that answer, so the commit asked again
  says the same.
- The first upload to a My files makes its space as `PUT /api/spaces/private`
  does.
- **A new file's id is reserved at the start**: `upload.file` is the id the
  file has once its upload commits as a new file, so a note can link to it
  while it uploads (*Files in notes*). A start over (the file changed on the
  device, or the upload is gone) sends `id`, the id an earlier start
  answered; it is kept while an upload of the same person in the section
  holds it and no file has it, else a new one is minted and the answer says
  which. The device starts the new upload before it drops the old one. A
  commit that becomes a version of another file (*Replace*) answers that
  file's id.

## Downloads

- `GET D/files/<id>/bytes` and an agent's `get` stream the object, with
  `Accept-Ranges: bytes`; `Range` (one range) → `206`, anything else it
  cannot serve → `416`. Headers: `x-doklin-version`, `x-doklin-sha256`,
  `ETag` (the version id), `Cache-Control: private, max-age=31536000,
  immutable` when `v` named the version and `private, no-cache` otherwise,
  `Vary: Cookie, Authorization`.
- **Whoever downloads a whole version checks its SHA-256** before using it:
  the engine before a file enters its cache, the CLI before it writes the
  file. A mismatch keeps nothing and says "<name> arrived damaged, so it was
  not saved. Try again." A range and a browser's own download are not
  checked.
- **Version numbers, not hashes, say whether a cached copy is current.** The
  engine's cache holds a version at `<version id>/<name>`, read-only, and
  never asks the Worker about one it holds; the larger thumbnail sits at
  `p-<file id>-<n>/preview.webp`. It is capped at 2 GB (`DRIVE_CACHE_BYTES`,
  `engine/src/cloud/drive_cache.rs`: the client's, not a limit of the
  domain) and evicts the least recently opened, never the file opened last.
  A half download is kept 2 days and resumed by `Range`, which is why the
  bytes keep `ETag` (the version id), `x-doklin-sha256` and, on a `206`,
  `Content-Range`.
- **A served type comes from the Worker's table by extension, never from the
  uploader** (*File types*): an extension outside it is
  `application/octet-stream`, and `html` is `text/plain`, never a page. Every Drive response with file bytes carries
  `Content-Security-Policy: sandbox; default-src 'none'` and
  `Content-Disposition` (`inline` for a type the table views, else
  `attachment`). Trap: the bytes are
  served from the origin the browser version signs in on; an SVG or an HTML
  file that ran there could act as its reader. For the same reason a browser
  never frames or navigates to a `blob:` of Drive bytes: `<img>` and
  `<video>` only; a PDF is drawn by the app from its bytes (*The viewer*).
- Trap: a browser's cookie counts only on a request the app's own script made
  (`ownScript`), so `<img src>`, `<video src>` and a download by navigation
  cannot use these routes. A browser shows thumbnails from the listing and
  the preview by `fetch`, and plays, shows and downloads through a `view`
  link.

## Links for other tools (`driveLinks.ts`)

- `POST D/files/<id>/links {kind: "download", version?, hours?}` makes a
  download link to one version (the current one unless said): `https://<domain>/api/drive/open/<secret>/<name>`.
  `hours` is 1 to `DRIVE_LINK_MOST_HOURS` (72), `DRIVE_LINK_HOURS` (24) when
  absent. The answer is the only time the address is told: D1 holds the
  secret's hash, who made it, when, and until when.
- **Recorded, not signed with a key**: a link that can be revoked has to be
  looked up anyway, and no domain holds a signing secret. The secret is 32
  random bytes, base64url.
- It is listed on the file (`links`) for everyone who can open the section,
  with its maker, and any of them revokes it (`DELETE D/links/<id>`). A
  revoked link's row stays until its time is up, so revoking it again is the
  same answer; the sweep deletes rows past their time, revoked or not.
- A link goes with its file to another section, and is then served while its
  maker can open that one. A removed person's links, and their agents', are
  revoked.
- It is served while it is unexpired and unrevoked, its file is not deleted,
  and **its maker can still open the section**; otherwise `404`, the same for
  every reason. `GET` and `HEAD` only, with ranges, the headers of
  *Downloads* and `Cache-Control: private, no-store`; `?dl=1` asks for
  `attachment`.
- `kind: "view"` is the same link for an app's own player: a browser's
  viewer and downloads, the iPhone's video and its WebM web view. It lasts
  `DRIVE_VIEW_LINK_MS` (6 hours) whatever `hours` says, is listed nowhere and
  is never handed to anyone. An agent makes `download` links only. "Share" means sharing with
  people; this is a download link, and the CLI calls it a download address.
- Trap: a player asks for a video in many ranges, each a request of the
  account's day. Clients ask for ranges of ≥ 4 MB where the player lets them.

## Replacing a file

A person is asked only when their upload would bury a version they have not
seen. Every version is kept, so the question is only which version is
current. The checks run at an upload's start and again at its commit, in this
order, and the first that applies answers.

| # | Situation | For a person | For an agent |
| --- | --- | --- | --- |
| 1 | `{folder, name}` and no live file has the name | a new file, version 1 (`201`) | the same; with `ifRev`, `404` (sentence A1) |
| 2 | `{folder, name}` and a live file has it | `409 {code: "exists", file}` | goes on as `{file}` |
| 3 | `{file}` and the file is in Recently deleted | `409 {code: "deleted", file}`; with `restore: true` it is restored and this is its newest version | cannot happen: a path names no deleted file |
| 4 | the SHA-256 is the current version's | `200 {unchanged: true}` | the same |
| 5 | `force: true` | not sent by an app | a new version |
| 6 | `ifRev` is the current version's number | a new version | a new version |
| 7 | `ifRev` is another number | `409 {code: "unseen", file, current}`, asked again | `409 {code: "moved_on", …}` (A3) |
| 8 | no `ifRev`: the caller uploaded the current version, or their *seen* is at least it | a new version | — |
| 9 | no `ifRev`, anything else | `409 {code: "unseen", file, current}` | `409 {code: "needs_rev", …}` (A2) |

- `keepBoth: true` on any claim makes a new file beside the one named, under a
  "Keep both" name, with no question: `{file, keptBoth: true}`.
- A file renamed or moved meanwhile takes the version where it is now:
  `{file}` is its id, and the answer's `file` says its name and folder. The
  app's note says where when either differs from what it showed.
- Two uploads at the same moment: the second commit's batch finds the
  version it did not see and is answered row 7 or 9, its bytes still held.
- The first check a commit cannot do at the start is the SHA-256, when the
  start did not send one.
- Every `409` here carries `error`, a sentence, and `file` and `current:
  {version, by, byName, at, size}` when a file is there. For a person the
  sentence is the question without its time ("A file named logo.svg is
  already here.", "Maya deleted logo.svg.", "Maya uploaded a newer
  logo.svg."); the apps say their own, below.

**What a person is shown**, the same words on the Mac, in a browser and on
the iPhone (the app's own, `src/driveWords.ts` ⇄ `DriveWords.swift`: **change
both**), with the file's name, the person's name, a version number and a
time as the app says times:

| When | Words |
| --- | --- |
| Row 4 | Note: "logo.svg is already this version." |
| A new version | Note: "logo.svg updated to version 5", with **Show versions**. Moved meanwhile: "logo.svg updated to version 5, in Brand/2026." |
| Row 2, one file | "A file named logo.svg is already here." Below: "Replacing adds yours as its newest version. Every version is kept." Left to right: **Cancel**, **Keep both** (`keepBoth`), **Replace** (the default; the same upload with `{file}`; the rows above then apply) |
| Row 2, several | Title "3 of these 8 files are already here." Below: their names, and "The other 5 are uploading." A box "Do this for all 3", ticked. **Skip these**, **Keep both**, **Replace**. Unticked, each is asked as one file is. |
| Row 3 | "Maya deleted logo.svg 5 minutes ago." Below: "Your upload can bring it back, with yours as its newest version." **Restore it with your version** (`restore`), **Cancel** |
| Rows 7 and 9 | Title "Maya uploaded a newer logo.svg". Below: "Version 4, 12 minutes ago. You haven't opened it." Her version and yours side by side, each with its thumbnail (its icon when the type has none), size and time; yours is drawn from the file being uploaded and is the one outlined; hers has **Open**. **Make yours the newest** (the default; `ifRev` = the version shown), **Keep both**, **Cancel**. Footer: "Maya's version stays in the file's history either way." |
| Before a replace of a file documents use (phase 14) | Title "logo.svg is used in 4 documents." Below: "They will show your version from now on. Links pinned to a version keep theirs." **Cancel**, **Show the documents**, **Replace** |
| Before a delete of a file documents use (phase 14) | Title "Delete logo.svg?" Below, as a warning: "logo.svg is used in 4 documents. Their links will say it was deleted." then "It stays in Recently deleted for 30 days." **Cancel**, **Delete**. A delete of a file nothing uses asks nothing. |
| Kept both | Note: "Saved as logo 2.svg." |
| A delete | Note: "logo.svg moved to Recently deleted.", with **Undo** (`restore`) |
| A restore | Note: "logo.svg restored to Library/Brand." When a folder's other things stay deleted: "Restored palette.pdf. The rest of Old drafts stays in Recently deleted." |
| Make current | The new-version note: "logo.svg updated to version 6", with **Show versions** |
| Copy link | Note: "Link copied. Paste it into a note." |
| A new share | Note: "Shared pricing.pdf with Arjun." |
| Too large (`too_large`) | Title "intro.mov is too large", the answer's sentence, **OK** |
| Full (`full`) | Title "The Drive is full", the answer's sentence, **Show Recently deleted**, **OK** |
| A folder that holds a share (`shared`) | Title "Brand holds something shared", "Stop sharing it or move it out first.", **OK** |

*Cancel* is `DELETE D/uploads/<id>`. *Replace* is asked by the app from the
listing it holds before it starts an upload, and by the Worker at the commit
for what changed since.

**What an agent is told.** The Worker's `error` is the sentence, with times
in UTC, and one on another UTC day with its date ("2026-12-14 10:02", "on
2026-12-14 at 10:02"); `doklin` says the same sentence with the time as its
machine tells it, from the answer's fields. Row 4 is no refusal: its
sentence rides the `200` as `message`.

| | Sentence | Exit |
| --- | --- | --- |
| A1 | "Library/Brand/logo.svg is not there: it was moved, renamed or deleted since you got it. Find it with doklin drive ls, or put without --if-rev to make a new file." | 3 |
| A2 | "Library/Brand/logo.svg already exists (version 4, Maya, today 10:02). Put it again with --if-rev 4 to replace that version, or --force." | 5 |
| A3 | "Library/Brand/logo.svg moved on: Maya uploaded version 5 at 10:02. Get theirs beside yours (doklin drive get Library/Brand/logo.svg -o <another name>), make your change on it, then put it with --if-rev 5." The path in the command is quoted when it holds a space: `get` refuses to write over a local file that differs, and the agent's edited copy is one | 5 |
| A4 | `current`'s `409 {code: "moved_on"}`: "Library/Brand/logo.svg moved on: Maya uploaded version 6 at 10:02. Look at it (doklin drive versions), then revert with --if-rev 6." | 5 |
| Row 4 | "Library/Brand/logo.svg is already this version (version 4). Nothing was uploaded." | 0 |

Other `doklin drive` exits follow the documents': `3` a path that is not
there, `4` a missing scope, `5` every other `409`, `7` a worker without the
Drive, `1` a file too large, a full Drive and a damaged download.

**Version history.** `versions` lists number, who, when and size; any
version downloads (`v`). *Make current* (`current`) adds the old version as
the newest, naming its stored bytes again, and needs `ifRev`, the current
number the history showed.

## Moving, deleting, restoring

- **Rename and move inside a section** change the one row. A folder's move
  into itself is `400`; a name that is taken `409 {code: "exists"}` with
  "A file named logo.svg is already in Brand." Nothing is renamed to make
  room.
- **A move to another section asks first** in the apps, as a document's
  does, and says who will see the file there (below). It is one batch of
  rows and no byte (*Bucket*): the file's row and its versions, thumbnails,
  comments, *seen* rows and links take the other section, and both sections'
  `bytes` and `files` change. The id stays. A folder goes with everything
  live beneath it, by the same statements over its subtree. A name taken
  there is `409` before anything changes.
- **What was deleted from a folder stays behind when the folder moves to
  another section**: it is in the Recently deleted of the section it was
  deleted in, whose people deleted it, and never appears to the people of
  the other one. Its restore finds the folders above it gone from the
  section and lands at the section's top.
- **The move's question**: title "Move Partner kit to Library?" Below, who
  will see it and who does today: "Everyone in Boat Builder will see its 14
  files. Today only you, Maya and Arjun can." (a file: "will see it"; to a
  private library: its people's names, or "The 4 people in Growth team"; to
  My files: "Only you will see it."). **Cancel**, **Move to Library**. An
  agent's `move` says the same in `nowSeenBy`.
- **Delete** puts a file in Recently deleted: `deleted_at`, `deleted_by`,
  and `deleted_with` `''`. A folder's delete marks it and everything live
  beneath it in one batch (its files, then its folders), each with
  `deleted_with` = that folder, so Recently deleted shows the folder once
  and its restore brings back exactly what it took. Something deleted
  itself before its folder was keeps its own place in Recently deleted.
- A deleted file holds no name: another may be uploaded under it. `restore`
  puts a file back under its name, or a "Keep both" name when that is taken
  now, and answers which.
- **A restore never needs its folder restored first.** For each folder above
  the restored thing that is deleted, top down, it takes the live folder of
  that name in that place, or makes one (a new id, `by` the restorer). The
  restored file or folder leaves its `deleted_with`, so the deleted folder it
  came from stays in Recently deleted with the rest, and that folder's own
  restore brings back what is left. A deleted folder whose name is taken by
  then comes back under a "Keep both" name, as a file does, and the answer
  says it. The answer of a restore of something a folder's delete took
  carries `rest: {folder, files}`: that deleted folder's id and how many
  files stay in it, 0 when it was the last. A deleted folder's restore
  answers `restored: {folders, files}`, itself among the folders.
- `GET D/deleted` and an agent's `ls?deleted=1` list only what was deleted
  itself. Its first page also carries `shares`: the Drive shares deleted
  from the section (`share` + `folder` it sat in + `deletedAt`), which no
  other list names; the apps list them with **Restore**
  (`POST /api/spaces/<id>/restore`, *Sharing a folder or a file*). A file inside a deleted folder is reached by its path (an agent) or
  from the deleted folder's own listing (the apps: `GET D/list?folder=<deleted
  folder id>` lists what its delete took).
- An upload aimed at a deleted file is row 3 above; its restore remakes the
  folders above it the same way.

## Sharing a folder or a file (phase 4)

A Drive folder or one Drive file in a My files or a private library is
shared with people as a document's folder or a document is
([cloud-people-agents.md](cloud-people-agents.md), *Spaces*): it stays where
it is for its owner, and shows in *Shared with me* in the Drive of each
person it is shared with, never among their documents. Nothing in Library is
shared on its own: everyone has it.

- **A Drive share is a space of kind `drive`**, `s-<8 hex>`, minted by the
  device as a share is, in the same access tree (`spaces.parent`,
  `space_members`, `OPEN_CTE`). Its parent is a My files, a private library
  or a shared Drive folder; never Library, a document's share or a shared
  file. Its own kind keeps it out of everything that lists places for
  documents: the poll's spaces, the document tree, the documents' *Shared
  with me*, sync. **Trap:** a query that lists spaces without naming a kind
  must say `kind <> 'drive'`, or an app from before the Drive shows an empty
  shared folder.
- **Making one is a change of rows, never of bytes** (*Bucket*): `POST
  /api/spaces {id, kind: "drive", parent, item: {folder} | {file}, members}`
  (`driveShares.ts`) makes the space, moves what the folder holds that is
  live, with everything live beneath it, to the share's top, or the one file,
  into it (`space_id`), as a move to another section does, records where it
  sits, and puts its people on it, each told `shared`, in one batch. The
  shared folder's own row goes: the share is that folder now, under its name.
  What was deleted from it stays in its section's Recently deleted, as a
  move to another section leaves it. A share sitting in the folder or beneath
  it comes along, sitting where it was in the new share. Asked again by its
  maker, the same id, or the same item (`drive_mounts.item`) from another of
  their devices, is the same share with these people added; somebody else's
  id is `409 {code: "id_taken"}`. Its parent is `400` when it is Library, a
  document's share or a shared file, and the item `404` when it is not live
  there.
- **Where it sits** is its parent's to say: `drive_mounts`, the folder of
  the parent's Drive it shows in (`''` the top). Folders keep their ids, so
  moving that folder inside its section carries the share. **Its name is
  held there** as a file's or a folder's is: nothing else of that name is
  made, uploaded, renamed or moved there (`409 {code: "exists"}`), a restore
  takes a "Keep both" name, and the share's own rename, move and restore are
  refused or renamed the same way. The parent's `D/list` adds what sits in
  the folder it lists (`shares`), a shared file with its row, so its owner
  sees it among that folder's files, marked shared.
- **A shared file** holds that one file at its top and nothing else: an
  upload there is a new version of it; an upload by another name, "Keep
  both", a new folder and a move into it are `400` "A shared file holds that
  one file and nothing else." Renaming the file renames the share
  (`spaces.name`, in the same batch). Its file is deleted, moved to another
  section and restored only as the share (`/api/spaces/<id>`): `DELETE
  D/files/<id>` and its `move` there are `409 {code: "shared"}`. A shared
  folder's `spaces.name` is its name.
- **The share's own routes** are the documents' (`/api/spaces/<id>`), with
  `kind: "drive"` in its `space`: `PATCH {name}` renames it; `PATCH {folder,
  parent?}` moves it to that folder of the section it sits in, or of another
  section (`parent`: a My files, a private library or a shared Drive folder
  the caller can open, never one beneath the share); `DELETE` and `restore`;
  `PUT|DELETE members/<id>`. Its documents' routes (`files`, `blobs`…) are
  `404`: it has no file list.
- **Rights are a document share's**: anyone who can open it renames it,
  shares it with more people and stops sharing with one, themselves included,
  which is leaving it. Only somebody who can open the section it sits in
  moves it, deletes it and restores it; anyone else is `403` with the
  documents' sentence, "This is shared with you: only the people of the
  folder it sits in can move or delete it. You can leave it instead." A share shared with nobody stays a
  share. It is deleted, kept `DELETED_KEPT_MS` and restored as a document's
  share is, its restore at the top of its section when the folder it sat in
  is gone; one that holds no file, live or deleted, is erased at once.
- **A folder that holds a share** is not deleted or moved to another
  section: `409 {code: "shared"}` "Brand holds something shared. Stop sharing
  it or move it out first." (`drive_guard`, in the change's batch).
- **The Drive's places**: `GET /api/drive/places` → `{sections: [{space,
  kind, name, people}], shared: [share]}`, read when the Drive is shown.
  `sections` are Library (`kind` `library`, `space` `""`), the caller's My
  files (`private`, its id whether or not it is made yet) and their private
  libraries (`team`, with `people`). `shared` is what others shared with the
  caller and the caller cannot open through a section, oldest first; the
  Drive lists *Shared with me* only while it holds something.
- **Agents** reach one by `Shared with me/<name>/…`, named as a Mac names
  something shared (`shownNames`), and one their person reaches through its
  section by its place there: `My files/Work/Partner kit/…`. A shared file's
  path is the file's. They make, delete, rename and move no share and change
  nobody's access (`409 {code: "shared"}`), as with documents; what is in a
  shared folder they change as anywhere. A workspace agent is never on one.
- **Its bytes count in the section it sits in**: the storage view's
  `sections` include the shares in each.
- **Told**: each person newly put on one gets the documents' `shared` row,
  with `space_id` the share's id; its words are "Sherin shared “logo.svg”
  with you" or "Sherin shared “Brand” with you", and it opens in the Drive.
  The apps cannot name a Drive share from the poll, which never lists one,
  so `GET /api/notifications` gives such a row `name`, `drive: "folder" |
  "file"` and a shared file's `d-` id as `file`, and a phone's sealed push
  `drive` the same. The apps' row carries `drive: {space, file}` (`file`
  null for a folder): a shared file opens in the viewer, a shared folder is
  shown (`NotificationDrive`, engine ⇄ src/cloud.ts ⇄ Payloads.swift).
- A person removed from the workspace is off every Drive share; what they
  shared stays for the people it is shared with, as a document's does.
- **The dialog** is the documents' Share dialog (`ShareDialog.tsx` /
  `ShareSheet.swift`) with these words. Title "Share Partner kit". Hint: "It
  stays where it is. The people you pick find it under Shared with me in
  their Drive, and can open it, add versions and share it with others."
  Label "Share with", the people it is shared with below, the owner tagged
  "you · owner", each other person with **Stop sharing**. **Cancel**,
  **Share**. Stopping asks: "Stop sharing Partner kit with Maya?" "It leaves
  their Shared with me. Versions they uploaded stay in each file's history."
  **Cancel**, **Stop sharing**.
- **Share…** is offered in a My files, a private library and a shared
  folder, never in Library, where a file's Access line says "Everyone in
  Boat Builder". A shared folder or file shows the people mark beside its
  name where its owner keeps it. *Shared with me* lists each with "Maya
  shared it", and says above them: "Folders and files other people shared
  with you. They stay where their owner keeps them."

## Sent again

A Drive change marked `x-doklin-again: 1` is answered as it was the first
time (`cloud-worker/README.md`, *Sent again*). The clients send a Drive
change again as they do a document's.

| Change | Asked again |
| --- | --- |
| An upload's start | Makes a second upload; the first holds no part and the sweep drops it. |
| A part | Replaces the part: the same `{n, received}`. |
| A commit | **One version, marked or not**: a `done` upload answers the answer it stored (`drive_uploads.answer`), for the day its row is kept. A `stored` one skips R2 and writes its batch. |
| Dropping an upload | `204`, whether or not it was there. |
| Rename or move by id | The row already says so: answered as done. |
| An agent's `move` | Nothing at `from`, and what is at `to` was placed there by the same asker (`placed_by`) within `AGAIN_MS`: answered as moved, its links' rounds going on. Asked anew: `404`. |
| A move to another section | The rows already say so: answered `{file}` or `{folder}` where it is, marked or not. |
| Delete by id | Already deleted by the caller within `AGAIN_MS`: answered as deleted, a folder with the counts its delete took. Asked anew: `404`. |
| An agent's delete | Nothing at the path, and the same signer deleted a file or folder of that name there within `AGAIN_MS`: answered as removed. A dry run is still `404`. |
| Restore | A file or folder that is not deleted is answered as it is, marked or not. |
| A new folder | One of that name the caller made within `AGAIN_MS`: `201` with it. Asked anew: `409`. |
| Make current | The current version is `made_from` that version, by the caller, within `AGAIN_MS`: answered with it. |
| *Seen*, a setting, revoking a link, resolving a thread | Say what is to be so: the same answer every time. |
| A link | A second link; the one the caller made for that file and version within `AGAIN_MS` is revoked in its batch, since its address cannot be told twice. |
| A comment | The same author's same words within `AGAIN_MS`, as the last of the thread it answers or the one comment of a new thread: answered as said, written once. |

## File types (`src/driveTypes.ts`, the one table)

A file's row carries `kind` and `view`, so no client holds this table. A
client holds one icon per `kind` and one viewer per `view`.

| Extension | `kind` | Thumbnail | `view` |
| --- | --- | --- | --- |
| `png` `jpg` `jpeg` | `image` | Images | `image` |
| `gif` `webp` | `image` | Images; an animated one gets a still of its first frame | `image`, moving when animated |
| `heic` `heif` `tif` `tiff` | `image` | Images | `preview`: its larger thumbnail, with Download |
| `avif` `bmp` `ico` | `image` | none | `image` |
| `svg` | `vector` | `self`: the app draws the file | `svg`: drawn as an `<img>`, never framed |
| `pdf` | `pdf` | none | `pdf`: drawn by the app, never framed |
| `mp4` `mov` `webm` | `video` | Media Transformations, one frame | `video` |
| `m4v` `avi` `mkv` | `video` | none | `none` |
| `mp3` `wav` `m4a` `aac` `flac` `ogg` | `audio` | none | `audio`: played in place |
| `fig` `sketch` `psd` `ai` `eps` `xd` `indd` | `design` | none | `none` |
| `doc` `docx` `pages` `rtf` `txt` `md` `html` | `text` | none | `none` |
| `xls` `xlsx` `numbers` `csv` | `sheet` | none | `none` |
| `ppt` `pptx` `key` | `slides` | none | `none` |
| `zip` `tar` `gz` `7z` `rar` `dmg` | `archive` | none | `none` |
| `ttf` `otf` `woff` `woff2` | `font` | none | `none` |
| anything else | `file` | none | `none` |

- `view` `none` shows the file's thumbnail or icon with **Download**, and on
  the Mac **Open**, which hands the cached copy to the app made for it. So
  does a video the player cannot play.
- **Video** plays MP4, MOV and WebM. The iPhone plays WebM in a web view,
  since Quick Look and Apple's player cannot read it; it draws SVG and an
  animated WebP in the same web view, as an `<img>`; everything else it
  shows through Quick Look, PDF included. Phase 13 checks on a device first
  that Quick Look is not dependable for SVG and animated WebP, and keeps
  the web view for them only if so.
- **Thumbnails** (phase 9; `driveThumbs.ts`). Made after the commit has
  answered (`ctx.waitUntil`), from the stored object, once per version:
  - An image ≤ `DRIVE_IMAGE_THUMB_BYTES` (20 MB) through the Images binding
    (`IMAGES`), its own size read first (`info`, free). A video ≤
    `DRIVE_VIDEO_THUMB_BYTES` (100 MB) through Media Transformations
    (`MEDIA`), which gives its first frame as a JPEG fitting 1280 × 1280,
    made WebP by Images like a picture; Cloudflare refuses one longer than 10
    minutes. A video needs both bindings.
  - Two outputs, both WebP: a small one fitting 192 × 192, kept in D1
    (`drive_thumbs.small`, base64, only when ≤ `DRIVE_THUMB_SMALL_BYTES`,
    8,000) and sent with every listing; a larger one fitting 1280 × 1280 in
    the bucket (`drive-thumbs/…`), served by `preview`; the small one is made
    from the larger. Each output counts against Cloudflare's monthly
    allowance: two an image, three a video. One makes `THUMB_CALLS` (5)
    calls: the object, Cloudflare three times, the larger one put.
  - `thumb.state`: `none` the type has none, or the file is past the size;
    `self` an SVG ≤ `DRIVE_SVG_SELF_BYTES` (1,000,000): the app gets its
    bytes into the cache when its tile is first shown and draws it as an
    `<img>`, never framed, in the grid, the side panel and the replace
    question (a larger SVG is `none`); `pending` not made yet; `made`; `failed` Cloudflare could not read it
    (a MOV or a WebM it has no decoder for, a damaged picture: codes 9401,
    9402, 9412, 9413, 9432, 9520, 9523), **never tried again**, the icon
    stays; `later` Cloudflare refused because the month's allowance is used
    up (9422): tried again once the UTC month of `tried_at` has passed. Any
    other refusal (Cloudflare out of reach, the maker cut off) leaves it
    `pending`, taken again once `DRIVE_THUMB_PENDING_MS` (an hour) old; a
    second try that does no better is `failed`.
  - **What waits is taken** by the daily sweep (*The sweep*, 3) and by every
    commit that made one: after its own, up to `DRIVE_THUMBS_BESIDE` (2)
    more, so a month's backlog clears as people upload. One refused with
    9422 takes none beside it.
  - A binding the env lacks: every thumbnail is `none`, and nothing fails
    (the commit writes no row; one waiting is deleted when taken).
  - The two bindings are declared in `cloud-worker/wrangler.toml.example`,
    which is where a release reads its bindings from (`describeRelease`,
    `scripts/bundle-worker.mjs`: `[images]` and `[media]`, each `binding =`,
    and `[[ratelimits]]`), so a domain's next Update adds them; the setup
    prompt writes the same lines (`src/cloudPrompts.ts`).
    `verify-harness/cloudprompts.test.mjs` holds the setup prompt to the
    same lines.

## What the apps show

- **The switch**: "Documents | Drive" at the top of the sidebar on the Mac
  and in a browser. In Drive the sidebar lists Library, each private
  library (a lock) and My files with their folders, then Shared with me
  (only while it holds something), and Recently deleted at the foot with
  its count. On the iPhone and iPad, a Drive tab whose first screen lists
  the same places; Library says "Everyone in Boat Builder", a private
  library "4 people", My files "Only you".
- **A folder**: a grid or a list (Name, Version, Size, Updated, By), the
  choice kept per device; folders first. A tile shows the thumbnail or the
  icon with the extension, the name, and "v5 · 24 KB"; a video a play mark
  (its length shows in the viewer, from the player).
- **The dot**: a file whose `version` is past the caller's `seen`, and whose
  current version they did not upload, has a dot before its name. Its panel
  says "Maya uploaded version 5 12 minutes ago. You haven't opened it."
  `POST D/seen` clears it. An agent's upload shows the dot to its person too.
- **Selecting a file** opens its panel beside the grid: thumbnail, name,
  kind and size; **Open**, **Copy link**, **Share…** (*Sharing a folder or a
  file*), delete; **Versions**, newest first, the first tagged "Current",
  every other with **Make current** and a download; **Used in**, or "No
  document links to this file."; Where, Access and the SHA-256. On the
  iPhone a tap opens the viewer, and the same is the viewer's Details sheet.
  **Copy link** and **Used in** come with *Links* (phase 14).
- **Dropping files** on the window uploads into the folder shown: the pane
  is outlined with "Drop to upload to Brand". Dropping one file on a file's
  tile, its row or its Versions list is a new version of that file: the
  tile says "Drop to add version 6". The iPhone's **+** offers Photo
  Library, Files and New folder.
- **Uploads** show in a tray at the foot of the Drive: "Uploading 1 of 3",
  each file with "870 MB of 1.4 GB · 2 min left", **Pause** and cancel, and
  "2 waiting. Uploads carry on if you close this window, and pick up where
  they stopped." The tile shows the same progress. The iPhone shows one
  line above the tabs.
- **An empty folder**: "Nothing here yet" and "Drop files anywhere in this
  window, or choose Upload."
- **Recently deleted**: name, where it was, who deleted it and when, "18
  days left" (a warning colour at 3 or fewer), **Restore**. Above: "Deleted
  files stay here for 30 days and still count toward the Drive's limit. A
  folder comes back with everything it took."
- **A Drive link in a note** (phase 14) is a chip with the file's icon and
  name; a pinned one adds "v1". Hovering shows a card: thumbnail, name,
  "Version 5 · Library / Brand", **Show in Drive**; a pinned link whose file
  has moved on adds "A newer version exists."
- **The Cloud panel's Drive part** (the superadmin): "42.6 GB of 100 GB
  used" over one bar in three parts, Current versions, Older versions and
  Recently deleted (`states`), told apart by lightness; "Every version is
  kept. Deleted files leave on their own after 30 days."; **By section**
  (`sections`, then "Everyone's My files", then "Other private libraries"
  with no file count and the line "Private libraries you are not in are one
  line, with no names."); **By who uploaded** (`people`); **Limits**: "The
  Drive holds up to" and "The largest file it takes", in GB, with their
  bounds said beneath and **Save limits**; "Lock the bucket", tagged
  Recommended, with **Show me how**.
- **Tags and a description** (phase 17) in the panel, the viewer's Details
  and the iPhone's Details sheet, under the name and kind: the description
  ("Add a description" when there is none; a click edits it in place, with
  **Save** and **Cancel** and "86 of 1,000"), then the tags row — the
  documents' chips, menus, **New tag…** and **Edit…** (`TagsRow`, made to
  serve a file, never forked), and a file's own "+ Tag" — then the buttons.
  Below them **Created** and **Edited**, each with who, always shown: they
  are the file's Info; Edited says its version. The automatic four are
  these rows only, never chips.
- **The list view** gains a Tags column; a tile shows no tags.
- **The filter bar** (phase 17), under a folder's header: a box "Filter
  Brand" (words, and the search's typed tokens) and four chips, **Type**,
  **Tag**, **Person** (last edited by) and **Edited** (last edited). A filter
  looks in the folder and everything beneath it, as one flat grid or list
  with each file's place; a switch widens it to "The whole Drive". "3
  files", **Clear filters**; "No file here matches." with **Look in the
  whole Drive**. Nothing is saved: leaving the folder clears it.
- **Workspace search** lists two groups, Documents and Drive, each with its
  count, the group of the side it was opened from first; a switch **All |
  Documents | Drive**; one order menu. A Drive row: thumbnail, name, the
  description's matching line, "Library / Brand · v5 · 24 KB", "Edited 12
  min ago by Maya". It opens the viewer, whose Back says Search. Under them:
  "A Drive file is found by its name, its description and its tags. Words
  inside a file are not read." Offline the Drive group says "Drive files
  can't be searched offline."
- **The iPhone and iPad**: the Drive's folders gain the search box and the
  chips in one row (In Brand, Type, Tag, Person, Edited), each a sheet; the
  Search tab gains the Drive group and **All | Documents | Drive**.
- **A person tag on a file** tells the person once (*Tags, descriptions and
  search*), "Maya made you Owner of “logo.svg”", and opens the viewer.
- These words are the apps' own (`src/driveWords.ts` ⇄ `DriveWords.swift`:
  **change both**).

## The viewer

- **Opening.** On the Mac and the web a double-click, or Space on the
  selected file, opens it in the viewer; Esc or Back returns to its folder
  with the file selected. A Drive link in a note, a link card's button and
  a Drive mention open the viewer too, and its Back goes to the file's
  folder. On the iPhone and iPad a tap on a file opens the viewer.
- **The window.** The viewer takes the whole window: a bar (Back with the
  folder's name, the file's name, a Versions menu, "1 of 8", **Copy
  link**, download, on the Mac **Open**, and the side panel's switch), the
  stage, and a side panel 320 px wide that is **Comments** or **Details**:
  what the grid's panel holds, without its thumbnail — the description,
  the tags row, Created and Edited among it (phase 17). Opened from
  Workspace search, Back says Search and returns there.
- **Beside it.** ← and → and the two round buttons go to the previous and
  next file of the folder, in the order the folder shows. They never seek.
  The neighbours' previews are fetched ahead.
- **What shows first.** The small thumbnail at once, then the larger
  preview, then the file. A file still arriving says "Loading 12 of 48 MB".
- **`image` and `svg`**: fit to the stage. Zoom by + and −, pinch and
  ⌘-scroll, drag to pan, **Fit**, **Actual size** (0 and 1). The bar shows
  the percentage and the picture's size in pixels, read from the picture.
  A type that can be see-through (`svg`, `png`, `webp`, `gif`, `avif`) has
  **Backdrop**: Checks, Light, Dark, kept per device. An animated GIF or
  WebP moves and has no controls.
- **`preview`**: the larger thumbnail with "This is a preview. Download
  team-shoot.heic for the full picture."
- **`pdf`**: pages down the stage, a rail of page thumbnails that can be
  hidden, "Page 3 of 24", ↑ and ↓ a page, zoom and Fit, find (⌘F). The Mac
  and the web draw it themselves onto canvases (pdf.js, loaded only when a
  PDF is first opened, reading the file by ranges), never with the web
  view's own PDF viewer in a frame: that one differs between WKWebView and
  each browser, has no page rail or find of ours, and cannot sit under the
  viewer's bar and beside the comments. So no Drive bytes are ever framed.
  The iPhone keeps Quick Look for PDF.
- **`audio`**: the kind's tile, the name, and a player under it: play and
  pause (Space, K), the position, back and on 10 seconds (J, L), mute (M),
  speed. A file the player cannot play is `none`'s card, with "This Mac
  can't play song.flac." On the iPhone Apple's own controls.
- **`video`**: its preview as the poster, playing as it opens, with the
  sound as it was last left. Play and pause (Space, K), the position, back
  and on 10 seconds (J, L), mute (M), speed (1, 1.5, 2, 0.5), loop, full
  screen (F). On the iPhone Apple's own controls.
- **`none`**, and a video the player cannot play: the thumbnail or icon,
  the name, kind and size, one sentence, **Download**, and on the Mac
  **Open** as the main button. The sentences: "Doklin can't show Figma
  files. Open it in its app, or download it." (the web: "… Download it to
  open it."; the iPhone: "… Open it in another app, or save it to Files.",
  with **Open in…**); "This Mac can't play intro.mov. Open it in its app,
  or download it." (the web: "This browser can't play intro.mov. Download
  it to watch it.").
- **An older version.** The Versions menu, or a version's row in Details,
  shows that version in place, under "You're looking at version 4, from
  You." with **Back to version 5** and **Make current**. A link pinned to
  an older version opens the same way.
- **The iPhone and iPad.** Back, the name with "Version 5 · 1 of 6", and
  the share sheet above; Comments, Details, Copy link and New version
  below. A swipe left or right goes to the next file, a swipe down closes,
  a tap hides the bars. Comments and Details are one sheet with a switch,
  half height first; on the iPad it is the side panel. The Details half is
  what the grid's panel holds (Versions with **View** and **Make current**,
  Used in, Delete).
- **Keys.** While the viewer is open it handles its keys, so they never
  reach the editor's or the grid's. A box being typed in keeps its own (a
  comment's composer): none of the viewer's keys act there, and Esc puts
  the box away, never the viewer. **I** shows Details, **C** writes a
  comment.
- The viewer needs no route of its own: its Details change a file through
  the panel's (phase 17's `PATCH` and `tags` too). These words are the apps'
  own (`src/driveWords.ts` ⇄ `DriveWords.swift`: **change both**).

## Limits and settings (`limits.ts`)

`limits` gains one field, wherever `limits` is answered:

```
drive: {maxFileBytes, capBytes, partBytes}
```

- `maxFileBytes` (settings `drive.maxFile`, default `DRIVE_MAX_FILE_BYTES`,
  10,000,000,000) and `capBytes` (settings `drive.cap`, default
  `DRIVE_CAP_BYTES`, 100,000,000,000) are the superadmin's to set, in the
  Cloud panel on the Mac and in a browser and in Settings on the iPhone:
  `PUT /api/settings/drive`, either or both, whole numbers of bytes. Bounds:
  `partBytes ≤ maxFileBytes ≤ DRIVE_MOST_PARTS (10,000) × partBytes`,
  `capBytes ≥ DRIVE_MIN_CAP_BYTES` (1,000,000,000); outside them `400` and
  nothing is set: "The largest file the Drive takes is set between 50 MB and
  500 GB.", "The Drive holds at least 1 GB: set its limit to that or more.",
  and with neither "Say maxFileBytes, capBytes or both, in bytes." The first
  two are shown as they are in the Cloud panel, where sizes are typed in GB,
  so they name no unit to type in. A cap below what is stored is taken: uploads are refused until
  the Drive is under it. A stored value outside the bounds reads as the
  default.
- Every other number of the Drive is in `limits.ts` too (`DRIVE_MAX_FOLDERS`,
  `DRIVE_PAGE_ROWS`, the uploads' and the links' times, `DRIVE_SWEEP_CALLS`,
  `DRIVE_SWEEP_QUERIES`; from phase 17 `DRIVE_DESC_MAX`;
  from phase 9 `DRIVE_SVG_SELF_BYTES` and the thumbnails' sizes), the
  Worker's to apply; no client reads them (rule 8).
- They ride the read `limits` already makes of `settings`; D1 down → the
  defaults. `DriveLimits` is `wire.ts`'s and the engine's (`pace.rs`, where
  `drive` is absent from a worker without a Drive): **change both**. The
  browser version imports `wire.ts`'s type, the CLI keeps `limits` as the
  worker sent them, and the Mac and the iPhone read them through the engine:
  each shows the Drive's numbers in its own phase.
- Refusals, at an upload's start and at its commit:
  - `413 {code: "too_large", size, maxFileBytes}` "intro.mov is 12.4 GB. The
    largest file this workspace's Drive takes is 10 GB; its superadmin,
    Sherin, can change that."
  - `413 {code: "full", used, capBytes}` "This workspace's Drive is full: it
    holds 99.2 GB of 100 GB. Its superadmin, Sherin, can raise the limit, and
    files in Recently deleted still count."
- **The storage view** (`GET /api/drive/storage`, the superadmin; beside
  Cloudflare usage in the Cloud panel):

  ```
  {used, capBytes, states: {current, older, deleted},
   sections: [{space, kind: "library"|"team", name, bytes, files}], myFiles: {bytes, files},
   hidden: {bytes}, people: [{id, bytes}]}
  ```

  `used` is every section's bytes. `sections` are Library and the private
  libraries the superadmin is in; `myFiles` is everybody's My files as one
  line; `hidden` is every private library they are not in, **one line with
  no name, no count of files and no people**. `states` and `people` (by who
  uploaded, largest first) cover everything but `hidden`. Stored bytes are
  `deleted` when their file is in Recently deleted, `current` when its
  newest version names them (*Make current* names an older version's
  again), else `older`; each object is counted once.
  This is the one Drive route that reads over a section's versions, through
  D1's own sums (`GROUP BY`), never rows brought into the Worker; it is read
  when the panel is opened, never by a timer.

## Links (phase 14)

- **Copy link** on a Drive file is a document's link with the file's id:
  `https://doklin.cc/open#d=<domain>&w=<wsId>&s=<space id>&f=d-<12 hex>`, `s`
  absent for Library. **`&v=<n>` pins a version**: it opens that version and
  says when a newer one exists. Without it the newest opens.
- The `d-` prefix is what sends every reader of a link to the Drive: the
  Mac, the browser version (`/app#…&f=d-…`), the iPhone, `doklin`. `v` is a
  new key of the address set: `link.rs`, `site/public/open.html`,
  `src/pageLink.ts`, both `Info.plist`s, the entitlements, `cli/src/link.rs`
  and `Workspaces.isPageLink`, held together by `link.rs`'s tests: **change
  all of them together.**
- An id is looked for in every section the reader can open, the link's `s`
  first, as a document's is: a file keeps its id when it moves to another
  section.
- **In a note** a Drive link is a named link whose destination is the Copy
  link, `[logo.svg](https://doklin.cc/open#…)`, written by a paste or by
  dragging a file from the Drive into the note. The note's sidecar files it
  as a document's link is filed: `{"t":"link","id":<the destination, folded>,"file":"d-…"}`,
  folded being the link as Copy link writes it (keys in order, `d`
  lower-cased; [cloud.md](cloud.md) *Links*), the file always the one the
  link names. A pinned link is another destination, so another record of
  the same file. Its key leads to the file, never to a path (`keyTarget`'s
  `drive`), and a save or a move writes it back as it was.
  Clicking it opens the file in the Drive, never a browser.
- **Used in** lists the documents that link to a file, by the rule *Linked
  from* goes by ([cloud.md](cloud.md), *Links*): a link whose record names
  the file, or a Copy link of this workspace that names it. No path leads to
  a Drive file. The worker's index takes a Drive file as a target as it takes
  a document's (`targetsOf`, `linkersOf`, `search.ts` ⇄ the engine's
  `cloud_linkers`: **change both**); `usedIn` reads `links` by target and
  shows what the caller can open.
- **Used in** costs one look-up of `links` by target (`usedInOf`,
  `driveUsedIn.ts`), each answer catching the index up a little first in
  Library, the file's section and the caller's own My files, never waiting
  on it: a note nobody has searched since a Mac changed it is listed once the
  index has read it. An agent's `drive item` removal and its commits answer
  `usedIn` from the index as it is.
- **A rename** rewrites the words of every named link that showed the old
  name, and nothing else: the destination holds only ids, so the sidecar,
  the destination and every comment stay as written, and a link of another
  workspace is never touched. It goes in rounds as a document's move does
  (*The links around a move*): the rename's answer carries `links: {rewritten,
  left, next?, skipped?}` (`LinksAnswer`), and `POST D/links/words {file,
  from, to, after?}` goes on (an agent's `POST links` with the same body; its
  `move` answers the file's `id` beside `links`). The notes written are the
  ones *Used in* lists to the renamer, in every section they can open; one
  open on another device is left alone (`skipped`). A move changes no link.
- **Deleted.** While a file is in Recently deleted its link says so to
  anyone who can open its section, with *Restore*. After that, a section the
  reader cannot open, a purged file and a file that never was are **one
  answer**: "This file can't be opened. It was deleted, or it isn't shared
  with you."
- **For agents.** `GET find?workspace=&space=&file=d-…[&v=]` → `{path, drive:
  true, version?, deletedAt?}`, `404` alike for everything the agent cannot
  open. `GET links?path=<document>` lists a link to a Drive file in `from` as
  `{words, path, drive: true, version?}`, or `{words, closed: true}`; `to`
  never lists one, since a Drive file links to nothing. A Drive file's own
  *Used in* is `usedIn` in `doklin drive info`, which also gives its link.
  `doklin` takes a Drive link wherever a `doklin drive` command names a
  file; one given to a document's command, and a document's link given to a
  Drive command, are exit `2` with a sentence naming the other command.
- A Drive file put into a note (`![logo](link)`) is *Files in notes*; what a
  published page shows of it is *Published pages*. Nothing else serves Drive
  bytes without a sign-in or a link somebody made.

## Comments (phase 15)

```
GET    D/files/<id>/comments  {threads: [{id, version, resolved?: {by, at},
       comments: [{id, by, at, body, people?: [{name, id}]}]}]}: oldest thread first, each
       one's comments oldest first; a thread's `version` is its first comment's; a
       comment's `people` whom its @ names mean (the name folded), absent when none
POST   D/files/<id>/comments  {body, thread?, people?: [{name, id}]} → 201 {thread, comment,
       version, mentions?, newMentions?, notMentions?}
POST   D/comments/<thread>  {resolved: boolean} → {thread}: the thread as it is now
DELETE D/comments/<thread>  → {removed: <thread>}: the thread and every comment of it
```

- `404 {"error":"not found"}` for a file that is not there, in Recently
  deleted or not the caller's to open, and for a thread that is not one of
  the section's (a reply's id is no thread). `400` with a sentence for a body
  that is empty or only spaces, and for one over `DRIVE_COMMENT_CHARS`:
  "A comment is at most 10,000 characters; this one has 10,412." A reply to
  a resolved thread leaves it resolved.
- Resolving says what is to be so: a thread resolved already keeps who
  resolved it and when, and `{resolved: false}` clears both.
- A file's `threads` (*Shapes*) is absent when none is open.
- The agents' answers (*Agents*): `GET comments` is `{path, threads}`, each
  comment's `by` and a resolved thread's `by` with `byName`; `POST comments`
  is the device's answer plus `path`, and a dry run `200 {dryRun: true,
  path, thread?, version, mentions?, newMentions?, notMentions?}`, whom it
  would tell, nothing written; `comments/resolve` is `{thread, path}`, a dry
  run with `dryRun: true` and the thread as it would be. A thread named that
  is not the file's is `404` "Library/Brand/logo.svg has no thread c-…. See
  its threads with doklin drive comments."

- A thread is on the whole file, with replies. Anyone who can open the file
  reads, writes, resolves and removes one, as with a document's.
- A comment keeps the number of the file's current version when it was
  written (`version`); the apps show "on version 3" once a newer one exists.
- `body` is text as written, ≤ `DRIVE_COMMENT_CHARS` (10,000), with mentions
  as documents write them: `@` and a person's name ([architecture.md](architecture.md),
  *Mentions*). A Drive file has no sidecar, so whom a name means is the
  comment's own `people`, by the person-record rule: what an app's `@` list
  picked comes in `people`; a name typed by hand means the one person who has
  it (`uniqueNames`). The Worker writes the comment, so it counts the
  mentions itself, and answers `mentions`, `newMentions` and `notMentions`
  as an agent's document comment is answered.
- **A mention is the documents' notification**: a `notifications` row of
  kind `mention` with `space_id` the file's section, `file_id` its `d-` id
  and `actor` the writer; the same push through the relay. Its words are
  "Sherin mentioned you on logo.svg" (`notificationWords.ts`, and the apps'
  lists; the name read from `drive_files`). Every rule of a document's
  mention holds: only the person mentioned, never the writer, an agent's own
  person told like anybody, never an agent, nothing in a My files; the row
  shows only while its reader can open the section **and the file is not
  deleted**; the same person, actor and file again while unread moves `at`.
- A Drive mention opens the file in the viewer with its comments (phase 16).
- **The panel** (phase 16) lists threads oldest first, each a card with its
  replies, "on version 4" when the file has moved on, **Reply** and
  **Resolve**; resolved ones leave the list and are counted above it ("1
  resolved"). The composer is fixed at the bottom: "Comment, or @ to
  mention". The viewer's Comments switch carries `threads` as its count.
  On the Mac and the web: **Reply** opens a box in the thread's card; Enter
  is a new line and ⌘Enter (Ctrl elsewhere) sends; "on version 4" shows
  that version; **Delete thread** is in the card's menu and asks first; a
  thread that is resolved offers only **Reopen**; after a comment is written
  the panel says whom it told (`newMentions`) and which names mention nobody
  (`notMentions`, with the Worker's sentence), and a pick who cannot open
  the file is said before it is sent.
  The answer of `GET /api/notifications` needs no new field: the id's prefix
  says it, `space` is the section the file is in now (a row keeps the one it
  was written in) and `name` is the file's name, which no app's list holds.
- **Apps from before the Drive are not sent one**, since they could not open
  it: the release that ships the Drive is a mandatory one (`MINIMUM_APP`,
  `MINIMUM_IOS`, [release.md](release.md)), so the worker answers no such app
  (Sherin's call, 16 Dec). The same holds for Drive shares' `shared` rows.
- Nothing is sent for an upload, a new version or a delete.
- Agents: `read` reads comments, `comment` writes and resolves them.
- A file's comments move with it and are removed when it is purged, with
  its mentions; erasing a section removes the mentions of its files too. A
  removed thread takes its comments and leaves the mentions it told, as a
  document's removed comment does.
- `POST /api/notifications/mentions` passes over a `d-` id: a Drive file's
  mentions are the worker's to tell.

## Tags, descriptions and search (phase 17)

**The rule over all of it**: a Drive file takes the workspace's tags exactly
as a document does — the same list, kinds, values, `where` grammar, chips,
menus and sentences (`src/tags.ts` and its two ports) — and differs in one
thing only: a note's tags are lines of its text, a file's are rows (*D1*).
Not in this phase: saved views or smart folders, tags on folders, tagging
several files at once, reading the words inside a file, a generated
description.

```
PATCH D/files/<id>  {description} → {file}
POST  D/files/<id>/tags  {set: [{name, value | null, person?}], today?} → {file, told?: [member id]}
GET   /api/drive/search?q=&where=…&kind=&type=&in=<space>[:<folder>]&sort=&limit=&after=&today=&zone=
      → {files: [found], more, where}
POST  /api/drive/tags/rename  {name, to?, value?, toValue?} → 204
```

- **A description** is plain text, trimmed, newlines kept, at most
  `DRIVE_DESC_MAX` (1,000, `limits.ts`) characters; `""` clears it. Past it
  is `400` "A description is at most 1,000 characters; this one has 1,042."
  It may come with a rename in one `PATCH`. A deleted file is `404`.
- **`tags`** sets each named tag, or removes it (`null`), in one batch, as
  `POST tag` sets a note's (`cloud-people-agents.md`, *Tags*): a listed tag
  (`no_tag`), one of its values (`tag_value`), a date tag's day from any
  words `dayNamed` reads on `today`, written `2026-12-20`; a person tag's
  person by `person` (the member id the app's menu picked) or by a name
  exactly one person here has (`personRefusal`), or `me`; the automatic four
  refused. The refusals and their sentences are the documents' own. A deleted
  file is `404`. The file's row is answered as it is after.
- **Told once**: whom the change newly puts in a person tag (another person
  than the row named, or a new row) gets a `tagged` notification with the
  tag as the list spells it and `file_id` the file's `d-` id, in the change's
  batch (`tellOfFile`), by the rules of a mention on a file: never the
  caller (an agent's own person is told like anybody), never somebody who
  cannot open the file's section, nothing in a My files; again while unread
  moves its `at`. `told` is whom it told. Its words are the documents': "Maya
  made you Owner of “logo.svg”" (`notificationWords.ts`, "a file" where a
  document's says "a document"; the relay's line, the engine's `named`, the
  browser's list: **change all**); it shows while the file is live and its
  section open to the reader, as a Drive mention does (`DRIVE_MENTION`,
  `unread.ts`), and opens the file in the viewer.
- **The search** (`driveTags.ts`, as the rest of this) reads D1 alone: no
  catch-up, never `202`. It looks in every section with a Drive the caller can open (Library, their
  private libraries, their My files, the Drive shares they are on and what
  sits in all of those), or with `in` in that section's folder (`""` its top)
  and everything beneath it, the Drive shares sitting there and beneath
  included. Live files only.
  - `q` (one line) is found in the file's `search_text` row: its name or its
    description, folded. `where` is the documents' (repeatable, ≤ 8, ANDed,
    `listedFilters`' and `filterProblem`'s refusals, `me`, days on `today`
    and `zone`); Created, Created by, Edited and Edited by are held to the
    file's columns. `kind` (`DriveKind`, a word `driveTypes.ts` knows, else
    `400`) and `type` (an extension, any case, a leading dot or none) are
    parameters of their own, never `where` names, since a workspace may have
    a tag called Type. With none of `q`, `where`, `kind`, `type` and `in` it
    is `400` "Say what to search for.".
  - `sort` is `name`, `created`, `edited`, `size` or a listed tag (a choice
    tag by its values' order, a date by day, anything else by its words),
    `-` before it the other way; files without the tag last either way, then
    by name. Without it: the files whose name holds `q` first, then by name.
  - `limit` (default 50, at most `DRIVE_PAGE_ROWS`), `after` the files the
    pages before carried; `more` how many matched past this page. `where`
    says back how the filters were read, as the documents' (`[]` with none).
- **A browser's document search** (`GET /api/web/search`) takes `only=docs`
  or `only=drive` and `kind=`, `type=` (which mean `only=drive`), and answers
  `drive: [found]` and `driveMore` beside its documents on its first page
  (`after` absent), from the same `q` and `tag=` filters: with `only=drive`
  it catches no document index up and is never `202`. The Mac and the iPhone,
  which search documents on the device, ask `/api/drive/search` for the Drive
  part; offline they say "Drive files can't be searched offline."
- **Renaming a tag or a value** (`tags/rename`, a person's): the Drive
  files' rows of tag `name` (any case) are renamed `to`, and of its value
  `value` (any case) `toValue`, in every section, in D1 alone, one statement
  each, disclosing nothing. The apps' rename calls it between rewriting the
  notes and changing the list. Removing a tag or a value from the list
  rewrites nothing: the rows stay, unshown, as a note keeps its line.
- **Agents** (`agentDrive.ts`): `ls` with `where`, `kind`, `type` or `sort`
  lists the files of `dir` (with `deep=1` everything beneath; `dir` `""`
  with `deep=1` the whole Drive) through the search, `DRIVE_PAGE_ROWS` a
  page, `next` the count to pass as `after`; with `where`, `kind` or `type`
  it lists files only, with `sort` alone the folders too (on the first page).
  `where` is answered back. `tag` is `edit`, answered `{path, tags, set:
  [names set], removed: [names removed], told?: [names]}`; `describe` is
  `edit`, `{path, description}`; each with `dryRun` refuses what the change
  would and writes nothing. `info`'s file has `tags` and `description`.
- **The documents' `GET search`** (`agentDocs.ts`) answers `drive: [found +
  path, byName, createdByName]` and `driveMore` on its first page (`after`
  absent), from the same `q`, `dir` and `where` (`dir` read as a Drive
  path; one that is no Drive folder finds no file), `limit` each; `only=docs`
  or `only=drive` keeps to one, `kind=` and `type=` mean `only=drive`.
  `GET tags` and `POST tags` do not change: one list.

## Files in notes (phase 18)

A Drive file shows in a note in one of two forms, and the markdown says
which, so a person, the iPhone, `doklin` and an agent all read the same
text. Nobody has to write markdown: every way in below writes it.

- **Link**: `[logo.svg](<Copy link>)`, the chip of *Links*, inside a
  sentence.
- **Embed**: `![logo.svg](<Copy link>)` alone in its paragraph: a block in
  the note. What it shows is the file's `view` (the table below). A `!`
  link inside a sentence shows as a chip: an embed is always a block. An
  agent switches the form by adding or removing the `!`.
- The words are the file's name; a rename rewrites them as a link's are
  (*Links*). An embed is a link for every rule of *Links*: its record in the
  sidecar, *Used in* (`linksIn` ⇄ the engine's `links_in` take a picture
  whose address is a Drive link, and no other picture; `links-fixture.json`
  `written`), Following it opens the viewer. `&v=<n>` pins it.
- Resizing an embed by its corner keeps Crepe's ratio, written in the
  link's title as Crepe writes a picture's. Nothing else is written.

| `view` | In the note | Click |
| --- | --- | --- |
| `image` | The picture at its own size, never wider than the column. Animated GIF and WebP move; under Reduce motion a still, moving on hover | Viewer |
| `preview` (HEIC, TIFF) | The larger thumbnail, tagged "Preview" on hover | Viewer |
| `svg` | Drawn as an `<img>`, never inline and never framed | Viewer |
| `video` | A player in place: the preview as its poster with a play mark, the length once known; play, scrub, time, mute, speed, full screen. Never plays by itself, one plays at a time. ⤢ opens the viewer | Plays |
| `audio` | One line: play, the name, a scrub bar, the time, speed | Plays |
| `pdf` | One page at the column's width, "Page 1 of 24" and ‹ › to turn pages in place (pdf.js on the Mac and the web, PDFKit on the iPhone); never a scrolling frame | Viewer at that page (the iPhone's Quick Look, kept for PDF, opens at its first) |
| `none`, a video this device cannot play | **The file card**: the kind's tile (its icon, its colour, the extension), the name, "Figma file · 24 MB · v5 · Maya, 2 h ago", **Open** (the Mac, in its app) and **Download** | Viewer |

- Icons are Doklin's own line icons per kind, one colour per kind, the
  extension on the tile; never another company's logo. A kind is named by
  its words ("Figma file" is the kind's name and the extension).
- **The hover bar** over an embed: **Link | Preview** (**Link | Card** where
  the view has no preview), which writes or removes the `!`; Open in viewer,
  Copy link, Show in Drive.
- **Versions.** An embed without `v` shows the newest version: a new
  version shows in every note with no edit. One whose newest version the
  reader has not opened has the Drive's dot, and the hover bar says "Maya
  uploaded version 6". A pinned embed shows its version with a "v1" tag,
  and "A newer version exists".
- **States.** Loading: the small thumbnail at once, then the larger, then
  the file. Offline: the Mac's cached copy, else the thumbnail, else the
  card with "Offline". In Recently deleted: the card with "Maya deleted
  this file 2 days ago" and **Restore**. Not there for this reader: the
  card with "This file can't be opened. It was deleted, or it isn't shared
  with you." Uploading: below.
- Size: a picture, a video and a PDF page fill up to the column at their own
  ratio; the card and the audio line have one size each.

**Getting a file in** (each writes an embed on an empty line, a chip in a
sentence):

- **Dragged from the Drive** onto the note.
- **A Copy link pasted.** ⌘Z right after turns the embed into a chip (the
  paste is two steps of the history).
- **A file dropped or pasted from another app**, a screenshot among them:
  uploaded to the Drive and embedded. It goes to the note's section, in the
  Drive folder at the path of the note's folder there (`Library/Marketing/
  plan.md` → Library's Drive, `Marketing`), each folder made when missing;
  a name taken there is kept beside it as *Keep both* does (`keepBoth`), so
  a note never makes a version of another file. The upload starts before
  the embed is written, so the note links to the reserved id at once
  (*Uploading*); the block shows the local copy and "Uploading 12 of 48
  MB", with Pause and Cancel as the tray has. A refused start (a limit)
  writes nothing and says the worker's sentence. Cancel removes the block.
  A start over answered another id rewrites the open note's link.
- **Without dragging**: the slash menu's "Image, video or file" (found by
  image, video, file, pdf, drive too), the block handle's + and ⌘⇧U open a
  picker at the caret. **Drive**: a search box (the whole Drive, by
  `/api/drive/search`'s `q`: words typed take the place of the rows), Recent,
  then the sections and their folders, with thumbnails; Enter or a click embeds, ⌥ or
  "Insert as link" writes a chip. **Upload**: "Choose files…" or a drop,
  "Uploads to Library / Marketing" (the note's place, as a drop) with
  **Change**.
- **The iPhone and iPad**: a **+** in the bar above the keyboard offers
  Photos, Camera, Files and Drive; the first three upload as a drop does,
  Drive opens the picker as a sheet.

- The iPhone reads an embed natively in its reader (`Block.driveEmbed`),
  and its editor (`src/ios-editor/`) draws the Mac's blocks, its
  `backend.drive` answered by the app over the editor's bridge, the bytes
  from the app's own scheme as a note's pictures are.
- These words are the apps' own (`src/driveWords.ts` ⇄ `DriveWords.swift`:
  **change both**).

## Published pages (phase 19)

A published note shows its Drive files to anyone who opens the page, as the
note shows them in the app, drawn by the worker with no script of its own
(`cloud-worker/src/pageFiles.ts`; addresses and rendering in
[cloud-publishing.md](cloud-publishing.md)).

- **The one rule: a visitor gets a Drive file only when the published note
  itself puts it there**: an embed or a link in the note's text now, to a
  file of this workspace on this domain that is live in the page's own
  section or in Library, the two places a page takes its links from. A file
  in another private library, in My files or in a Drive share is the link's
  words, as an unpublished note is; so is one in Recently deleted. An id the
  note does not name is the page's 404, real or not. Unpublishing the page,
  removing the link or deleting the file stops it at once: every request
  checks the page's note and the file before any byte, kept at the edge or
  not.
- **Which version**: the newest, as the app shows it; a pinned link
  (`&v=<n>`) its own. A new version shows on every page with no re-publish.
- **Its address names the version**: `/<slug>/f/<file id>/<n>/<name>` and
  `/<slug>/p/<file id>/<n>` (the larger thumbnail); `/f/…` and `/p/…` under
  the root page. Any `n` but the one the page shows is a 404, so an address
  is bytes that never change: `Cache-Control: public, max-age=31536000,
  immutable`, kept in Cloudflare's cache under the version's id (whole
  versions up to 100 MB) once the page and the file are checked. Ranges,
  `?download` (`attachment`), `noindex`, no cookie read, the Drive's own
  `sandbox` and `nosniff`.
- **How each shows**, the embed's classes and kind colours the app's
  (`src/styles/driveEmbed.css`, read when the worker is built, as theme.ts
  reads tokens.css): a picture or an SVG at its own size, never wider than
  the column, at the embed's ratio (CSS `zoom`), and its larger thumbnail
  when the picture is over 2 MB (`PAGE_PICTURE_BYTES`), a click opening the
  whole one; HEIC and TIFF their larger thumbnail; a video a player with the
  thumbnail as its poster; audio one line; both `preload="none"`. A PDF and
  everything else is the file card: the kind's tile, the name, "PDF · 2 MB",
  **Open** (a PDF, in the browser's own viewer) and **Download**. A pinned
  one is tagged "v1". A page never names a person: a visitor is not in the
  workspace.
- In a sentence, a list item or a table's cell, a chip that opens the file
  (downloads one the browser can't show). Block or chip by the rule of
  *Files in notes* (`markEmbeds`, render.ts ⇄ src/driveEmbed.ts).
- **The page's cache**: a page is kept under its section's number, which a
  Drive change does not move, so a page that shows Drive files is kept with
  what it asked for and showed (`x-doklin-drive`, never sent out) and served
  from the cache only while the same files read the same: one batch of D1 a
  view. A page shows at most 40 Drive files (`PAGE_FILES_MAX`); the rest are
  their words.
- **Cost**: one request a file a visitor loads, and one a range a player
  asks for. Nothing preloads. There is no new limit; the Cloud panel's usage
  shows the day's requests.

## The sweep, erasing and the wipe

**The daily sweep** (`sweep.ts` calls `driveSweep.ts`) keeps its one cron
trigger. The documents' part makes ≤ `SWEEP_CALLS` (28) bucket calls a run
and the Drive's duties ≤ `DRIVE_SWEEP_CALLS` (16), in this order, each going
on the next day from where it stopped:

1. **Purge**: every file and folder deleted `DELETED_KEPT_MS` ago: the
   files deleted themselves, oldest first, then the files a folder deleted
   that long ago took, then that folder's rows once its delete holds no
   file. **A file with a version younger than that stays**, each version's
   own `at` checked, and the folder that took it with it. Bucket first, rows
   after: the objects its versions name that no other file's version names,
   its thumbnails, then its versions, thumbnail rows, comments, *seen* rows,
   links, its `tags` and `search_text` rows and its own row, and the section's bytes go down (its
   notifications from phase 15). One call to the bucket removes up to 500
   versions of one section, through `removeStored`, the one function that
   removes the Drive's stored bytes; R2 takes 1,000 keys a delete. A round
   with an object younger than the run has seen go asks for that one on its
   own first (the lock's trap, above), a call more.
2. **Uploads and links**: abandoned uploads dropped, `done` ones' rows
   removed (*Uploading*, 5); and, in the same batch, links' rows past their
   time deleted, revoked or not.
3. **Thumbnails** (phase 9): `pending` an hour old, then `later` once the
   month has turned, ≤ `DRIVE_SWEEP_THUMBS` (4) a run and `THUMB_CALLS`
   each, inside the Drive's calls and queries: read in the uploads' batch,
   written in the leftovers' read, so they cost no query of their own.
4. **Leftovers**: `drive_leftovers` keys removed through `removeStored`,
   the oldest first, since a lock lets the oldest go first.

The purge stops with six of the run's calls left and the uploads with two,
so a long purge starves no duty after it. Removing a key that is gone is no
error.

**One budget of D1 queries a run.** Workers Free answers
`D1_QUERIES_PER_INVOCATION` (50, `limits.ts`) D1 queries an invocation — a
statement run on its own is one, a batch is one — and refuses every query
past them. The whole run, documents' and Drive's, makes at most that many:
it runs on its database `metered` (`schema.ts`), so every round trip takes
one, the schema's check in a new isolate too, and one past the budget is
refused before it reaches D1. A refusal is a wall, never a way to stop: each
duty reads what it may still make and stops before a step it cannot finish,
going on the next day. Erasing what is over (`eraseSpace`, `dropMount`) is
given `ERASE_QUERIES` (20, `limits.ts`), the Drive's duties
`DRIVE_SWEEP_QUERIES` (15), and the sections' file lists, last, what is
left, one a list. Batch what can go together, so a step is one round trip:

- a purge round is its calls and one batch, which notes the keys the bucket
  refused, deletes the rows of what the call removed and the folders whose
  delete holds nothing more, and reads the next round's files; the purge's
  first query is the folders and the first files;
- the uploads are a read and one batch (their rows, the refused keys
  noted, the links, the thumbnails waiting read), the leftovers a read
  (after the thumbnails' writes) and a batch: the purge leaves them those
  four queries;
- `eraseDrive`'s round is one batch the same way: what the round took out
  deleted, what is left read;
- the run's first query is one batch: the notifications past their time
  deleted, the shares over and the unfilled documents read, with the
  section each sits in.

Every function a run calls that can loop on D1 takes what it may still make
(`Queries`) and plans by it; a request's callers pass none (`UNCOUNTED`),
but `DELETE /api/spaces/<id>`, whose erasing of a share or a library that
holds nothing runs `metered` on `ERASE_QUERIES` of its own and answers
`remaining: true` for the app to ask again. A Drive share sits in no file
list: its place (`drive_mounts`) goes with its rows, and nothing calls
`dropMount` for one.
Trap: `dropMount` is a commit, planned as one attempt (3 queries); one that
loses a race reads and writes again past erasing's share, and the duties
after it make fewer that day.

**A private library's Drive goes with it.** Deleting the library hides its
Drive (the gate); restoring it, and the superadmin taking it over, bring the
Drive back as it was, with nothing marked on any file. `eraseSpace` also
erases its Drive by its rows, batched as it is today: its open uploads
aborted, the objects and thumbnails its versions name that no other
section's version names (500 versions a call, their rows deleted as it
goes), then its `drive_` rows in the batch that deletes the section's own. **A section with a Drive file, live or deleted, holds something**: a
`DELETE /api/spaces/<id>` keeps it for its thirty days and never erases it at
once. A person's removal leaves their My files, and its Drive, as it leaves
their documents.

**Delete everything** (`POST /api/admin/wipe`) removes the Drive with the
rest: every open upload aborted, every object under `drive/` and
`drive-thumbs/`, and in its last round every `drive_`
table; settings `drive.maxFile` and `drive.cap` stay, as `plan` does. It is
the one caller that removes versions younger than 30 days. A round makes at
most 40 calls to the bucket: everything not under `drive/` first, then the
uploads and `drive/`. `drive/` goes a window of the listing at a time: a
list, one delete of the window, and the window listed again, since R2
passes over a held key among several without a word. What is still there
was held: passed over, not asked for again in that wipe, and counted: the
last answer carries `driveKept: <n>` when any stayed. Where the wipe is in `drive/` and its count are kept
between rounds in `settings` (`drive.wipe`), removed with the last round. The Worker cannot see a
lock, so the app's words never depend on one: *Delete everything…* always
says "If the bucket has a lock on Drive files, files younger than 30 days
stay in it until the lock lets go.", and with `driveKept` the teardown
prompt says the bucket is not empty yet and why (phase 12).

**A copy outside Cloudflare**: none ships with the Drive. The scheduled
export of [backup-hardening-plan.md](backup-hardening-plan.md) (item 3)
copies the Drive files added since its last run when it is built.

## Versions of the wire

- `WORKER_VERSION` moves once for the whole Drive, to the number after the
  one `main` has when the stack lands, and `/api/meta`'s `d1` to the Drive's
  step. Until then each phase leaves both at one above `main`'s.
- `MINIMUM_WORKER` stays: sync says nothing new, and documents keep syncing
  against a worker without the Drive (rule 7).
- Every later change to a route here moves `WORKER_VERSION` as any wire
  change does.

## Phases

Each phase is one pull request on the stack and updates this file first when
it changes a route, a shape, a table, a limit or a sentence.

| # | Phase | Builds | Where |
| --- | --- | --- | --- |
| 1 | Contract | this file | `docs/drive-plan.md`, `CLAUDE.md` |
| 2 | Worker: files and versions | the D1 step; Library's Drive: folders, list, info, uploads with resume, bytes with ranges, rename, move; versions, `ifRev`, *seen*, the commit and *Replacing a file*; *Sent again*; plan tests | `cloud-worker/src/drive.ts` (the routes), `driveFiles.ts`, `driveUploads.ts`, `driveBytes.ts`, `driveTypes.ts`, `agentDrive.ts`; `schema.ts`, `wire.ts`, `layout.ts`, `api.ts`, `web.ts`, `agentApi.ts`; `cloud-worker/test/run.mjs` |
| 3 | Worker: sections, deletes, limits | private libraries' and My files' Drives; delete, restore (folders above remade, an upload's row 3 too), Recently deleted; the sweep's duties; `eraseSpace` and the wipe; `limits.drive`, the settings, the storage view; links for other tools; moves to another section | `driveDeleted.ts`, `driveMoves.ts`, `driveLinks.ts`, `driveSweep.ts`, `driveStorage.ts`; `drive.ts`, `agentDrive.ts`, `agentPlace.ts`, `driveUploads.ts`, `sweep.ts`, `spaces.ts`, `members.ts`, `limits.ts`, `api.ts`, `web.ts`; `engine/src/cloud/pace.rs` |
| 4 | Worker: Drive shares | *Sharing a folder or a file*; the erase budget of `DELETE /api/spaces/<id>`; `info`'s pages and dry runs of `current` and `link` (asked by phase 6) | `driveShares.ts`; `spaces.ts`, `api.ts`, `drive.ts`, `driveFiles.ts`, `driveMoves.ts`, `driveDeleted.ts`, `driveUploads.ts`, `driveStorage.ts`, `agentDrive.ts`, `agentPlace.ts`, `notifications.ts`, `push.ts`, `sweep.ts`, `schema.ts`, `wire.ts` |
| 5 | CLI design | done: *The CLI*, above | this file |
| 6 | CLI | *The CLI*: the commands, the hash check, resumable uploads | `cli/src/drive.rs`; `args.rs`, `commands.rs`, `help.rs`, `link.rs`, `text.rs`; `verify-harness/drive-cli.mjs` |
| 7 | Engine | the Drive client the Mac and the iPhone share, the cache | `engine/src/cloud/drive.rs`, `drive_cache.rs`, `drive_uploads.rs`, `remote.rs`, `status.rs`, `mod.rs`, `engine.rs`, `pace.rs`; `engine/src/command.rs`; `src-tauri/src/cloud.rs` (`cloud_drive_*`) |
| 8 | App design | done: *What the apps show*, and the words in *Replacing a file*, *Moving* and *Sharing* | this file |
| 9 | Thumbnails | a check of both bindings on Sherin's domain first; then *File types*' thumbnails, and `self` for an SVG; `doklin drive info` says it | `driveThumbs.ts`; `driveFiles.ts`, `driveUploads.ts`, `driveSweep.ts`, `drive.ts`, `agentDrive.ts`, `env.ts`, `limits.ts`, `layout.ts`, `wire.ts`, `wrangler.toml.example`, `scripts/bundle-worker.mjs`, `src/cloudPrompts.ts`; `cli/src/drive.rs` |
| 10 | Viewer design | done: *The viewer*, above | this file |
| 11 | Mac and web: the Drive, with its viewer | Drive calls on `src/backend.ts`; *What the apps show* but the Cloud panel and *Links*' parts: the switch, folders with thumbnails, the panel, uploads, the questions, history, Recently deleted, sharing; *The viewer*, its Details panel without Comments, PDF drawn by the app, video by ranges | `src/drive.ts`, `src/driveWords.ts`, `src/Drive*.tsx`, `src/DriveViewer*.tsx`, the PDF renderer (pdf.js, a chunk loaded when a PDF is first opened); `src/mac/backend.ts`; `src/web/drive.ts` (through `src/web/http.ts`); `Sidebar.tsx`, `ShareDialog.tsx`; `cloud-worker/web/_headers` (the browser page's policy must let it show a `view` link's media) |
| 12 | Mac and web: Cloud panel | the limits, the storage view, the lock's recommendation, the teardown's warning | `src/CloudPanel.tsx`, `src/UsageView.tsx`, `src/cloudPrompts.ts`, `src/web/` |
| 13 | iPhone and iPad: the Drive, with its viewer | the Drive tab and all of phase 11 there: thumbnails, the viewer with its Details sheet, Quick Look, video and WebM through a `view` link, SVG and animated WebP in the web view (checked on a device first); the limits in Settings | `ios/Doklin/Drive*.swift`, `DriveViewer*.swift`, `ShareSheet.swift`; `ios/DoklinKit/Sources/DoklinKit/Models/Drive.swift`, `DriveWords.swift`, `Engine/` |
| 14 | Links | *Links*, above; in the apps' Drive, Copy link, Used in and the questions before replacing or deleting a file documents use | the address set; `engine/src/links/`, `src/docLinks.ts`, `noteLinks.ts`, `Markdown/Links.swift`, `verify-harness/links-fixture.json`; `search.ts`, `agentLinks.ts`, `agentDocs.ts`, `linkRewrite.ts`; its engine commands (`engine/src/cloud/drive.rs`, `engine/src/command.rs`, `src-tauri/src/cloud.rs`); the apps' Drive panel |
| 15 | Comments: worker and CLI | *Comments*, above | `driveComments.ts`; `notifications.ts`, `notificationWords.ts`, `push.ts`, `agentPeople.ts`; `cli/src/drive.rs` |
| 16 | Comments in the apps | the panel beside the viewer; Drive mentions opening from the Notifications list; the engine's comment commands | `src/DriveComments.tsx`, `src/Notifications.tsx`; `ios/Doklin/`; `engine/src/cloud/drive.rs`, `engine/src/command.rs`, `src-tauri/src/cloud.rs` |
| 17 | Search and tags | *Tags, descriptions and search*: the workspace's tags, kinds and filters on Drive files, descriptions, the four automatic properties, search, `ls --where`, `drive tag`, `drive describe`; the panel's and the viewer's Details, the filter bar, Workspace search's Drive group, the iPhone's | `driveTags.ts` (new), `search.ts`, `tagList.ts`, `agentDrive.ts`, `agentDocs.ts`, `webDocs.ts`, `drive.ts`, `driveFiles.ts`, `driveMoves.ts`, `driveShares.ts`, `driveUploads.ts`, `driveDeleted.ts`, `driveSweep.ts`, `notifications.ts`, `notificationWords.ts`, `push.ts`, `unread.ts`, `limits.ts`, `wire.ts`, `api.ts`; `cli/src/drive.rs`, `commands.rs`, `help.rs`; `engine/src/cloud/drive.rs`, `command.rs`, `src-tauri/src/cloud.rs`; `src/DriveDetails.tsx`, `DriveFilterBar.tsx` (new), `Drive*.tsx`, `WorkspaceSearch.tsx`, `TagsRow.tsx`, `src/drive.ts`, `src/web/drive.ts`, `driveWords.ts`; `ios/Doklin/Drive*.swift`, `SearchView.swift`, `TagsRow.swift`, `Models/Drive.swift`, `Models/Search.swift`, `DriveWords.swift` |
| 18 | Files in notes | *Files in notes*; `view: audio` and the viewers' audio; the reserved id (*Uploading*) | `driveTypes.ts`, `driveUploads.ts`, `noteLinks.ts` ⇄ `engine/src/links/written.rs`; `engine/src/cloud/drive_uploads.rs`, `src/web/drive.ts`; the editor (`src/driveEmbed*.ts`), the viewer; `ios/Doklin/`, `Markdown/Block.swift`, `src/ios-editor/` |
| 19 | Published pages with Drive files | *Published pages* | `pageFiles.ts`, `public.ts`, `pages.ts`, `render.ts` |
| 20 | Wrap-up | the lasting rules into the area docs, this file deleted, `main` merged, the release's `MINIMUM_APP` and `MINIMUM_IOS` raised to it (a required update), the stack landed | `docs/`, the minimums |

The order keeps rule 10: thumbnails and the viewer's design come before
either app's Drive, so a grid, a replace question and **Open** are built
once, in their final form. What a later phase adds to a screen (*Links*'
Copy link and Used in, comments) is left out until then, never faked.

Traps for whoever builds:

- `verify-harness/drive-*.mjs` are the harness's drivers ("drive" the verb).
  The Drive's own are `drive-thedrive.mjs` and `drive-thedrive-web.mjs`.
- The engine's Drive client is commands only, asked beside the engine's
  task, never part of a pass (`engine/src/cloud/drive.rs`): a pass must not
  wait on a 10 GB upload, and an upload must not wait on a pass. Phase 7
  builds the commands of phases 2–4; those of 14 and 16 come with them.
- The apps ask it through `cloud_drive_*` commands, each answering `{done}`
  or `{refused: {status, code, error, body}}`: a refusal an app asks a
  question about is told by its `code`, never by its words. Transfers are
  told by the events `cloud-drive-uploads`, `cloud-drive-uploaded` and
  `cloud-drive-loading`.
- The frontend never fetches: on the Mac every Drive call and every byte
  goes through the engine; in a browser through `src/web/http.ts`, the one
  module that does. A browser hashes while it sends with a streaming
  SHA-256 of its own, since `crypto.subtle.digest` takes a whole buffer.
- R2's multipart upload through the binding has no "list parts" and no
  copy: hence `drive_parts`, and keys that never name a section, so a move to
  another section copies nothing.
- Completing a multipart upload and writing its batch are two steps. The
  `stored` state is what makes a commit cut off between them safe to send
  again.
