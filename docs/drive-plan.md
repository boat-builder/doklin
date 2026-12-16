# The Drive — the plan (not built)

Not built. This file is the contract every phase of the Drive builds against: a
change to a route, a shape, a table, a limit or a sentence is made here first,
in the phase that needs it. Delete it once the Drive is built; its lasting
rules move to `cloud-worker/README.md`, `cloud.md`, `cloud-people-agents.md`,
`architecture.md` and `ios.md` (phase 23).

The Drive is built in 23 phases, stacked and never merged until the last, and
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
- **Links, thumbnails and a viewer, comments, then search and tags** come in
  that order (*Phases*).

## Rules

1. **Nothing of the Drive enters the documents' file list or the poll.** The
   `files` table, `GET|POST /api/files`, the poll and the engine's sync cycle
   never name a Drive file. Text sync works with D1's `drive_` tables empty,
   and the Drive is unavailable while D1 is down.
2. **Every Drive route sits behind the documents' gate** (`openSpace`,
   `OPEN_CTE`, `spaces.ts`): a section the caller cannot open, a file that is
   not there and an id that never was are one `404 {"error":"not found"}`. An
   agent reaches what its person reaches; a workspace agent Library and the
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
   nothing in the poll. Drive transfers count as bulk requests (`pace.rs`) and
   wait when bulk waits.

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
drive-thumbs/<file id>/<version id>   its larger thumbnail (WebP)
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
  one.
- **The bucket lock is optional and never checked** (the Worker cannot see
  it). Setup and the Cloud panel recommend a 30-day R2 lock on the prefix
  `drive/`, which covers every section's files.
- A delete a lock refuses is never an error to the caller: the key is noted
  (`drive_leftovers`) and the sweep tries again.

## D1

One step of `STEPS` (`schema.ts`) makes every `drive_` table, the number after
the one `main` has when the stack lands; each phase adds its tables to that
one step while the stack is unmerged. `space_id` `''` is Library, as in
`files`. All times are ms.

```sql
drive_sections ((space_id) PK, bytes, files)
    -- a section's Drive: the bytes its versions hold (each stored object once), its live
    -- and deleted files. Made by the first upload there. The cap is checked against SUM(bytes).
drive_folders ((space_id, id) PK, parent, name, name_key, by_id, at,
               placed_by, placed_at, deleted_at, deleted_by, deleted_with)
    -- parent '' = the section's top. placed_* = who last named or moved it (Sent again).
    -- deleted_with = the folder whose delete took this one with it, NULL when deleted itself.
    -- by (space_id, parent, name_key) WHERE deleted_at IS NULL, unique;
    -- by (space_id, deleted_at) WHERE deleted_at IS NOT NULL
drive_files ((space_id, id) PK, folder, name, name_key, ext, n, version_id, size, sha256,
             by_id, at, created_by, created_at, description,
             placed_by, placed_at, deleted_at, deleted_by, deleted_with)
    -- n, version_id, size, sha256, by_id, at = the current version's (edited, edited by);
    -- created_* = version 1's; description '' until phase 19.
    -- by (space_id, folder, name_key) WHERE deleted_at IS NULL, unique; by (id), unique:
    -- an id is the workspace's, whichever section holds it;
    -- by (space_id, deleted_at) WHERE deleted_at IS NOT NULL
drive_versions ((space_id, file, n) PK, id UNIQUE, size, sha256, stored, bytes, by_id, at, made_from)
    -- stored = '<file id>/<version id>' of the object that holds it; bytes = size when this
    -- row is the first to name that object, else 0 (what drive_sections.bytes sums);
    -- made_from = the number Make current took it from, else NULL. by (stored)
drive_seen ((member_id, space_id, file) PK, n)
    -- the newest version of the file this person opened or uploaded, on any device
drive_uploads ((id) PK, space_id, file, folder, name, size, sha256, r2_upload, by_id,
               started_at, touched_at, state, answer)
    -- id = the version it becomes; file = the file its key is under; folder, name = where it
    -- was aimed by name, both '' when it was aimed at a file; state open | stored (the bucket
    -- holds it whole, no version yet) | done; answer = the commit's, {status, body} as JSON.
    -- by (touched_at)
drive_parts ((upload, n) PK, etag, size)
drive_thumbs ((space_id, version) PK, file, state, small, w, h, tried_at)
    -- state pending | made | failed | later; small = the small thumbnail, base64 WebP, or
    -- NULL; w, h = the picture's own size when Cloudflare said it. by (state, tried_at)
drive_links ((hash) PK, id UNIQUE, space_id, file, n, kind, by_id, at, until, revoked_at)
    -- hash = sha256 of the link's secret; kind share | view. by (space_id, file); by (until)
drive_comments ((space_id, id) PK, file, thread, n, by_id, at, body, people,
                resolved_at, resolved_by)
    -- thread = the id of the comment that began it (its own for that one); n = the file's
    -- current version when it was written; people = JSON [{name, id}], whom its @names
    -- mean; resolved_* on the comment that began the thread. by (space_id, file, thread, at)
drive_mounts ((space_id) PK, parent, folder)
    -- a Drive share (spaces.kind 'drive'): the space it sits in and that Drive's folder ('' the top)
drive_leftovers ((key) PK, at)
    -- bucket keys nothing names any more that could not be removed yet
```

- A name taken by a file or by a folder is found by two point reads in the
  batch that would take it, and refused through `guard_fail` (`clash`), as a
  path is.
- `by_id` is a member's id, or an agent's.
- **For tags** (phase 19): a Drive file's tags are rows of the documents'
  `tags` table and its name and description a row of `search_text`, under its
  `d-` id, so one query answers notes and files. Its four automatic
  properties are `created_at`, `created_by`, `at` and `by_id` of its
  `drive_files` row. Nothing before phase 19 writes those two tables for a
  Drive file.
- Removing a person deletes their `drive_seen` rows and revokes the links
  they made; what they uploaded keeps their id, shown as somebody gone.

## Shapes

```
folder  = {id, parent, name, by, at, deletedAt?, deletedBy?}
file    = {id, space, folder, name, size, type, kind, view, version, sha256, by, at,
           createdBy, createdAt, description, thumb: {state, small?, w?, h?}, seen?,
           threads?, deletedAt?, deletedBy?}
version = {id, version, size, sha256, by, at, madeFrom?, thumb}
upload  = {id, file, size, partBytes, parts, received: [n], state}
link    = {id, kind, file, version, by, at, until, url?}
```

- `space` is `""` for Library. `type` is the extension; `kind` the icon to
  show and `view` how the viewer shows it (*File types*); `thumb.state` is
  `none | pending | made | failed | later`, with `small` (a `data:`-ready
  base64 WebP) when one was made.
- `version` is the current version's number; `seen` the caller's (a person
  only; absent for an agent, `null` when they saw none); `threads` the
  comment threads not resolved (from phase 17).
- An agent's answers also carry `path`, the literal path that starts with the
  section, and `byName`, `createdByName` (*Agents*).
- These are `wire.ts` types (`DriveFile`…) mirrored by the engine
  (`engine/src/cloud/drive.rs`), the app (`src/drive.ts`), the iPhone
  (`Models/Drive.swift`) and the CLI (`cli/src/drive.rs`): **change all**.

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
DELETE D/folders/<id>  → {deleted: {folders, files}}: it and everything in it, in one statement
POST   D/folders/<id>/restore  → {folder, restored: {folders, files}}: it and what its delete
       took; 409 {code: "parent_deleted"}
GET    D/list?folder=<id>[&after=]  {folder: {id, name, trail: [{id, name}]}, folders: [folder],
       files: [file], next?}: what is directly in it (`folder=` empty: the top), files by name,
       DRIVE_PAGE_ROWS (100) a page, each with its small thumbnail; `after` is the page
       before's `next`, and `folders` rides the first page alone
GET    D/deleted[?after=]  {folders: [folder], files: [file], next?}: Recently deleted, newest
       first: what was deleted itself, never what a folder's delete took with it
GET    D/files/<id>  {file, trail, usedIn: [{space, file, path}], usedInMore?, links: [link]}:
       usedIn = the documents the caller can open that link to it (phase 12; ≤ 50, then
       usedInMore: true); links = its unexpired share links
GET    D/files/<id>/versions[?after=]  {versions: [version], next?}: newest first, 100 a page
GET    D/files/<id>/bytes[?v=<n>]  the bytes (Downloads)
GET    D/files/<id>/preview[?v=<n>]  the larger thumbnail, image/webp; 404 none (phase 13)
PATCH  D/files/<id>  {name?, folder?} → {file, links?}: rename, or move inside the section;
       409 {code: "exists"}; links = the first round of a rename's links (phase 12)
DELETE D/files/<id>  → {file}, in Recently deleted
POST   D/files/<id>/restore  → {file}: where it was, under its name or, when that is taken, a
       "Keep both" name; 409 {code: "parent_deleted"}; a file that is not deleted is answered
       as it is
POST   D/files/<id>/current  {version, ifRev} → {file}: version's bytes as a new newest version
       (madeFrom); 409 {code: "moved_on"} when the current version is not ifRev
POST   D/files/<id>/move  {to: {space, folder}} → {file}: to another section
       (A move to another section)
POST   D/folders/<id>/move  {to: {space, folder}} → {folder}: the same, a folder
POST   D/seen  {file, version} → 204: the caller opened that version; never moves back
POST   D/uploads · GET|DELETE D/uploads/<id> · PUT D/uploads/<id>/parts/<n> ·
       POST D/uploads/<id>/commit   (Uploading)
POST   D/files/<id>/links  {kind: "share"|"view", version?, hours?} → 201 {link} with url
DELETE D/links/<id>  204: revoked, by anyone who can open the section
GET    D/files/<id>/comments · POST D/files/<id>/comments · POST|DELETE D/comments/<thread>
       (Comments, phase 17)
POST   D/links/words  {file, was, after?} → {rewritten, left, next?}: the next round of a
       rename's links (phase 12)
GET    /api/drive/open/<secret>/<name>  no bearer: a link's bytes (Links for other tools)
GET    /api/drive/storage  superadmin (`workspace.manage`): the storage view (Limits)
PUT    /api/settings/drive  superadmin (`workspace.manage`); {maxFileBytes?, capBytes?} →
       {limits}; 400 with a sentence outside the bounds
```

- A folder or a file under a deleted folder is `404` on every route but
  `deleted` and `restore`. A deleted file answers `GET D/files/<id>` (with
  `deletedAt`), its versions, its bytes and `restore` to anyone who can open
  its section, and nothing else.
- `restore` and *Recently deleted* are for anyone who can open the section,
  as a deleted file in a section is.
- `GET` changes nothing (a browser's rule, `ALSO`): that is why *seen* is a
  `POST` of its own. An app sends it when a person opens a file in the viewer
  or downloads it to open it; a commit records it for the uploader.

## Agents (`src/agentDrive.ts`; agent bearer only)

Under `/api/agent/drive/`, the same operations by path. A path is literal and
starts with its section, by the documents' rule (`agentPlace.ts`):
`Library/Brand/logo.svg`, `My files/…`, a private library by its name. A
section's own name is its Drive's top. `Shared with me/<name>/…` reaches a
Drive share, named as a Mac names something shared (`shownNames`); a
document's share is not there. A path in no section is told its choices as a document's is. Missing scope →
`403 {error, need, scopes}`. `dry=1` / `dryRun: true` on every change.

```
read:
GET  ls?dir=[&deep=1][&deleted=1][&after=]  {dir, folders: [folder], files: [file], next?};
     dir "" = {dir, sections: [{path, kind}]}, the sections with a Drive as the document API's
     tree names them; deep = everything beneath, by path, `after` then a count of files;
     `folders` rides the first page alone; deleted = that section's Recently deleted, each
     with its id
GET  info?path=[&v=<n>]  {file, versions: [version] (newest 20), usedIn: [{path}], links: [link],
     link, thumbnail?}: link = its Copy link (pinned with v; `link` and `v` from phase 12);
     thumbnail = its small one's data: address (phase 13)
GET  get?path=[&v=<n>]  the bytes + x-doklin-path, -file, -version, -sha256, -size, -name
POST link  {path, version?, hours?} → 201 {link} with url: a share link (it hands bytes
     outside, and an agent that reads could do the same)
GET  comments?path=  (phase 17)
edit:
POST   uploads  {path, size, sha256?, ifRev?, force?, dryRun?} → as D/uploads; a dry run →
       200 {dryRun: true, path, created, version}: what it would make. The path's folders
       are not made on the way: 404 "There is no folder Library/Brand/2026. Make it with
       doklin drive mkdir."
GET|DELETE uploads/<id> · PUT uploads/<id>/parts/<n> · POST uploads/<id>/commit {sha256, ifRev?,
       force?}
POST   folder  {path, dryRun?} → 201 {folder}: every folder of the path that is missing;
       409 {code: "exists"} when none is
POST   move  {from, to, dryRun?} → {kind: "file"|"folder", from, to, links?}; `to`
       ending in `/`, or a section's own folder, = into; a folder never onto another (409)
DELETE item?path=[&dry=1]  → {kind, path, files?, usedIn?}: a file, or a folder and all in it
POST   restore  {path} | {id} → {kind, path}: path = the newest deleted thing that had it
POST   current  {path, version, ifRev} → {file}
comment:
POST comments {path, body, thread?} · POST comments/resolve {path, thread, resolved}
     (phase 17)
```

- `read`, `edit` and `comment` are the documents' scopes; there is no `write`
  scope.
- `GET find` (`agentDocs.ts`) takes a Drive file's id too and answers
  `{path, drive: true}` (*Links*).
- An agent has no *seen*: it replaces with `ifRev` or `force`, and is never
  asked `keepBoth` or `restore`. Its uploads are `by` the agent, and never
  move its person's *seen*.
- A dry run of `folder` answers `{dryRun: true, path}` and of `move` the
  move's answer with `dryRun: true`; both refuse what the change would.
- The CLI is thin here too: `doklin drive ls | put | get | info | mv | rm |
  restore | link | mkdir | versions | comment | comments`, each one of these
  routes. Its words, its help and its output are phase 5's; this fixes what
  each does, `--if-rev <n>`, `--force`, `--dry-run`, `--json`, the answers'
  JSON (the shapes above, as the worker sends them) and the exit codes.

## Uploading

```
POST D/uploads  {file} | {folder, name}, size, sha256?, ifRev?, force?, keepBoth?, restore? →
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
   uploader's *seen*, the thumbnail's `pending` row (from phase 13; until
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
  never asks the Worker about one it holds. It is capped and evicts the
  least recently opened (phase 7 sets the cap; it is the client's, not a
  limit of the domain).
- **A served type comes from the Worker's table by extension, never from the
  uploader** (*File types*): an extension outside it is
  `application/octet-stream`, and `html` is `text/plain`, never a page. Every Drive response with file bytes carries
  `Content-Security-Policy: sandbox; default-src 'none'` and
  `Content-Disposition` (`inline` for a type the table views, else
  `attachment`), PDF excepted from the `sandbox` alone. Trap: the bytes are
  served from the origin the browser version signs in on; an SVG or an HTML
  file that ran there could act as its reader. For the same reason a browser
  never frames or navigates to a `blob:` of Drive bytes: `<img>`, `<video>`
  and a PDF only.
- Trap: a browser's cookie counts only on a request the app's own script made
  (`ownScript`), so `<img src>`, `<video src>` and a download by navigation
  cannot use these routes. A browser shows thumbnails from the listing and
  the preview by `fetch`, and plays, shows and downloads through a `view`
  link.

## Links for other tools (`driveLinks.ts`)

- `POST D/files/<id>/links {kind: "share", version?, hours?}` makes a link
  to one version (the current one unless said): `https://<domain>/api/drive/open/<secret>/<name>`.
  `hours` is 1 to `DRIVE_LINK_MOST_HOURS` (72), `DRIVE_LINK_HOURS` (24) when
  absent. The answer is the only time the address is told: D1 holds the
  secret's hash, who made it, when, and until when.
- **Recorded, not signed with a key**: a link that can be revoked has to be
  looked up anyway, and no domain holds a signing secret. The secret is 32
  random bytes, base64url.
- It is listed on the file (`links`) for everyone who can open the section,
  with its maker, and any of them revokes it (`DELETE D/links/<id>`).
- It is served while it is unexpired and unrevoked, its file is not deleted,
  and **its maker can still open the section**; otherwise `404`, the same for
  every reason. `GET` and `HEAD` only, with ranges, the headers of
  *Downloads* and `Cache-Control: private, no-store`; `?dl=1` asks for
  `attachment`.
- `kind: "view"` is the same link for an app's own player: a browser's
  viewer and downloads, the iPhone's video and its WebM web view. It lasts
  `DRIVE_VIEW_LINK_MS` (6 hours), is listed nowhere and is never handed to
  anyone. An agent makes `share` links only.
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
| Row 2, one file | "A file named logo.svg is already here." **Replace** (the same upload with `{file}`; the rows above then apply), **Keep both** (`keepBoth`), **Cancel** |
| Row 2, several | One question listing them, with "Do this for all". |
| Row 3 | "Maya deleted logo.svg 5 minutes ago." **Restore it with your version** (`restore`), **Cancel** |
| Rows 7 and 9 | Title "Maya uploaded a newer logo.svg". Below: "Version 4, 12 minutes ago. You haven't opened it." Her version and yours side by side (thumbnails from phase 13; until then name, size and time); hers has **Open**. **Make yours the newest** (the default; `ifRev` = the version shown), **Keep both**, **Cancel**. Footer: "Maya's version stays in the file's history either way." |
| Before a delete or a replace of a file documents use (phase 12) | "logo.svg is used in 4 documents." |
| Kept both | Note: "Saved as logo 2.svg." |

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
| A3 | "Library/Brand/logo.svg moved on: Maya uploaded version 5 at 10:02. Get it again with doklin drive get, then put with --if-rev 5." | 5 |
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
  does, and says who will see the file there. It is one batch of rows and
  no byte (*Bucket*): the file's row and its versions, thumbnails, comments,
  *seen* rows and links take the other section, and both sections' `bytes`
  and `files` change. The id stays. A folder goes with everything beneath
  it, by the same statements over its subtree. A name taken there is `409`
  before anything changes.
- **Delete** puts a file in Recently deleted: `deleted_at`, `deleted_by`. A
  folder's delete marks it and everything beneath it in one statement, each
  with `deleted_with` = that folder, so Recently deleted shows the folder
  once and its restore brings back exactly what it took.
- A deleted file holds no name: another may be uploaded under it. `restore`
  puts a file back under its name, or a "Keep both" name when that is taken
  now, and answers which. Something whose folder is deleted too is `409
  {code: "parent_deleted"}` "Restore the folder Brand first."
- An upload aimed at a deleted file is row 3 above.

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
  makes the space, moves the folder with everything beneath it, or the one
  file, into it (`space_id`), records where it sits, and puts its people on
  it, each told `shared`, in its batches. Asked again by its maker it is the
  same share (`sharedAlready`'s rule); somebody else's id is `409 {code:
  "id_taken"}`.
- **Where it sits** is its parent's to say: `drive_mounts ((space_id) PK,
  parent, folder)`, the folder of the parent's Drive it shows in (`''` the
  top). Folders keep their ids, so moving that folder inside its section
  carries the share. The parent's `D/list` adds what sits in the folder it
  lists: `shares: [{id, kind: "folder" | "file", name, people, file?}]`, a
  shared file with its row, so its owner sees it among that folder's files,
  marked shared.
- **A shared file** holds that one file at its top and nothing else: an
  upload there is a new version of it, and a name of its own is `400`.
  Renaming the file renames the share (`spaces.name`, in the same batch). A
  shared folder's `spaces.name` is its name.
- **Rights are a document share's**: anyone who can open it renames it,
  shares it with more people and stops sharing with one, themselves included,
  which is leaving it. Only somebody who can open the section it sits in
  moves it inside that section, deletes it and restores it; anyone else is
  `403` with the sentence that says to leave it instead. A share shared with
  nobody stays a share. It is deleted, kept `DELETED_KEPT_MS` and restored as
  a document's share is; one that holds nothing is erased at once.
- **A folder that holds a share** is not deleted or moved to another
  section: `409 {code: "shared"}` "Brand holds something shared. Stop sharing
  it or move it out first."
- **The Drive's places**: `GET /api/drive/places` → `{sections: [{space,
  kind, name, people}], shared: [{id, kind: "folder" | "file", name, owner,
  above}]}`, read when the Drive is shown. `shared` is what others shared
  with the caller and the caller cannot open through a section; the Drive
  lists *Shared with me* only while it holds something.
- **Agents** reach one by `Shared with me/<name>/…`. They make, delete and
  move to another section no share and change nobody's access (`409 {code:
  "shared"}`), as with documents. A workspace agent is never on one.
- **Its bytes count in the section it sits in**: the storage view's
  `sections` include the shares in each.
- **Told**: each person newly put on one gets the documents' `shared` row,
  with `space_id` the share's id; its words are "Sherin shared logo.svg with
  you" or "Sherin shared Brand with you", and it opens in the Drive.
- A person removed from the workspace is off every Drive share; what they
  shared stays for the people it is shared with, as a document's does.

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
| A move to another section | The rows already say so: answered `{file}` where it is. |
| Delete by id | Already deleted by the caller within `AGAIN_MS`: answered as deleted. Asked anew: `404`. |
| An agent's delete | Nothing at the path, and the same signer deleted a file or folder of that name there within `AGAIN_MS`: answered as removed. A dry run is still `404`. |
| Restore | A file that is not deleted is answered as it is, marked or not. |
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
| `svg` | `vector` | none | `svg`: drawn as an `<img>`, never framed |
| `pdf` | `pdf` | none | `pdf` |
| `mp4` `mov` `webm` | `video` | Media Transformations, one frame | `video` |
| `m4v` `avi` `mkv` | `video` | none | `none` |
| `mp3` `wav` `m4a` `aac` `flac` `ogg` | `audio` | none | `none` |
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
  since Quick Look and Apple's player cannot read it; everything else it
  shows through Quick Look.
- **Thumbnails** (phase 13; `driveThumbs.ts`). Made after the commit has
  answered (`ctx.waitUntil`), from the stored object, once per version:
  - An image ≤ `DRIVE_IMAGE_THUMB_BYTES` (20 MB) through the Images binding
    (`IMAGES`). A video ≤ `DRIVE_VIDEO_THUMB_BYTES` (100 MB) through Media
    Transformations (`MEDIA`), which gives the frame at thumbnail size;
    Cloudflare refuses one longer than 10 minutes.
  - Two outputs, both WebP: a small one fitting 192 × 192, kept in D1
    (`drive_thumbs.small`, base64, only when ≤ `DRIVE_THUMB_SMALL_BYTES`,
    8,000) and sent with every listing; a larger one fitting 1280 × 1280 in
    the bucket (`drive-thumbs/…`), served by `preview`. Each output counts
    against Cloudflare's monthly allowance.
  - `thumb.state`: `none` the type has none, or the file is past the size;
    `pending` not made yet; `made`; `failed` Cloudflare could not read it
    (a MOV or a WebM it has no decoder for, a damaged picture), **never
    tried again**, the icon stays; `later` Cloudflare refused because the
    month's allowance is used up: the sweep tries again once the UTC month
    of `tried_at` has passed. The sweep also takes a `pending` an hour old.
  - A binding the env lacks: every thumbnail is `none`, and nothing fails.
  - The two bindings are declared in `cloud-worker/wrangler.toml.example`,
    which is where a release reads its bindings from (`describeRelease`,
    `scripts/bundle-worker.mjs`, which reads only `[[ratelimits]]` today:
    teach it these two), so a domain's next Update adds them.
    `verify-harness/cloudprompts.test.mjs` holds the setup prompt to the
    same lines.

## Limits and settings (`limits.ts`)

`limits` gains one field, wherever `limits` is answered:

```
drive: {maxFileBytes, capBytes, partBytes}
```

- `maxFileBytes` (settings `drive.maxFile`, default `DRIVE_MAX_FILE_BYTES`,
  10,000,000,000) and `capBytes` (settings `drive.cap`, default
  `DRIVE_CAP_BYTES`, 100,000,000,000) are the superadmin's to set, in the
  Cloud panel on the Mac and in a browser and in Settings on the iPhone:
  `PUT /api/settings/drive`. Bounds: `partBytes ≤ maxFileBytes ≤ 10,000 ×
  partBytes`, `capBytes ≥ 1,000,000,000`; outside them `400` with a
  sentence. A cap below what is stored is taken: uploads are refused until
  the Drive is under it.
- They ride the read `limits` already makes of `settings`; D1 down → the
  defaults. `Limits` is a contract (`wire.ts` ⇄ `pace.rs` ⇄ `cli/src/usage.rs`
  ⇄ `src/cloud.ts` ⇄ the iPhone's `Payloads.swift`): **change all**.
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
   sections: [{space, kind, name, bytes, files}], myFiles: {bytes, files},
   hidden: {bytes}, people: [{id, bytes}]}
  ```

  `used` is every section's bytes. `sections` are Library and the private
  libraries the superadmin is in; `myFiles` is everybody's My files as one
  line; `hidden` is every private library they are not in, **one line with
  no name and no people**. `states` and `people` (by who uploaded) cover
  everything but `hidden`. A version is `deleted` when its file is in
  Recently deleted, `current` when it is its file's newest, else `older`.
  This is the one Drive route that reads over a section's versions, through
  D1's own sums (`GROUP BY`), never rows brought into the Worker; it is read
  when the panel is opened, never by a timer.

## Links (phase 12)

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
  as a document's link is filed: `{"t":"link","id":<the destination, folded>,"file":"d-…"}`.
  A pinned link is another destination, so another record of the same file.
  Clicking it opens the file in the Drive, never a browser.
- **Used in** lists the documents that link to a file, by the rule *Linked
  from* goes by ([cloud.md](cloud.md), *Links*): a link whose record names
  the file, or a Copy link of this workspace that names it. No path leads to
  a Drive file. The worker's index takes a Drive file as a target as it takes
  a document's (`targetsOf`, `linkersOf`, `search.ts` ⇄ the engine's
  `cloud_linkers`: **change both**); `usedIn` reads `links` by target and
  shows what the caller can open.
- **A rename** rewrites the words of every named link that showed the old
  name, and nothing else: the destination holds only ids. It goes in rounds
  as a document's move does (*The links around a move*): the rename's answer
  carries `links: {rewritten, left, next?}` (`LinksAnswer`), and `POST
  D/links/words` (an agent's `POST links`) goes on. A move changes no link.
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
- Pictures in notes (`![logo](link)`, phase 20) and what a published page may
  fetch (phase 21) get their own design passes; nothing here serves Drive
  bytes without a sign-in or a link somebody made.

## Comments (phase 17)

```
GET    D/files/<id>/comments  {threads: [{id, version, resolved?: {by, at},
       comments: [{id, by, at, body}]}]}: oldest thread first
POST   D/files/<id>/comments  {body, thread?, people?: [{name, id}]} → 201 {thread, comment,
       version, mentions?, newMentions?, notMentions?}
POST   D/comments/<thread>  {resolved: boolean} → {thread}
DELETE D/comments/<thread>  → {removed}
```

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
- A Drive mention opens the file in the Drive with its comments (phase 18).
  The answer of `GET /api/notifications` needs no new field: the id's prefix
  says it.
- **Apps from before the Drive are not sent one**, since they could not open
  it: the release that ships the Drive is a mandatory one (`MINIMUM_APP`,
  `MINIMUM_IOS`, [release.md](release.md)), so the worker answers no such app
  (*Open for Sherin*, 1).
- Nothing is sent for an upload, a new version or a delete.
- Agents: `read` reads comments, `comment` writes and resolves them.
- A file's comments move with it and are removed when it is purged.

## The sweep, erasing and the wipe

**The daily sweep** (`sweep.ts` calls `driveSweep.ts`) keeps its one cron
trigger. `SWEEP_CALLS` goes from 40 to 28 and the Drive's duties make
≤ `DRIVE_SWEEP_CALLS` (16) bucket calls a run, in this order, each going on
the next day from where it stopped:

1. **Purge**: every file and folder deleted `DELETED_KEPT_MS` ago, oldest
   first. Bucket first, rows after: the objects its versions name that no
   other file's version names, its thumbnails, then its versions, thumbnail
   rows, comments, *seen* rows, links, notifications and its own row, and the
   section's bytes go down. R2 takes 1,000 keys a delete.
2. **Uploads**: abandoned ones dropped, `done` ones' rows removed
   (*Uploading*, 5).
3. **Leftovers**: `drive_leftovers` keys removed; one a lock still refuses
   stays.
4. **Links**: expired and revoked rows deleted.
5. **Thumbnails**: `later` once the month has turned and `pending` an hour
   old, ≤ `DRIVE_SWEEP_THUMBS` (4) a run.

**A private library's Drive goes with it.** Deleting the library hides its
Drive (the gate); restoring it, and the superadmin taking it over, bring the
Drive back as it was, with nothing marked on any file. `eraseSpace` also
erases its Drive by its rows, batched as it is today: its open uploads
aborted, the objects and thumbnails its versions name that no other
section's version names, then its `drive_` rows. **A section with a Drive file, live or deleted, holds something**: a
`DELETE /api/spaces/<id>` keeps it for its thirty days and never erases it at
once. A person's removal leaves their My files, and its Drive, as it leaves
their documents.

**Delete everything** (`POST /api/admin/wipe`) removes the Drive with the
rest: every open upload aborted, every object under `drive/` and
`drive-thumbs/`, and in its last round every `drive_`
table; settings `drive.maxFile` and `drive.cap` stay, as `plan` does. It is
the one caller that removes versions younger than 30 days. An object a
bucket lock refuses is passed over, not asked for again in that wipe, and
counted: the last answer carries `driveKept: <n>`. The Worker cannot see a
lock, so the app's words never depend on one: *Delete everything…* always
says "If the bucket has a lock on Drive files, files younger than 30 days
stay in it until the lock lets go.", and with `driveKept` the teardown
prompt says the bucket is not empty yet and why (phase 10).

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
| 3 | Worker: sections, deletes, limits | private libraries' and My files' Drives; delete, restore, Recently deleted; the sweep's duties; `eraseSpace` and the wipe; `limits.drive`, the settings, the storage view; links for other tools; moves to another section | `driveSweep.ts`, `driveStorage.ts`, `driveLinks.ts`; `sweep.ts`, `spaces.ts`, `limits.ts`, `roles.ts` |
| 4 | Worker: Drive shares | *Sharing a folder or a file* | `driveShares.ts`; `spaces.ts`, `mounts.ts`, `notifications.ts`, `notificationWords.ts`, `agentPlace.ts` |
| 5 | CLI design | every `doklin drive` command's words, output and help, tried on a fresh agent | a prototype, then this file |
| 6 | CLI | the commands, the hash check, resumable uploads | `cli/src/drive.rs`; `args.rs`, `commands.rs`, `help.rs`, `link.rs`; `verify-harness/drive-cli.mjs` |
| 7 | Engine | the Drive client the Mac and the iPhone share, the cache | `engine/src/cloud/drive.rs`, `drive_cache.rs`; `engine/src/command.rs`; `src-tauri/src/cloud.rs` (`cloud_drive_*`); `pace.rs` |
| 8 | App design | one prototype for the Mac, the web and the iPhone | a prototype, then this file |
| 9 | Mac and web: the Drive | Drive calls on `src/backend.ts`; the view, uploads, the questions, history, opening, Recently deleted | `src/drive.ts`, `src/driveWords.ts`, `src/Drive*.tsx`; `src/mac/backend.ts`; `src/web/drive.ts` (through `src/web/http.ts`); `Sidebar.tsx` |
| 10 | Mac and web: Cloud panel | the limits, the storage view, the lock's recommendation, the teardown's warning | `src/CloudPanel.tsx`, `src/UsageView.tsx`, `src/cloudPrompts.ts`, `src/web/` |
| 11 | iPhone and iPad | the Drive tab and all of phase 9 there; the limits in Settings | `ios/Doklin/Drive*.swift`; `ios/DoklinKit/Sources/DoklinKit/Models/Drive.swift`, `DriveWords.swift`, `Engine/` |
| 12 | Links | *Links*, above | the address set; `engine/src/links/`, `src/docLinks.ts`, `noteLinks.ts`, `Markdown/Links.swift`, `verify-harness/links-fixture.json`; `search.ts`, `agentLinks.ts`, `agentDocs.ts`, `linkRewrite.ts` |
| 13 | Thumbnails | a check of both bindings on Sherin's domain first; then *File types*' thumbnails | `driveThumbs.ts`; `env.ts`, `wrangler.toml.example`, `scripts/bundle-worker.mjs`, `update.ts`, `src/cloudPrompts.ts` |
| 14 | Viewer design | the viewer, with room for comments | a prototype, then this file |
| 15 | Viewer on the Mac and the web | thumbnails in the grid, the viewers, video by ranges | `src/DriveViewer*.tsx`; `cloud-worker/web/_headers` (the browser page's policy must let it show a `view` link's media) |
| 16 | Viewer on the iPhone | thumbnails, Quick Look, video and WebM through a `view` link | `ios/Doklin/DriveViewer*.swift` |
| 17 | Comments: worker and CLI | *Comments*, above | `driveComments.ts`; `notifications.ts`, `notificationWords.ts`, `push.ts`, `agentPeople.ts`; `cli/src/drive.rs` |
| 18 | Comments in the apps | the panel beside the viewer; Drive mentions opening from the Notifications list | `src/DriveComments.tsx`, `src/Notifications.tsx`; `ios/Doklin/` |
| 19 | Search and tags | after *Person, date and automatic tags* is on `main`, and a design pass: the workspace's tags, kinds and filters on Drive files, descriptions, the four automatic properties, search, `ls --where` | `search.ts`, `tagList.ts`, `agentTags.ts`, `webTags.ts`; the apps' search |
| 20 | Pictures in notes | after a design pass | the editor, `src/docLinks.ts`, the iPhone's reader |
| 21 | Published pages with Drive pictures | what a visitor may fetch, and its public route | `public.ts`, `pages.ts`, `render.ts` |
| 22 | Automatic descriptions (optional) | its own design first | — |
| 23 | Wrap-up | the lasting rules into the area docs, this file deleted, `main` merged, the stack landed | `docs/` |

Traps for whoever builds:

- `verify-harness/drive-*.mjs` are the harness's drivers ("drive" the verb).
  The Drive's own are `drive-thedrive.mjs` and `drive-thedrive-web.mjs`.
- The engine's Drive client is commands only (`EngineCmd`), never part of a
  pass: a pass must not wait on a 10 GB upload, and an upload must not wait
  on a pass.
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

## Open for Sherin

1. **The Drive's release as a mandatory one** (needed by phase 4). The
   design says apps from before the Drive are not sent Drive notifications.
   The simplest way to
   keep that is to make the release that ships the Drive mandatory, as this
   plan assumes. The other way is for the worker to leave Drive mentions and
   Drive shares' `shared` rows out of the list, the count and the push for
   older apps, which needs each sign-in's app version recorded. It matters
   from phase 4, which writes the first such row.
