# Doklin cloud worker — wire contract

Per domain: a Worker, an R2 bucket (`DATA`), a D1 database (`DB`), two
rate-limit bindings (`DEVICE_LIMIT`, `AGENT_LIMIT`), the secret `OWNER_TOKEN`
(the domain's key), and, once the superadmin connects Cloudflare, the secret
`CLOUDFLARE_TOKEN` it updates itself with (*Updating itself*) and reads the
account's usage with (*The account's usage*). Rules and engine: [docs/cloud.md](../docs/cloud.md);
pages: [docs/cloud-publishing.md](../docs/cloud-publishing.md); people,
agents, document API: [docs/cloud-people-agents.md](../docs/cloud-people-agents.md).

## Headers and auth

- `/api/*`: `Authorization: Bearer <token>`, JSON. No CORS. Bad bearer → `401`. The one cookie is a browser's sign-in (*Browser version*).
- A bearer somebody took away (person removed, device signed out; its hash is in `removed_tokens`) → `401 {error, "removed": true}`. That body alone has the device delete its copy; every other unknown bearer (a wiped domain's, or one nobody ever held) is a bare `401`.
- Engine sends `x-doklin-device: <deviceId>` (presence, `createdBy`; must match `ID_RE`) and `x-doklin-client: <app version>`. CLI sends `x-doklin-client: cli/<version>`; the iPhone's engine sends `ios/<version>+<build>`, `+dev` from a build run from Xcode; the browser version sends `web/<release>`, the `package.json` version it was built in.
- Minimums, first on every `/api` request, before the routes that take no bearer and before the key (`src/clients.ts`): a client older than `MINIMUM_APP` (a Mac, `cli/`) or `MINIMUM_IOS` (`ios/`, compared by version, then build when the minimum names one; no build is older than any) → `410 {error}`, a sentence saying how to update. A `web/` release other than the worker's own (its `package.json` version) is refused the same way, whatever the minimums: the page is the worker's, so it is a tab left open across an update, and a reload fixes it. No header, a header that reads as none of these, and `+dev` are answered. `410` is this refusal's only use.
- `x-doklin-used: <integer>` — the caller's requests today (UTC day) on this domain; any authenticated route, at most every 15 min. Upserted after the answer (`ctx.waitUntil`) into `usage` under the caller's `tokenId`, replacing its last report; a report within a minute of the last is not written; a malformed header is ignored. `fleetToday` = today's sum.
- `x-doklin-again: 1` — this request is one its client sends again because Cloudflare cut the one before it off (*Sent again*).
- Loop catchers, right after `authenticate`: `DEVICE_LIMIT` (a person's device) and `AGENT_LIMIT` (an agent's machine), keyed by `tokenId`, numbers in `wrangler.toml`'s `[[ratelimits]]`. Over → `429 {error: "This device is sending too many requests — it will slow down by itself."}` + `Retry-After: 60`, before anything else is done (its `x-doklin-used` included). Approximate, a loop catcher only: the refused request has been counted against the account already. A binding the env lacks is not checked.
- Bearer kinds (`src/auth.ts`): `OWNER_TOKEN` → **the key**, nobody's sign-in: `GET /api/meta` and `POST /api/auth/recover` only, `403` elsewhere (`handleKey`, `api.ts`). `dka_…` → `agent_tokens` → `agent`; `dkw_…` → a browser's sign-in, `401` as a bearer (*Browser version*); else `tokens` → the person's role, read every request: `superadmin` when the `superadmin` row names them, else `members.role` (`owner` | `member`).
- **Ahead of the sign-in's read** (`runsAhead`, `src/api.ts`; `signedInAhead`, `src/auth.ts`): `GET /api/meta`, `GET|POST /api/poll`, `GET /api/files` and `GET /api/spaces/<id>/files` run on the caller as the isolate last read their sign-in (by the bearer's hash; never an agent's), while the request reads it again beside the route's own reads; the answer waits for that read and is sent only when it says the same, else the request goes the whole way (`authenticate`, then the route). So revoking, removing and a new role still land on the very next request. Such a route only reads, or writes only what its own batch finds the sign-in standing for (the beat's `guard_fail`, `src/presence.ts`); `x-doklin-used` is recorded once the read says it stands.
- Gating is `can(role, action)` over the one table in `src/roles.ts`: members hold `work`, `people.see`, `agents.own`, `integrations.own` and `devices.own`; owners also `people.invite`, `people.remove`, `people.roles`, `agents.manage`, `integrations.manage`, `pages.manage`, `usage.see`; the superadmin also `people.recover`, `libraries.recover` and `workspace.manage`.
- Agent bearer off `/api/agent` → `403`; non-agent bearer on `/api/agent/*` → `403`. A browser's sign-in off `/api/web` and its few reads → `403`; anybody else's credential on `/api/web/*` → `403`. A route the role may not use → `403 {error}`, naming who may (`refusal`, `roles.ts`).
- No bearer, matched on method and path exactly: `POST /api/auth/join`, `POST /api/agent/login`, `POST /api/web/session`. A join (an invite's code, or a device code) or a trade of the key (`recover`) is how a device gets its bearer; a browser's session takes the same codes.
- No `DB` / D1 down: every bearer but the key → `503` (never `401`); `/api/meta` with the key still answers, `"d1": null`.
- Unbound: `/api/poll`, `/api/files`, `GET /api/workspace` → `404 {"error":"not bound"}`.

## Engine routes (`src/api.ts`, `src/versions.ts`)

```
GET  /api/meta  {version, workspace: {id,name,createdAt,createdBy}|null, d1: schema|null,
     you: {role, can: [actions], tokenId, memberId, email, name}, superadmin: {id, name}|null,
     people: [{id, name, person?, workspaceAgent?, gone?, webhook?}], limits, push}; people =
     members then agents, `webhook: true` on the caller's own that they can tag in a comment, a personal agent with `person`, whose it is, a workspace agent with
     `workspaceAgent: true`, a removed person with `gone: true`; push = whether this domain
     tells phones whose app is closed (Push). With the key: {version, workspace, d1}. Runs the
     D1 migration (once per isolate).
POST /api/workspace  superadmin; {name, deviceName?} → 201 {id, name, createdAt, createdBy};
     409 {workspace} when bound
GET  /api/workspace  {id, name, createdAt, createdBy, files, bytes}
GET  /api/poll  {seq, presence: {<deviceId>: {memberId, name, path?, space?, ts}},
     leases: [{path, space?, deviceId, memberId, name, until}]|null, spaces: [space]|null,
     notifications: {unread, latest}|null, limits}; writes nothing. spaces = the caller's.
     path/space are absent, and a lease unlisted, for a space the caller is not in; no space =
     the shared workspace. seq = Library's list's number (File list). notifications = the
     caller's unread (Notifications)
POST /api/poll  same answer; body {name, path?, space?, take?, ttl?} | {leave: true} records the
     beat (needs x-doklin-device); a space the caller is not in = no path. ttl (ms) = how long
     the beat holds, clamped to [90 s, 15 min], missing or not a number = 90 s; the presence row
     and the lease it claims hold until now + ttl. D1 failure → presence {}, leases, spaces and
     notifications null, the Free limits with fleetToday null, seq still answered
PUT  /api/settings/plan  superadmin (`workspace.manage`); {plan: "free"|"paid"} → {limits};
     400 another plan; 503 D1 down
PUT  /api/settings/push  superadmin (`workspace.manage`); {on: boolean} → {push}; 400 anything
     else; 503 D1 down (Push)
GET  /api/files?since=N[&after=c]  {files: [row], whole?, next?, seq?, name?, pages?, mounts?,
     tags?}: the rows changed since the number N, PAGE_ROWS (1,000) a page, in the order they
     changed; `next` on every page but the last, which has `seq` and `name`, and `pages`,
     `mounts`, `tags` (Library's) when whole or changed since N. 400 a bad since or after
POST /api/files  {seen, files: [{id, base: {rev, gone}|null, …row, hand?}], folders?, pages?,
     mounts?, tags?} → hand: true, a person did it in Doklin, so agents are called about it;
     folders = the folders that were moved as such, by where each was (*Webhooks*). Answers {seq, making?: {fid: {made, madeBy}}} (each file it left live, but one from before the
     making was kept; a change of nothing answers {seq}); 409 {error, code: "stale"} a row or part moved on; 409 {error, code: "taken",
     taken: [slug]} a page's address is another section's; 400 a row that breaks a rule;
     413 > 4 MB
GET    /api/blobs/<fid>/<hash>  bytes, content-type as uploaded; private, immutable (Browser version)
PUT    /api/blobs/<fid>/<hash>  create-only → {stored, existed, hash, size}; 413 > 25 MB; the
                                same bytes again are stored again (the sweep's day starts over)
GET  /api/history?space=&file=  {space, file, versions: [{space, rev, hash, size, at, by, now?, meta?,
     view?, name?, from?: {rev, at, by}}]}: a note's versions, newest first, what it says now at
     their head, in every section the caller can open (`history.ts`, docs/versioning.md); 404 no
     note of a section the caller can open
PUT  /api/history/name  {space, file, rev, name: string|null} → {named: true}; 404 no_version
GET  /api/versions/index  index + x-versions-etag; 404 none
PUT  /api/versions/index  x-base-etag (428), "*" creates; 412 {etag}; 400; 413 > 1 MB
GET|PUT|DELETE /api/versions/snapshots/<id>  PUT create-only ({existed: true} on re-PUT); 413 > 4 MB
GET  /api/versions/blobs[?cursor=c]  {blobs: [{hash, size, uploaded}], cursor?} — one page
GET|PUT|DELETE /api/versions/blobs/<hash>  PUT create-only; 413 > 25 MB
POST /api/admin/wipe  superadmin; {"confirm":"wipe"}; batched, repeat until remaining:false; the
     last round empties every D1 table but meta, spent_keys, settings and usage (the
     account's, not the workspace's). Frees the domain.
```

## Updating itself (`src/update.ts`; the superadmin, `workspace.manage`)

```
GET  /api/worker  {version, connected, script, latest: {worker, tag}|null, update: {phase, worker,
     tag, files, sent, by, at, error}|null} (WorkerAnswer, wire.ts). script = the worker's name on
     Cloudflare, the token's to be made for: settings `cloudflare.script` once connected, else
     the workers.dev label or `doklin-<domain with dashes>`. latest = the latest release's,
     its tag asked of GitHub every time and the worker it carries read once a tag (settings
     `release.latest`), null when GitHub couldn't say;
     phase files | staged | switched | failed, or stopped: left before the switch for longer
     than Cloudflare keeps what was sent (50 min), started again by the next POST
PUT  /api/worker/cloudflare  {paste} (≤ 4000 chars): the token, or Cloudflare's test command
     for it, which names the account → the answer, connected; 400 not a token; 422 {error}
     what Cloudflare said, in a sentence (refused, can't find this worker, can't change it)
POST /api/worker/update  → {phase: "files", worker, tag, files: [hash]} the files Cloudflare
     doesn't hold yet (an update under way carries on), {phase: "staged", worker, tag, header}, or
     {phase: "current"}; 409 not connected; 503 {error} GitHub or Cloudflare not answering
POST /api/worker/update/file  {hash} one of those files, piped from the release → {left};
     409 no update under way
POST /api/worker/update/stage  every file sent → {phase: "staged", worker, tag, header}:
     header = the `Cloudflare-Workers-Version-Overrides` value that reaches the new version,
     deployed beside the running one at 0%; 409 files left
POST /api/worker/update/switch  {ok, why?} → the answer: ok, everyone to the new version
     (one deployment); not, the running one at 100% again and the update failed with `why`
```

The client asks the staged version `GET /api/meta` with `header` and no
`x-doklin-client`, until it answers the new `version` or gives up; only then
`switch`. A worker can't fetch its own address, so this step is the client's.
Rules and traps: [docs/cloud.md](../docs/cloud.md) *Worker versions and updates*.

## The account's usage (`src/usage.ts`; the superadmin and owners, `usage.see`)

```
GET  /api/usage  {plan, at, days: [{day, requests, cutOff, cpuMedian, cpuSlowest, rowsRead,
     rowsWritten}], database, bucket, objects, month, classA, classB, allowances} (UsageAnswer,
     wire.ts): today and the 30 UTC days before it, oldest first; each count {domain, account},
     this domain's worker, database or bucket and the whole Cloudflare account's, whose
     allowances they are; allowances = limits.ts `ALLOWANCES` for the plan. 409 {error} not
     connected, or Cloudflare refuses the token; 502/503 {error} Cloudflare not answering
```

Two subrequests a look, asked together: the worker's settings (the `DB` and
`DATA` bindings' database id and bucket name) and one GraphQL Analytics query.
No D1 write, nothing kept: each look asks again, and no client polls it. The
token needs **Account Analytics → Read** besides Workers → Editor; without it
the refusal says how to add it to the same token. Traps: Cloudflare's rows come
unordered; CPU quantiles are in microseconds; R2 storage lists every bucket on
the account (never commit a real answer); D1 metrics are kept 31 days.

## Limits (`src/limits.ts` ⇄ `Limits`, `engine/src/cloud/pace.rs`; the CLI reads `cliDaily`)

`limits.ts` is the one source of these numbers; clients hold none of their own.
`limits` is in `GET /api/meta` (with `you`), every poll answer, `GET
/api/agent/me`, `POST /api/agent/login`'s `201` and `PUT /api/settings/plan`'s
answer:

```
{plan: "free"|"paid", cap, bulkPerSecond, deviceBulk, deviceCeiling, fleetBulkWaits,
 fleetSlow, cliDaily, manyNew, fleetToday}
```

`null` = no such limit on this plan. `deviceBulk` and `deviceCeiling` count all
of a device's requests today. `fleetToday` = everyone's reported requests today
(`usage`), `null` when D1 could not say; public page views and other Workers on
the account are not in it. The plan is `settings.plan`, `free` until the
superadmin says otherwise; D1 down → the Free numbers and `fleetToday: null`.

## Sent again (`src/moves.ts`, `src/changes.ts`; a request Cloudflare cut off)

On Workers Free Cloudflare stops a request past 10 ms of CPU (error 1102)
and answers with its own page; its status and body are not documented, and
the clients know it as a body that is not JSON and names `1102` as a number
of its own (`names_code`, `engine/src/cloud/remote.rs` and `cli/src/http.rs`
⇄ `namesCode`, `src/web/http.ts`: **change all three**; the `1027` page the
same way). The request may have landed before it was stopped, so `doklin`
sends every request again after 1, 2 and 4 s (a login excepted), a browser
its reads and the changes below (`Ask.again`), each marked `x-doklin-again:
1`, and the engine's next pass sends what it owes. How many Cloudflare cut off
is Cloudflare's own count, in Cloudflare usage (`src/usage.ts`).

A change sent again is answered as it was the first time. The rules for a
move, a delete and a comment read what the try before may have done, so they
apply only to a request marked as sent again (`sentAgain`): the same thing
asked anew is answered as things stand — a version removed a minute ago is
not there, and the same words said twice are two comments.

- **A move** by a browser or an agent is noted in D1 `moves` just before its
  change is stored (`commit`'s `before`): from, to, kind, who, the answer. The
  same mover asking it again within a day, with nothing at `from` and what
  moved still at `to` (or in the folder `to` names), is answered the noted
  answer, and its links go on from where their rounds got to (`after`,
  settled by each round; `done` once none is left). A dry run, another
  asker, or another `to` is answered as before: `404`.
- **A move between sections** lands its copy, then removes the source: asked
  again after the landing, the copy already there (same file ids and hashes
  at the planned path) is taken as landed, and pages taken out of the source
  but not yet put back (`pages`) are carried then.
- **A write** (agent) whose `ifRev` is stale passes when what it sends is
  what is stored: answered `unchanged`. A browser's save passes its check
  the same way when the stored hash is the sent text's (`movedOn`).
- **A delete** (agent doc, browser doc or folder) of what is not there is
  answered as removed when the same signer laid tombstones there within
  `AGAIN_MS` (10 minutes), not as a move: the latest of them are what it
  removed. An agent's dry run is still `404`.
- **A comment** (agent) the same author said within `AGAIN_MS` with the same
  body, as the last of the thread it answers or as the one comment of a new
  thread on the same words, is answered as said and not written twice.

## The timer (`src/everyFive.ts`; `scheduled` in `src/index.ts`)

One cron trigger (`[triggers] crons`, `*/5 * * * *`) does everything the worker
does unasked. The time a run was scheduled for tells the runs apart (`isSweep`): 03:15 UTC's is
the daily sweep alone, which plans on every query an invocation has; every other
is `DUTIES`, each a function `(env, now, queries)`. A duty reads what is due in
one query, takes one or two things a run and stops before a step the queries
left don't pay for (the run's database is `metered`, 50 a run for all of them).
Each run starts with the next duty, and one that fails leaves the others their
turn. Something new to do on a timer is a duty here, never a second trigger: an
account has five.

## The daily sweep (`src/sweep.ts`)

The timer's run once a day deletes every `blobs/<fid>/<hash>` — in the
shared workspace and under each `spaces/<id>/` — that no row of its section's file list and no
version of a note (`note_versions`) names, and that was stored more than a day ago (`SWEEP_MIN_AGE_MS` ⇄ `UPLOADED_TTL_MS`,
`engine/src/cloud/unit.rs`, which must stay inside it). Listing first, the rows after (D1, no
bucket call); the same batch lets go of the versions past the section's `versions_days`, and of
those whose note no list has. A section with no row in `sections` is left alone, and one cut short
goes on from `swept_to`. At most `SWEEP_CALLS` (28) bucket calls a run, and `DRIVE_SWEEP_CALLS` (16) more for the Drive (`docs/drive.md`, *The sweep, erasing and the wipe*; Free: 50 an invocation).
At most `D1_QUERIES_PER_INVOCATION` (50, `src/limits.ts`; Free refuses every D1 query an
invocation makes past it) D1 queries the whole run, a statement alone or a batch one each: the
run's database is `metered` (`src/schema.ts`), so every round trip is counted, a new isolate's
schema check too, and none past the budget is sent. Erasing what is over is given
`ERASE_QUERIES` (20), the Drive `DRIVE_SWEEP_QUERIES` (15), the sections' file lists (one a
list) what is left; each duty stops before a step it cannot pay for and goes on the next day.
Each day starts `SWEEP_STRIDE` (10) sections further round, since every shared document is a
section and a bucket soon holds more than a run goes through. `versions/` is not its: the
engine collects the version store.

The same run first ends what is over (`sweepShares`): a share deleted `DELETED_KEPT_MS` (30 days)
ago is erased — what it stored, its rows, its place (`mounts`) in the section it sat in —
and so is a shared document that still holds no file a day after it was made (`eraseUnfilled`).
Before either, in the one batch that reads both, every notification written more than
`NOTIFICATIONS_KEPT_MS` (90 days) ago is deleted, read or not.

And before the sections, one thing a day that an integration could not bring in is tried
again (`sweepConnections`; *Integrations*), when `BRING_IN_QUERIES` and `BRING_IN_CALLS` are
left: the calls are the documents'.

## Spaces (`src/spaces.ts`, `src/mounts.ts`, `src/api.ts`)

A space is one person's My files (`p-` + their member id's hex, kind `private`), a private
library (`s-` + 8 hex, minted by the device that makes it; kind `team`) or a share: a folder or
one document (`s-` + 8 hex, minted by the device that shares it; kind `folder` | `document`).
**Sections are a tree**: a share sits in a My files, a private library or a shared folder
(`parent`, never Library, never a shared document), and whoever can open the section it sits in
can open it; the people it is shared with are `space_members`. A private library sits in no
section, as a My files does: it is the people in it (`space_members`) and nobody's. Any person
may call these.

`space` = `{id, kind, name, by, createdAt, seq, parent, owner, members: [memberId], above:
[memberId], deletedAt?}` (`Space`, `wire.ts`). `seq` is its list's number. `owner` is whose My
files it is in, in the end: `""` for a private library and what sits in one. `members` is who
it is shared with — a private library's people; `above` is everyone else who can open it,
through the section it sits in. `parent` is `null` for a My files and a private library — and
to somebody who cannot open that section, who is told nothing of where it sits. `deletedAt`
only on a deleted share or private library, told only to somebody who can restore it.

**Everything under `/api/spaces/<id>` is `404 {"error":"not found"}` to anyone who cannot open
it, owners included** — the same body an unknown id gets. Malformed id `400`.

```
GET    /api/spaces  {spaces} — the ones the caller can open, and the deleted shares and private
       libraries they can restore
POST   /api/spaces  {id, kind: folder|document, name, parent, dir?, was?, members?: [memberId]} →
       201 {space}: a share in the section `parent`, in its folder `dir` ("" its top), which the
       worker writes into that section's `mounts` with `was`, the item's path there
       before (a document's without its extension). The same `id` from its maker again answers
       the same share; one shared twice at once from two devices (same parent, was, dir, name,
       kind) is the first, with the people added. 409 {code: "id_taken"} somebody else's id;
       400 {unknown: [id]} for ids that are not people here; name = one file name (no "/" or
       ":", no leading ".", ≤ 200)
POST   /api/spaces  {id, kind: team, name, members?: [memberId]} → 201 {space}: a private library
       with the caller and `members` in it, workspace agents' ids among them (`space.agents`).
       `parent`, `dir` or `was` 400: it sits in no section. A share's `members` with an agent 400.
       The same `id` from its maker again answers the same library, the people added, while its
       maker is in it; any other use of the id 409 {code: "id_taken"}. name = a folder's name
       that is none of Doklin's own at the top of a workspace (`RESERVED_TOPS`, `layout.ts`: the
       three sections' and two an older layout had, any case) and none a scan passes over: 400
       with a sentence; 409 with a sentence when the caller is in one called that already
PUT    /api/spaces/private  {space} — the caller's My files, made on first asking
PATCH  /api/spaces/<id>  {name} → {space}, a shared folder (a shared document is renamed by renaming
       its file, and `name` follows its list); or {parent, dir?} → {space}: it sits there from
       now on, both sections' `mounts` written here; 400 inside itself or into Library
DELETE /api/spaces/<id>  one that holds something is kept: {deleted, kept: true}, `deleted_at` on it
       and on everything inside it. One that holds nothing is erased, batched like the wipe:
       {deleted, kept: false, purged, remaining}, repeat while remaining
POST   /api/spaces/<id>/restore  → {space}, as it was; 409 while the folder it sat in is deleted too;
       404 once its thirty days are up
PUT    /api/spaces/<id>/members/<memberId>  → {space}; 404 not a person here. A workspace agent's
       id on a private library: `space.agents`, nobody told; on a share 409
DELETE /api/spaces/<id>/members/<memberId>  204 (self = leave); 404 not on it; 409 somebody who
       opens it through the section it sits in. Their `shared` notification of it goes
GET    /api/spaces/unowned  superadmin (`libraries.recover`); {libraries: [{id, name, by, createdAt,
       deletedAt}]}: every private library nobody is in, until the sweep erases it
POST   /api/spaces/<id>/adopt  superadmin (`libraries.recover`) → {space}: the caller is its one
       person, and it is restored with what sat in it; asked again, the same answer; 404
       anything but a private library nobody is in
*      /api/spaces/<id>/files · /blobs/… · /versions/…  the engine routes above, on that space
```

Each person a `POST` or a members `PUT` newly puts on a share or in a private library is told
(a `shared` row, *Notifications*), in the batch that puts them on it: never the caller, never
somebody who could open it already through the section it sits in.

Anyone who can open a share changes who it is shared with, and renames it. Moving it (`PATCH
{parent}`), `DELETE` and `restore` are for somebody who can open the section it sits in: `403`
with a sentence for anyone else. All of them are `409` on a My files. A deleted share answers `restore` alone.

A private library is its people's, any of them: they rename it (`PATCH {name}`, held to the
name rule above), add and remove people, delete and restore it. Nobody moves it (`PATCH
{parent}` `409` with a sentence), and its last person cannot leave or be taken off (`409` with
a sentence): it always has somebody in it. **To everyone else it does not exist**, the
superadmin and owners included, deleted or not. The one way it is left with nobody is its last
person's removal from the workspace: that batch marks it deleted, with every share in it, and
tells the superadmin (`emptiedBy`; an `unowned` row, *Notifications*), who alone then sees it
(`unowned`) and can take it over (`adopt`) until the sweep erases it. A space's list may not name a `root`
page (`400`); a shared document's holds that one document at its root, and a write from somebody
who cannot open its parent that would leave it without its document is `409`.

## Notifications (`src/notifications.ts`; any person, never an agent)

```
GET  /api/notifications[?before=<next>]  {notifications: [{id, kind: shared|mention|tagged|unowned|
     integration, actor, space, file?, tag?, name?, trouble?, at, read}], unread, next?}: the caller's, newest first, 50 a page;
     `next` is the `before` of the page after; 400 a `before` that is no `next`
POST /api/notifications/read  {ids: [id]} (≤ 100) | {all: true} → {unread}; another person's id
     marks nothing. Where it marked any, the caller's other phones are told what is left (*Push*)
POST /api/notifications/mentions  {items: [{space, file, people: [memberId], tagged?: [{tag,
     person}]}]} → 202 {}: the documents the caller's device just synced a new mention, or a
     person newly put in a person tag, in (≤ 20, `MENTION_DOCS`, src/docPeople.ts; `space` "" =
     the shared workspace; `tag` as the list spells it); 400 anything else. Of `people` and
     `tagged`, what is no member's id is passed over, and the first 50 that are, are told
```

- **A notification shows only while its reader can open what it is about.** The list, `unread`
  and the poll's count all leave out a row whose `space` the caller cannot open now (taken off
  the share, or the share deleted), and it is back when they can again. `{all: true}` marks what
  is shown.
- A row holds ids and no name. `shared`: `space` is the share, or the private library the
  reader was added to; `actor` who put the reader on it, no `file`. `mention`: `space` is the
  section the document is in, `file` its file id, `actor` the writer (a member id, or an
  agent's). `tagged`: the same, and `tag`, the person tag the writer put the reader in.
- **`unowned` is the one exception to both.** A private library was left with nobody: written
  for the superadmin in the batch that removed its last person from the workspace (`emptiedBy`,
  `spaces.ts`), `space` the library, `actor` that person. Its reader cannot open the library,
  so the answer names it (`name`, read from `spaces` as the list is read), and the row shows
  while the library still has nobody (`UNOWNED_SQL`): gone once it is taken over or erased.
- `integration`: what the reader's connection brings in stopped arriving (*Integrations*).
  `actor` is the integration's id, `space` "", and `trouble` why, read from `connections` as
  the list is read. One row while it lasts; putting it right deletes it.
- `answered`: the reader's own agent answered in a thread they tagged it in (*Webhooks*), written
  after that comment by `tellMentioned`, for them in place of a `mention`.
- `webhook`: the reader's own agent is not called (`trouble` limit, unreachable, key), or not about
  a folder they can't open now (folder). `actor` is the agent, `space` "". One row while it lasts.
- `mentions` writes a `mention` row for each person named who is here and can open `space`, and
  a `tagged` row for each person put in a tag: never the caller, and nothing for a `space` the
  caller cannot open (the answer is the same). The same person, actor, file, kind and tag again
  while that row is unread moves its `at`; no second row.
  The worker takes the caller's word for which mentions are new: it reads no document.
- The same rows are written (`tellMentioned`, after the response) for a browser's save, which
  says whom it newly mentions (`PUT /api/web/doc`, `mentions`), and for an agent's write or
  comment, which the worker counts itself (`agentPeople.ts`): the people the document mentions
  more often after it than before (`mentionCounts`, src/docPeople.ts ⇄
  engine/src/cloud/mentions.rs). An agent's own person is told like anybody: only a person's
  own writing never tells them.
- The poll's `notifications` = `{unread, latest}`: how many are unread (`UNREAD_MOST`, 100, at
  most, read from the unread rows alone) and the newest unread row's `at`, 0 when none.
- Rows go: at 90 days (the daily sweep), with the reader when they are removed (rows they
  caused stay), with a share when it is erased, and a `shared` row when its reader is taken off
  that share.

## Push (`src/push.ts`; a person's device only, never a browser or an agent)

```
PUT    /api/push  {address, env: production|sandbox, key, keyId} → 204: the calling device is
       told while its app is closed. address = the token Apple gave the app, lower-case hex
       (64 to 200); key = 32 bytes in base64; keyId = 16 hex digits. Said again, it takes the
       place of what was said; 400 anything else; 503 D1 down
DELETE /api/push  → 204: no longer, however often it is said
```

- A row a sign-in (`push_devices`, by `token_id`). An address is one sign-in's: a sign-up
  takes it from any other. The row goes with its sign-in, however that ends, and when the
  relay answers `gone` for its address.
- **Every `shared`, `mention`, `tagged` and `answered` row written is sent to its reader's signed-up devices**
  (`pushAfter`, after the response): by `mentions`, a browser's save, an agent's write, and
  each route that puts somebody on a share or in a private library. Found again by their
  ids: a statement that writes them ends `RETURNING id`, and its route passes `pushAfter`
  what that answered (`idsOf`). Never by when they were written: two requests of one
  person's can read the same millisecond, and the later would send the earlier's row again.
  200 device rows a telling at most; a row read before it is sent is not sent.
  An `unowned`, an `integration` and a `webhook` row are never sent: they wait in their reader's
  list, and the relay has a line for the four kinds alone.
- **Best effort, never queued, never the request's failure.** What is not sent is in the
  list. `settings.push = off` (absent = on) sends nothing and keeps who signed up.
- **What leaves the domain** is one `POST https://push.doklin.cc/v1/push` (`RELAY`;
  [relay/README.md](../relay/README.md), 40 a request, `later` tried once more):
  `{pushes: [{to: address, env, kind, id, sealed, key: keyId}]}`. No name, no workspace id,
  no credential.
- `sealed` = base64 of nonce (12) ‖ AES-256-GCM ciphertext ‖ tag (16), no associated data,
  under the row's `key`, of the JSON
  `{v: 1, id, ws, title, kind, space, file?, text, at, unread}`: `ws` and `title` the
  workspace's id and name, `kind` `shared`, `mention` or `tagged`, `text` the sentence the apps show
  for the row — "… added you to …" of a private library (`notificationWords.ts` ⇄
  `Engine::named`, **change both**; 300 characters at most),
  `unread` the reader's count as the poll says it, this row counted. A field is added,
  never changed.
- **A read tells the reader's other devices what is left** (`readAfter`, after a
  `POST /api/notifications/read` that marked anything): every signed-up device of theirs
  but the one that asked is sent `kind: "read"`, `id: "read-<keyId>"`, and `sealed` the same
  way of `{v: 1, kind: "read", ws, at, unread, left, since?}`. `at` is when it was worked
  out, by the clock a row's `at` is by; `left` the ids still unread, newest first,
  `UNREAD_MOST` at most; `since` the `at` of the oldest of those, only where there may be
  more. What is left, never what was read: Apple hands a sleeping app the newest of these
  alone, late and in no promised order, so each is the whole of it. A phone takes down its
  banners of this workspace's that are not in `left` and were written no later than `at`
  (and after `since`), and counts `unread` unless something written after `at` has said the
  count. Shows nothing on the phone ([relay/README.md](../relay/README.md)); the same
  switch, the same best effort.
- The device's `key` is HKDF-SHA256 of a secret it keeps, no salt, info
  `doklin-push-1:<keyId>`, 32 bytes (`engine/src/cloud/push.rs`): a key for each workspace,
  which no workspace can turn into another's. `verify-harness/push-fixture.json` is one
  secret, key, sealed notification and payload, and one sealed `read`; the worker's tests,
  the engine's and the iPhone's (`PushSeal`, `ios/DoklinKit/Sources/DoklinPush/`) read it:
  **change all three**. A phone reads `v`, `id`, `ws`, `title`, `text`, `at` and `unread`
  of a notification and every field of a `read` but `kind`, and does nothing with a `v` it
  does not know.
- A mention's document is named from its section's list as it is when the row is sent,
  `MAX_SECTIONS_READ` sections a telling; past that, and for a file no list has, the
  sentence names the section.

## Integrations (`src/integrations.ts`, `src/services.ts`; `integrations.own`)

What they are and their rules: [docs/cloud-people-agents.md](../docs/cloud-people-agents.md),
*Integrations*. `<service>` is `fireflies`, reached by an API key, or `granola`, signed in to or
by an API key (`src/integrations.ts`); any other `404`, and so is a route of a way it isn't reached.

```
POST   /api/hooks/<hook>  no bearer; the service's call. 32 hex digits, minted here. 404 an
       address that is nobody's; 413 past 64 KB; 429 a loop (`DEVICE_LIMIT`); 401 not signed
       with the connection's secret (Fireflies: `X-Hub-Signature: sha256=<hex HMAC-SHA256 of the
       body>`; Granola: Standard Webhooks, and no more than five minutes old).
       200 heard, and done: a note, one there already, one left out, or nothing to do with a
       note. 202 heard, and it waits here. 503 + Retry-After: to be sent again
GET    /api/integrations  {connections: [Connection], others: [{service, member, madeAt,
       folder|null, hidden?}]}: the caller's own; `others` to an owner, else []. `hidden`: the
       owner can't open the folder, which is not said
PUT    /api/integrations/<service>/key  {key} → {connection}: made, its key replaced, or one signed
       in to gone over to a key. Where the key makes the webhook (`hook_id`), each makes a new one,
       with an address of its own, the old is deleted, and what was ready before it and nobody was
       told of waits; else the address and the secret stay. 400 a key that does not do, in words for
       its person, 503 it can't be reached
POST   /api/integrations/<service>/sign-in  → {url}: the service's page, for the app to open in a
       browser: the first step, how it is signed in to again, and how one with a key goes over to
       that. 503 it can't be reached
GET    /api/integrations/<service>/signed-in  no bearer; where the browser comes back to, with
       ?code&state: a page that says whose Doklin it is, and whose button POSTs the same. 410 a
       sign-in that is over: used, a quarter of an hour old, or nobody's
POST   /api/integrations/<service>/folders  → {folders: [{id, name}]}: its person's there. 409 it
       signed them out or no longer takes their key, 503 not now
PATCH  /api/integrations/<service>  {folder?: {space, dir}, private?, zone?, every?, only?: [{id,
       name}], typed?} → {connection}; `every` is one of `CHECK_EVERY` minutes, `only` ten at most;
       400 a path no note could have, 404 a section the caller can't open
GET    /api/integrations/<service>/webhook  {url, secret}: what its person gives the service. 404
       where a key made the webhook
POST   /api/integrations/<service>/catch-up  → {connection}: the one that has waited longest is
       brought in; asked again while `waiting` goes down. One signed in to is asked first what is new
DELETE /api/integrations/<service>  → 204; 404 not connected
DELETE /api/integrations/<service>/<memberId>  → 204: an owner, anybody's (`integrations.manage`)
```

`Connection` (`src/wire.ts`) = {service, how: key|signin, account: {name, email}, madeAt,
folder|null, private, heardAt|null, unsigned, checks?: {every, last|null, next|null}, only, typed,
trouble: key|signin|folder|full|down|null, troubleAt, waiting, recent: [{state: in|waiting|left, why?,
title|null, at, note?: {space, file}}]}, `recent` the last ten, newest first. `checks`: signed in to. The key is in no answer. `unsigned`: the last call was signed with something else.

- A call is answered once the meeting is a note or is waiting in a row, so nothing is lost of
  one answered 2xx. A row is held (`claimed_until`, 60 s) by the request bringing it in; a
  second call meanwhile is 503. The note's id is `f-` + 12 hex of sha256 of service, item and
  section, so a request cut off after the commit, and two connections into one section, end at
  one note.
- A request brings one in: about 20 D1 queries, two bucket calls and one to the service, or, for a
  long transcript of Granola's, up to 37 (`PAGES`) in the time it waits for an answer.
- A check (`src/checks.ts`) is a duty of the timer (*The timer*): two accounts a run, and two
  notes an account while the queries last; what is left has the account checked on the next run.
  About five queries and four requests to the service, and for each note what bringing one in takes.
- `key` (an API key, or a sign-in's tokens as JSON), `secret` and a sign-in on its way (`begun`) are
  sealed (`src/seal.ts`: AES-256-GCM, bound to the row and column) with `keys/seal`, made on first use.
- This worker's requests to other hosts: Fireflies and Granola here, the bots people
  have it call (*Webhooks*), the push relay (*Push*), and
  Cloudflare and GitHub for the superadmin (*Updating itself*, *The account's usage*).

## Webhooks (`src/webhooks.ts`; `agents.own`)

What they are and their rules: [docs/cloud-people-agents.md](../docs/cloud-people-agents.md),
*Webhooks*. `<id>` is a personal agent of the caller's; any other is `404`, to an owner too.

```
GET    /api/auth/agents/<id>/webhook  WebhookAnswer: {webhook: {service, name, host, madeAt, most,
       today, paused: limit|unreachable|key|null, pausedAt, failingAt, folders: [{space, dir,
       added, changed, removed, lost?}]}|null, waiting, recent: [WebhookCall], services:
       [WebhookSetup]} (`src/wire.ts`); so does every change below
PUT    /api/auth/agents/<id>/webhook  {service: grok|claude|other, url, key}, or {key} over the
       address there is: a test call, and stored once that was taken. 400 what is wrong
       with one; 422 the call was not taken, and why
POST   /api/auth/agents/<id>/webhook  {most}: calls about notes a day, 1 to 500
DELETE /api/auth/agents/<id>/webhook  everything of it goes
POST   /api/auth/agents/<id>/webhook/test  a test call; 422 as above
POST   /api/auth/agents/<id>/webhook/resume  calls about notes start again, what waited first
PUT    /api/auth/agents/<id>/webhook/folders  {space, dir, added?, changed?, removed?}: one folder,
       "" the whole section; said again, in its place. 404 one the caller can't open; 409 past 50
DELETE /api/auth/agents/<id>/webhook/folders?space=&dir=
GET    /api/auth/agents/<id>/webhook/folder?space=&dir=  {added}: notes made there in 30 days
POST   /api/auth/agents/<id>/tags  {space, file, thread, comment, said} → AgentTag {agent, thread,
       comment, state: sent|trying|failed, why?: down|key, at}: the caller tagged it in the comment
       of that thread written at `comment`. The same again: tried again, unless it was sent
GET    /api/auth/agents/tags?space=&file=  {tags: [AgentTag]}: the caller's on one note
POST   /api/auth/agents/<id>/logins  {name?} → 201 {login: "<token>@<domain>", machine}, once
```

- **A call** is a `POST`, `Authorization: Bearer <key>`: {id, event: tagged, text, path, link,
  thread, comment} | {id, event: files, text, files: [{change: added|changed|removed, path,
  link?}], more?} | {id, event: test, text}; to Claude `{text}` alone. Taken = 2xx within 15 s; 401
  and 403 are the key refused; a redirect is not followed.
- **What calls**: `POST /api/files` for its rows with `hand: true`; a browser's `PUT doc` with
  `hand: true`, its moves, copies and deletions; an integration's note. Kept by the change's batch
  (`webhook_files`), one statement more, whose rows (`RETURNING`) are the agents due at once:
  called after the response (`callAfter`), or by the timer (`callDue`) where the request has its
  queries to spend (a browser's move).
- About 8 queries a call. One run holds an agent's calls at a time (`claimed_until`, 60 s). `rev`
  keeps what happens during a call for the next.

## Every public address (`src/everyPage.ts`; `pages.manage`)

```
GET    /api/pages  {pages: [{slug, title, by, at, shared}]}
DELETE /api/pages/<slug>  204; 404 nothing is published there
```

Every page the domain serves, whichever space published it. Of a page in a
space it says only what the address tells anyone: `title` (the entry's, else
the document's name, else the space's), `by` as a name, `at`. Never
the space, the path or the file. `shared` = in the shared workspace.
The `DELETE` edits that space's public map through `commit`.

## Auth routes (`src/api.ts`, `src/agentApi.ts`)

Owners only, except join, recover, `GET members`, the device routes and the agent routes. Deletes → `204`; unknown id `404`; malformed id `400`.
`409`: changing or removing your own row or the superadmin's; signing out the device the call is made with, or (for anybody but them) one of the superadmin's.

```
POST   /api/auth/join  no bearer; {code, deviceId?, deviceName?} → 201 {token, tokenId, member};
       400 not a code; 401 unknown or expired (identical)
POST   /api/auth/recover  the key; {email, name?, deviceId?, deviceName?} → 201 {token, tokenId,
       member}: a device sign-in as email's person (made if new, brought back if removed, an
       owner), who becomes the superadmin; 400 without a valid email; 401 {code: "key_spent"} the
       second time
POST   /api/auth/invites  {email, name?, codeHash, expiresAt ≤ 30 d} → 201 {invite}; creates the
       member if new, re-enables a removed one, replaces their pending invite; 409 when somebody
       has signed in as that address (lastSeenAt set, or the superadmin's row) unless the caller is
       the superadmin or that person
GET    /api/auth/invites  pending, unexpired
DELETE /api/auth/invites/<id>
GET    /api/auth/members  any person; everyone not removed, with role (`superadmin` for theirs), device
       count and lastSeenAt (set at the first redeem or trade, then by the beat)
PATCH  /api/auth/members/<id>  {role: owner|member} → {member}; owner → member withdraws every
       pending invite
DELETE /api/auth/members/<id>  the row stays with disabled = 1, role member; their invite, tokens,
       presence, leases, notifications, push sign-ups, connections (*Integrations*), what was
       shared with them and agents go (their My files stays); token hashes go to removed_tokens; removing an owner withdraws
       every pending invite
POST   /api/auth/devices/code  anyone; {codeHash, expiresAt ≤ 24 h} → 201 {code: {id, createdAt, expiresAt}}:
       a code for a device of the caller's own, stored as their pending invite (replacing it) and
       redeemed by join
GET    /api/auth/devices  anyone; the caller's devices, an owner everyone's: {devices: [{id, memberId,
       email, deviceId, deviceName, createdAt}]} — never a hash
DELETE /api/auth/devices/<id>  its person, or an owner but not one of the superadmin's (409); its
       hash goes to removed_tokens, its push sign-up with it. Somebody else's is `404` to a member
DELETE /api/auth/session  a device ending its own sign-in: its row, presence, lease and push
       sign-up go, nothing goes to removed_tokens. A browser's answer also ends it there
       (Browser version)
POST   /api/auth/agents  anyone; {name, scopes, codeHash, expiresAt ≤ 24 h, workspace?} → 201 {agent}:
       the caller's; `workspace: true` a workspace agent, an owner's to make (403)
GET    /api/auth/agents  anyone; the caller's agents, an owner everyone's: {agents: [{id, name, scopes,
       createdAt, lastUsedAt, memberId, mine, machines: [{id, host, createdAt}],
       code: {id, createdAt, expiresAt}|null, webhook: the caller's own whole (*Webhooks*),
       another's {service, name}|null}], workspaceAgents?: [same, memberId null]};
       `code` only on the caller's own and on a workspace agent; `workspaceAgents` to an owner only
POST   /api/auth/agents/<id>  {name?, scopes?} → {updated: true}; its person only (a workspace
       agent: an owner)
POST   /api/auth/agents/<id>/code  {codeHash, expiresAt} → 201 {code}; replaces a pending one; its
       person only (a workspace agent: an owner)
DELETE /api/auth/agents/<id>  agent + codes + tokens (+ its libraries' rows); its person, or an owner
DELETE /api/auth/agents/<id>/tokens/<tid>  its person, or an owner
```

`scopes`: subset of `read comment edit publish` holding `read`. An agent that
is not the caller's: `404` to a member; to an owner `403` on the two `POST`s
for a personal one.

## Document API (`src/agentApi.ts`; agent bearer only)

Under `/api/agent/`. Missing scope → `403 {error, need, scopes}`. JSON except
document bytes; refusals `{error, code?, …}`. `dry=1` / `dryRun: true`
validates without writing (`written: false`). Commit lost 5 times → `503`.

Every path is literal, as on the disk of the agent's person, and starts with
its section (`src/agentPlace.ts`): `Library/…`, `My files/…`, a private
library its person is in by its name (`Founders/…`), or
`Shared with me/<item>/…` for what others shared with them. Section names
match in any case, the three fixed ones before any private library's, which
never carries one of them. A path is answered in the deepest section that holds it,
so `My files/Work/Plan` reaches a shared document where it sits. Any other
path is in no section → `400 "Projects/plan is in no section. Say which:
Library/Projects/plan (everyone), "My files/Projects/plan" (only your
person) or "Shared with me/<name>/…" (something shared with them)."`, with
the path as sent and each private library of the person's among the choices
(`"Founders/Projects/plan" (a private library: only its people)`); `Private/…` and `Restricted/…` are told what they are
called now. A route is answered with its section's list mounted where
the section is (`src/mount.ts`): the stored paths stay relative to the
section, and every answer carries the mounted path. A shared document whose
name is taken where it is shown wears another (`named {stored, shown}`).
Something the person cannot open → `404`: a private library they are not in
is in no section, as a folder that was never there is. `""` is the workspace
itself, for `tree` and `search` only: its listing is the sections in the
apps' order — `Library`, the person's private libraries by name, `My files`,
and `Shared with me` while something is shared with them — and no document,
with `sections: [{path, kind: library|team|private|shared, people?: [name]}]`
saying who can open each (`people` a private library's, by name). `move` of a
private library itself is `400` with a sentence: what is in it is moved, and
its people rename it in an app. `tree` (`deep=1`), `search`, `links` and `pages`
cover every section, Library among them, opening at most 8 spaces a request
beside it; an answer that left sections out carries `next`, and the same
request with `after=<next>` goes on. Something shared is called what a Mac
calls it (`free_name`, `engine/src/cloud/space.rs`, **change both**), the
names given out in creation order; of two private libraries of one name the
second goes by a number (`Founders 2`). A path that starts with `drive:` is the
Drive's ([docs/drive.md](../docs/drive.md), *Paths*): `search` takes one as its
`dir`, and every other document route refuses it → `400`, naming the
`doklin drive` command that takes it.

```
POST   login  no bearer; {code, host?} → 201 {token, agent: {id, name, kind}, scopes, workspace: {id,
       name}|null, version, limits}; 400 not a code; 401 unknown/used/expired (identical); 503
DELETE login  revoke this token (204)
GET    me     {agent: {id, name, kind}, person: {id, name}|null, scopes, sections: [folder] (in the
       workspace listing's order), workspace, version, limits}; kind `personal` | `workspace`, and
       a workspace agent's `person` is null
read:
GET tree?dir=&deep=1[&where=][&today=][&zone=][&after=]  {dir, folders, documents: [{path, md?, html?, htmlBehind?,
    view?, tags?: [{name, value, known}], created, createdBy, createdByName?, edited, editedBy,
    editedByName?} | {path, shared: true}], tagsBehind?, fitBehind?, next?}; a version is {file, rev, size,
    changed, by, made?, madeBy?}; view, a note's custom view, is one too, with fits as the search
    index last read it (search_text.misfit; none when not read, fitBehind when the index is
    behind); created the earlier making of its versions, edited the later
    change (null each when none says); a listing that is not deep names a shared document, and no
    more; 404 empty. where=name:value | name:<op>value | name (repeatable, ≤ 8, listed names; op !=
    for any tag, < <= > >= for a date tag's day or a Created or Edited time; a person tag's, Created
    by's or Edited by's value me, or a person's or an agent's name, goes by whom it names) → only
    those notes, no folders, `where` said back ([{name, value, op?}], a day's words as the day read
    on today=YYYY-MM-DD, else UTC's; a day against Created or Edited is that whole day in zone=, an
    IANA name, else UTC); 202 {indexing, pending} while the index catches up
GET doc?path=&v=md|html[&clean=1][&info=1]  bytes + x-doklin-kind: document, -path, -file, -rev,
    -version, -html-behind: 1, -view: 1 (a note with a custom view), -from (the service an
    integration brought it in from, by name); values percent-encoded.
    clean=1 strips markers; info=1 → JSON row + {kind, comments, tags?, public?, linkTo:
    {workspace, space, file}}, byName, the facts as tree's, named; view: {…version, fits,
    problems}, both read now. Markdown with link
    records: each such link where its document is now, as this agent's person can open it
GET versions?path=  {path, versions: [{rev, now?, at, by, byName?, agent?, size, name?, from?}]}: a
    note's versions, newest first; 400 for a document with no markdown
GET versions?path=&rev=n[&clean=1]  that version as a read of the note answers it (`GET doc`): -rev
    is n, and -now the revision the note is at; 404 no_version
GET view?path=  a note's custom view, by the note's name: bytes + x-doklin-kind: view, -path (the
    note's), -file, -rev; 404 no_view; 400 for a document with no markdown (no_md). A route of its
    own, so a worker from before views is a 404 (too old), never a write over the note
GET comments?path=  {path, threads: [{id, version, on, line?|tag?, orphaned?, comments: [{author, at, body,
    links?}]}]}; body as it was written; links: what each link to a document in it opens now, as
    `links`'s from: [{words, path} | {words, closed: true}]
GET find?workspace=&space=&file=[&v=]  {path}: where a link to a page leads (space "" = Library), the
    document by its stem; a file that moved to another section is followed there. A Drive file's
    id (`d-`): {path, drive: true, version?, deletedAt?}, its path as `drive` names it, `version`
    the one `v` pins (agentDrive.ts). 404 for every page this agent cannot open, alike: a Drive
    file purged, or a version it never had, too
GET search?q=&dir=&limit=[&where=][&today=][&zone=][&after=]  {query, dir, where?, results: [{path, version, matches: [{line?, text}],
    moreLines?, inName?, inComments?, created, createdBy, createdByName?, edited, editedBy,
    editedByName?}], total, truncated?, notSearched?, next?} | 202
    {indexing, pending}; limit ≤ 30; named documents first. where as tree's; q may then be empty:
    every such note, no lines, no limit
GET links?path=[&from=1][&to=1][&after=]  {path, from?: [{words, path} | {words, closed: true}], to?: [{path}],
    next?} | 202 {indexing, pending}; neither flag = both. from: the markdown's links to
    documents, and to Drive files as {words, path, drive: true, version?} (a deleted one
    closed; past ten files of the Drive, {words, drive: true}); to: the documents this agent's
    person can open that link here (D1 `links`)
GET pages[?after=]  {pages: [{slug, url, path, title?, desc?, home?, by?, byName?, at}], next?}
GET calls  {webhook: {service, name, most, today, paused}|null, folders: [{path, added, changed,
    removed}]}: what this agent is called about (*Webhooks*); 409 a workspace agent
PUT calls[?dry=1]  {path, added?, changed?, removed?}, DELETE calls?path=[&dry=1]  → the same; 409
    before its person set a webhook up. A folder with what is beneath it, or a whole section
GET tags  {tags: [{name, values, desc?, kind?}]}: Library's list's; kind date | person | created |
    createdBy | edited | editedBy, none for a tag of values
edit:
PUT    doc?path=&v=[&force=1][&dry=1]  bytes; if-rev: <n> | * (create only) → {kind, path, version,
       file, rev, size, created, unchanged?, htmlBehind?, mentions?, newMentions?, notMentions?,
       notes?}; 409 {rev}; 413 > 25 MB. Markdown: the sidecar's link and person records in the same
       commit (cloud-people-agents.md, *Links between documents*). mentions: the people its text
       mentions, by name; newMentions: those of them who are told; notMentions: [{name, why}],
       each `@` and name that is nobody's (two people of the name, somebody removed, an agent);
       notes: sentences on what the text does in Doklin that its markdown doesn't say
       (cloud-people-agents.md, *Notes on a write*); view: {fits, problems} for a note with a
       custom view, its fit to the text written (`fitOf`)
POST   versions {path, to, dryRun?}  if-rev: <n>; the version `to` put back, with its records and its
       view → {kind, path, rev, size, to, was, unchanged?, notes?, view?}: the revision it made, and
       the one before, a version from then on; notes: the comments its text has no words for; 409
       {rev}; 404 no_version
PUT    view?path=[&force=1][&dry=1]  a note's custom view, beside it → {kind: view, path, file,
       rev, size, created, unchanged?, fits, problems}; 400 {code: view} with the reader's
       sentence when Doklin cannot read it; one that does not fit is stored. Revisions as doc's
DELETE view?path=[&dry=1]  the view alone → {kind: view, path}; 404 when there is none
DELETE doc?path=&v=[&dry=1]  document, or one version → {kind, path, versions, unpublished?, threadsRemoved?};
       unpublished: the addresses of its pages, which went with it (a version's page moves to the other)
       409 {code: "shared"} a shared document whole: it is its owner's to delete
POST   tag {path, set: {<tag>: value | null}, today?, dryRun?} → {path, version, rev, tags,
       unchanged?}; a note's markdown. A date tag's value is a day's words, read on today, written
       as 2026-12-20; a person tag's, a name one person here has, or me (a personal agent's
       person), written as their name, their record filed in the same commit
POST   tags {name, values | kind: date|person, dryRun?} → {tag, added, created?, unchanged?}: a new
       tag at the end of the list, or values at the end of a tag's; one it has, in any case, is
       left. Never a rename or a removal
POST   move {from, to, dryRun?, wait?}  document/folder; to ending in /, or a section's own
       folder, = into → {kind, from, to, files?, unpublished?, links?}; with `wait`, 202
       {indexing, pending} and nothing moved while the index of links reads up (*The links
       around a move*). Without `wait` it is never 202: the move is made at once.
       `Library`, `My files` and `Shared with
       me` never move → 400. Something shared is renamed, and moved inside the section it sits
       in (its `mounts` entry; no `files`); to another section → 409 {code: "shared"}, and so
       is a folder that holds shares. A folder never moves onto another → 409. Between two
       sections: ≤ 16 files,
       written where they go (the ids they had) before they are removed with a tombstone `to`;
       pages re-claimed after, and `unpublished` lists addresses that could not be carried
POST   links {from, to, kind: "document"|"folder", after?}  the next round of the links around a
       move that was made: `from` and `to` as `move` answered them → {rewritten, left, next?,
       skipped?} | 202 {indexing, pending}; 404 nothing is at `to`. {file: "d-…", from, to,
       after?}: a Drive file's rename, as `drive/move` answered it (its `id`), the words of the
       links that showed the old name (driveUsedIn.ts) → the same, never 202
comment:
POST   comments {path, on, body, v?} → 201 {path, thread, version, on, line?|tag?}
       {path, thread, body} → 200 {path, thread, version, comments}
       each with mentions?, newMentions?, notMentions? of the comment's body, as a write's,
       and links? of it, as GET comments answers them
DELETE comments?path=&thread= → {path, thread, version, removed}
publish:
PUT    pages {path, slug?, title?, desc?}  a document → 201 {slug, url, path, created}; a folder,
       or a path ending in /, → 400 with a sentence: only a document has a page
DELETE pages?path= | ?slug= → {stopped: [...]}; a path in no section that is an address is
       stopped as one
```

| `code` | Status | Means |
| --- | --- | --- |
| `needs_rev` | 409 | overwrite without `if-rev`/`force`; carries `rev` |
| `html_only` | 400 | write with no `v` on an html-only document |
| `no_html` · `no_md` | 404 | version missing (writing it creates it) |
| `last_version` | 409 | removing the only version |
| `anchor` | 404 · 409 | words absent / ambiguous or unplaceable; `occurrences` or `candidates` |
| `slug_taken` | 409 | slug in use |
| `comments` | 400 | a write would drop, change or add a comment marker, or lose an html thread's element; `threads`, `added` |
| `tag_value` | 400 | a write or `tag` gives a listed tag a value the list lacks, or more than one, a date tag no day, or a person tag a name that is no one person's here; `tag`, `values`, or `kind: date`, or `kind: person` and `people` |
| `no_tag` | 400 | `tag` or `where` names a tag the list lacks; `tags` |
| `where` | 400 | a `where` without a value, `<` `<=` `>` `>=` on a tag that is not a date's, or no day in a date tag's words |
| `tag_list` | 400 | `tags` would break the list's rules: a name, a value, the most it can hold |

There are no plain files: only documents sync (`syncs`, `src/layout.ts`),
and a folder's `boards.json`, which no route here names (*Boards*). A
path is a document's stem (`plan`) or a version's full name (`plan.md`,
`plan.html`); a name that ends as a file of another kind does (a dot, then
letters and digits with a letter among them: `chart.png`) and names no
document and no folder → `400 {error: "Doklin syncs markdown and html
documents only — …"}`, on every route (a version flag makes it a stem:
`node.js` + `v=md` is `node.js.md`). Any other dot is the name's own:
`Push test 17.06`, `v1.2`.
Also `400`: hidden, ignored, temp-suffix, sidecar or view (`.view`) paths. `409`:
case-insensitive collision.

## Browser version (`src/web.ts`; a browser's sign-in only)

A browser is a device: a row of `tokens`, listed and signed out with the
rest. Its token starts `dkw_` (`BROWSER_TOKEN_PREFIX`, `members.ts`; inside
what is hashed) and is never in a body: it is the cookie

```
__Host-doklin=<token>; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=34560000
```

set by `POST /api/web/session` and again by every `GET /api/meta` it
authenticates (400 days from the app's last start).

- The cookie counts only with no `Authorization` header and only on a request
  the app's own script made (`ownScript`, `auth.ts`): `Sec-Fetch-Site:
  same-origin`, `Sec-Fetch-Dest: empty`, `Sec-Fetch-Mode: cors | same-origin`.
  Anything else carrying it (an `<img>`, a frame, a link, a ping, another
  origin of the site) is nobody: `401`, cookie untouched. `POST
  /api/web/session` asks the same of its caller: `403`.
- `dkw_…` as a bearer → `401`. Any other token as the cookie → `401`.
- Answered on `/api/web/*` and on `ALSO` (`web.ts`): `GET meta`, `GET|POST
  poll`, `GET files`, `GET blobs/…`, the last two under `spaces/<id>/`, `GET
  history`, `PUT history/name`,
  `PUT spaces/private`, `GET notifications`, `POST notifications/read`, `GET
  pages`, `DELETE pages/<slug>`, `DELETE auth/session`, every route under `auth/members`, `auth/invites`,
  `auth/devices` and `auth/agents` (*People*, *Agents*), each by role as for
  a Mac, and sharing (`POST spaces`, `PATCH|DELETE spaces/<id>`, `POST
  spaces/<id>/restore`, `PUT|DELETE spaces/<id>/members/<id>`), each for the
  people who can open the share as for a Mac. Everything else → `403`: a
  change to a list (`POST files`), a blob `PUT`, `versions/…`, `workspace`, `settings/plan`,
  `settings/push`, `push`, `admin/wipe`, `GET spaces`, `POST
  notifications/mentions` (a browser's save says whom it mentions). **A route
  added to `ALSO` must change nothing on `GET`.**
- Ended: `DELETE /api/auth/session` and `401 {removed: true}` answer a browser
  with `Set-Cookie` (`Max-Age=0`) and `Clear-Site-Data: "cache", "storage"`. A
  cookie that is nobody's → `401` + the `Set-Cookie` alone.
- `GET blobs/…` → `Cache-Control: private, max-age=31536000, immutable`,
  `Vary: Cookie, Authorization`, for every caller.

A section is its id (`""`/absent Library, else a space the person can open;
any other → `404`), a path is as that section stores it, never under a
folder that stands for a section. Signed with the person's member id. Every
change to documents answers `seq`, the number of the section's list once it was
made: a page that held the number before holds the list still, with this change
in it (a move between sections is more than one change and answers none).
Commit lost 5 times → `503`.

```
POST   session  no credential; {code, deviceId?, deviceName?} → 201 {tokenId, member} + the cookie;
       400 not a code; 401 unknown/expired (identical); 403 not the app's own script; 503
PUT    doc?space=&path=  {md?: {text, ifRev}, meta?: {text, ifRev}, mentions?: [memberId], hand?} →
       {md?, meta?, seq}; each saved file is {fid, …its row, made?, madeBy?}. ONE change to the list.
       ifRev = the revision read, null = the file must not exist yet. Either part
       moved on → 409 {part: "md"|"meta", rev: now|null}, nothing written. `meta` is the sidecar's
       whole text. No marker or anchor check: a thread is a person's to move or remove. An html
       page is never written here (400). The same bytes are no revision, and no new number. mentions:
       whom the save newly mentions, told of the document's file once it has landed
       (*Notifications*); not a list of strings → 400. hand: true when the save changes what the
       note says, and not only a comment's marker in it (*Webhooks*)
POST   restore  {space, path, version: {space, rev}, ifRev} → {md, meta?, view?, seq}: a version of a
       note put back over the revision read, with its records and its view; 404 no_version; 409 as
       a save's
DELETE doc?space=&path=[&v=md|html]  the document, or one version of two (last_version → 409); as the
       document API's, unpublished? the addresses of the pages that went with it
DELETE view?space=&path=  a note's custom view (`<stem>.view`, docs/views.md): its file goes, the note
       stays → {kind: "view", path}; 404 when it has none (asked again: as answered)
DELETE folder?space=&path=  every file under it, its board's too → {kind: "folder", path, files, unpublished?}; 404 none
POST   move  {from: {space?, path}, to: {space?, path}, kind: "document"|"folder", wait?} →
       {kind, from, to, files, links?}; with `wait`, 202 {indexing, pending} and nothing moved
       (*The links around a move*); to exactly `to`, never "into it", and a folder never onto another
       (409). Across sections: unpublished?; a document
       is ≤ 16 files; a folder goes 16 files a request, whole documents at a time, by path:
       `remaining` (files still where they were) until the same request, made again, answers
       without it, and `links` comes with that last answer. `to.path` "" = the top of another
       section, a folder only: what was in the
       folder is what is in the section (a folder that was just shared)
POST   links  the move's own body, and `after?` → as the document API's `links`
PUT    mount?space=&id=  {dir, was?} → {seq}: the share `id`, which sits in the section
       `space`, is in its folder `dir` ("" the top) from now on; 404 not shared from there
POST   copy  the same body → {kind, from, to, files}: every file written again at `to` as a new
       file (new id, rev 1), in the same section or another; 16 files; 409 a name that is taken.
       A copy takes no page and no link with it
PUT    board?space=&path=  {text, ifRev} → {file, seq}: the folder `path` shown as a board, its
       `boards.json` written over the revision read (null: none yet) through the commit a save goes
       through, by anyone who writes documents there; `file` = {fid, …its row};
       one there in another case keeps its name. 409 {rev: now|null} when it moved on, nothing
       written. 400: a text `parseBoards` reads as no board or a newer app's; `path` "" anywhere
       but a shared folder; a folder the section doesn't hold (nothing in it, no share sitting in it)
DELETE board?space=&path=  → {tombstone, seq}: shown as a folder again; the file goes, its row
       gone, `tombstone` = {fid, …its gone row}; 404 none
GET    tags?space=&dir=  {notes: {<fid>: [{name, value}]}}: every markdown note directly in `dir` ("" the
       top; never one beneath it), keyed by its file id, with its pairs for the listed tags — names as
       the list spells them, values as the note does, [] for none — from D1 `tags`, caught up first as
       a search with `tag` is: 202 {indexing, pending}. One request for a whole board
GET    search?q=&limit=&tag=&today=&zone=&after=  every section the person can open, as many as a
       request opens → {query, results: [{space, fid, path, matches, moreLines?, inName?,
       inComments?, facts: {created, createdBy, edited, editedBy}}], total, truncated?,
       notSearched?: [{space, path}], next?}; `next` is the `after` of the request that goes on.
       202 {indexing, pending}. tag= as the document API's where=: only those notes; q may then
       be empty, and every such note is listed
PUT    pages  {space?, path, slug?, title?, desc?} → 201|200 {slug, url, path, created}: a document;
       a folder → 400, as the document API's
DELETE pages?slug=  in whichever section of theirs holds it; elsewhere or nowhere → 404
PUT    home  {slug | null} → {home}; a page of the shared workspace (another section's → 409)
PUT    tags  {at, tag: {name, values, desc?}} → {tags, seq}: the tag that was `at` (any case), or a
       new one at the end, is now `tag`, trimmed, in its place; another of its name goes. 400 with
       the app's sentence (src/tags.ts `tagProblem`); renames no note
DELETE tags?name=  → {tags, seq}; 404 none of that name
```

Shared with the document API, never copied: `commit.ts`; `changes.ts`
(removing a document or a version, moving in and across sections, copying);
`publishing.ts`; `search.ts` (`searchIn`).

## The links around a move (`src/linkRewrite.ts`, `src/movedLinks.ts`)

A move by a browser or an agent leaves the notes that link to what moved
saying the old path. The worker writes them, by the rule a device writes its
own by (`afterMove` ⇄ `after_move`, [docs/cloud.md](../docs/cloud.md)
*Links*).

- **Never in the move's own change.** A browser is answered the number its
  change made (`seq`) and holds the list at it; a move that also wrote other
  notes would change files it was not told of. The notes are
  written after, one write a section, which every device takes in as a
  change made somewhere else.
- **Which notes** come from D1 `links`, so nothing is read to find them: in
  the section the thing is in now, and, when that is Library, in the mover's
  own My files (`walkedBy`). Never somebody else's My files. A private
  library is at the top of the workspace beside Library (`linkMount`,
  `search.ts`), so a move in it writes its notes' links into Library from
  where they are; a move in Library does not walk it, and its links open
  what moved by their records. A share is written for the links inside it
  only: where a share sits is each person's
  own, so a path between one of its notes and Library is not the worker's
  to say, and such a link stays as written. Its record still opens it.
- **The index is read up before the move, never after** (`indexBeforeMove`).
  A link with no record is in the index by the path it had when its note
  was read, and after the move that path leads nowhere. So a move asked for
  with `wait: true` while the index has more to read than a request reads
  answers `202 {indexing, pending}` and moves nothing; a move inside a
  section is checked first, so a refusal is said at once. The asker asks
  again while `pending` goes down and leaves `wait` out once it does not (a
  blob missing from the bucket keeps an index behind for good): then links
  with no record that were not read yet are left as written.
- **Waiting is the asker's to ask for, never the answer to a plain move.**
  `move` answered `200` to every move it made before links were written, and
  a `doklin` of then, or a script, reads any `2xx` as "moved". So without
  `wait` the answer is never `202`: the move is made at once and the links
  the index knows of are written, as when waiting got nowhere. `doklin` and
  the browser always ask with `wait` first.
- **What moved** is said by where it is now. Inside a section, a file at or
  under `to` was at `from`, which is exact because a folder never moves onto
  another. Between sections it is the source's tombstones (`to` = the
  section it went to), so a folder carried in parts, or into one that held
  files, is told apart file by file.
- **A request makes ≤ 50 bucket calls** and a note costs up to four, so a
  request writes one round: `ROUND_CALLS` when it is all the request does,
  what the move left of `ROUND_CALLS_AFTER_MOVE` in the move's own. The
  answer is `links: {rewritten, left, next?, skipped?}` (`LinksAnswer`,
  `wire.ts` ⇄ `Links`, `cli/src/commands.rs`: **change both**): `left` is
  how many notes are still to be looked at, null when that is not known (the
  index is behind, or the round failed: the move was made all the same), and
  `POST links` with `after: next` goes on from there until `left` is 0. A
  dry run answers the count from the index and reads no note.
- **A note another device holds the lease on is left** for that device's
  next save and counted in `skipped`, on the first round only. One the
  asking device holds is written first, in the move's own request: the page
  that asked reads it back with the move. This is the one write that reads
  a lease (`presence.ts`).
- A rewritten note is a revision like any other, `by` the mover. Its
  sidecar is written as a save writes it: the link records replaced, every
  other record kept, the file removed when nothing is left in it.

## Boards (`boards.json`; `src/boards.ts`, `src/webBoards.ts`)

A folder's `boards.json` (found whatever its case) says how the apps show the
folder as a board: the listed tag that groups its notes into columns, and
each card's rank (the format: `src/boards.ts`). It is the one file that
syncs and is not a document. It is stored, versioned and carried as a
document is: a folder's move, copy and delete (`changes.ts`, an agent's and
a browser's, in parts between sections) take every file under the folder.
Devices merge it by record (`tag`, each card, each unknown key), never as
text, and never make a conflict copy (`engine/src/boards.rs`, `mergeBoards`
in `src/web/merge.ts`).

**Agents never see it.** No agent surface shows it: `tree` (a folder holding
nothing else is no folder), `find`, search and its indexes (`search_text`,
`links`, `tags`), tags, comments, links and publishing. It has no document's name, so every route that reads or writes a
document refuses it (`400`, the unsynced sentence). A browser writes it
through `PUT|DELETE /api/web/board` alone. A section's own top holds one only
in a shared folder, whose top is a folder where it sits.

## Public routes (`src/public.ts`; no auth; GET/HEAD, else 405)

```
/                       root page if mapped and its file exists, else landing page
/<slug>                 note: <stem>.html framed when present, else markdown; ?v=md markdown
/<slug>/raw             html rendition verbatim, CSP sandbox
/<slug>/f/<id>/<n>/<name> a Drive file the page's note names, version n as the page shows it;
                        ?download; ranges; public, immutable (src/pageFiles.ts; /f/… for the root page)
/<slug>/p/<id>/<n>      its larger thumbnail
                        a slug is looked up in `pages` and served from the section that holds it
                        (cache key carries that section's number and id); held by nobody → 404,
                        uncached
anything else            404 page
```

Every page above goes out under the page policy — `default-src 'none'`, scripts only
from `<origin>/__web/<tag>/flowchart.js`, `tables.js` and `views.js`, no forms, no `<base>`
([docs/cloud-publishing.md](../docs/cloud-publishing.md)) — except an html document,
which keeps `sandbox allow-scripts allow-popups`. Every response of the worker's, the
API's included, carries `X-Content-Type-Options: nosniff`.

Static assets, served by Cloudflare from `doklin-cloud-web/` without running
the worker (free, uncounted; headers from its `_headers`, `cloud-worker/web/_headers`):

```
/__web/<tag>/flowchart.js  immutable, content-tagged (the tag is spliced into the worker);
/__web/<tag>/tables.js     the three scripts a public page runs, each named only on a page
/__web/<tag>/views.js      that needs it
/__web/fonts/<file>      the app's bundled fonts, a week
/og.png · /favicon.ico · /apple-touch-icon.png   a week
/robots.txt
/app                     the browser version's page (`app.html`, served without its extension:
                         Cloudflare's default `html_handling`); `no-cache`; its own policy:
                         `script-src 'self'`, `connect-src 'self'`, `frame-ancestors 'none'`
/app/assets/<name>-<hash>  its scripts, styles and fonts; immutable
/app/gate.js             what the page runs first, as written (`src/web/gate.js`)
/app/frame               the page an html document is shown in (`app/frame.html`); `no-cache`;
                         `sandbox allow-scripts allow-popups; frame-ancestors 'self'`
```

**No path may match two rules that set the same header**: Cloudflare joins
them with a comma, and two policies joined are two policies, both enforced.
`/app`, `/app/frame` and `/app/assets/*` are three rules that never meet.

One of those paths that reaches the worker names nothing: a 404, no bucket read.

## Bucket (`src/layout.ts`)

```
workspace.json   {id, name, createdAt, createdBy: {deviceId, deviceName}}; create-only; bound iff present
blobs/<fileId>/<hash>   immutable; hash = sha256 hex prefix, 16–64 chars
versions/index.json     {version, horizonDays, snapshots: [{id, ts, device, reason, files, bytes,
                        digest, pinned?, label?, restoredFrom?}]}; CAS on etag
versions/snapshots/<id>.json.gz  id = <ts13>-<deviceId>; immutable
versions/blobs/<hash>   gzip'd, FULL sha256; immutable
spaces/<spaceId>/…      one space: blobs/, versions/ again, under its prefix
keys/seal               32 random bytes, create-only: what `src/seal.ts` seals a row's secrets with
manifest.json           on a domain bound before worker 63, under the section's prefix:
                        {"version":8}, which turns away a worker or app from before then; nothing
                        reads it
```

Bind makes Library's row in `sections`, then puts `workspace.json`
`onlyIf: {etagDoesNotMatch: "*"}`: a bind dying midway leaves a free domain.
Caps: file 25 MB; a change 4 MB; a section 5000 files, 10,000 gone rows, 5000
pages; path 1024 chars, 12 segments; name 80; title 300; desc 600. Ids
`^[a-z0-9][a-z0-9_-]{2,63}$`.

## File list (`src/files.ts`, `src/syncFiles.ts` ⇄ `engine/src/cloud/manifest.rs`, `src/web/workspace.ts`)

Each section's list is rows of D1: a `sections` row, a `files` row per file
and per gone one, `pages` and `mounts`. A row on the wire (`WireRow`,
`src/wire.ts`):

```json
{ "id": "f-3kq8x1", "path": "Projects/plan.md", "rev": 7, "seq": 812, "hash": "9c1e…", "size": 4310,
  "mtime": 1757000000000, "by": "m-1a2b3c4d", "made": 1756000000000, "madeBy": "m-1a2b3c4d" }
{ "id": "f-old", "path": "Scratch.md", "rev": 3, "seq": 790, "by": "m-1a2b3c4d", "gone": 1756800000000 }
```

and on the last page, when whole or changed since: `pages` `{"k7m2p9qx": {"file": "f-3kq8x1",
"title": "The plan", "desc": "…", "by": "…", "at": …}, "home": {"file": …, "root": true, …}}`,
`mounts` `{"s-0a1b2c3d": {"dir": "Work", "rev": 2, "by": …, "was": "Work/Finance"}}`, `tags`
(Library's) `[{"name": "status", "values": ["Todo", "Doing", "Done"], "desc": …}]`.

- **A number per section** (`sections.seq`): every change moves it by one and
  stamps the rows it wrote, so the rows changed since N are the ones stamped
  higher (`files_seq`). A device keeps the number it holds the list at, and
  takes a change's answer as its own only when it is that number plus one.
- **Gone rows age out.** A removed file stays a row with `gone` (when) for
  `GONE_TTL_MS` (30 days ⇄ `TOMBSTONE_TTL`, `engine/src/cloud/unit.rs`,
  **change both**); the next change removes older ones and moves `horizon`
  past them. A device asking since a number below the horizon, or above the
  section's own (a domain wiped and bound again), is answered `whole`, and
  takes a file it synced that no row names as deleted.
- **A change is guarded by what it was made over.** Each row names its
  `base`: the revision it read and whether it was gone, or null for one it
  never saw. A live base needs the row live at that revision; a null or gone
  one needs the row absent or gone. `pages`, `mounts`, `tags` are sent whole
  and need the part unchanged since `seen`. Anything else is `409 stale`, and
  nothing is stored: the batch is one D1 transaction (`changeStatements`,
  `guard_fail`).
- Every row and page has `by`: a member's id or an agent's (`m-` or `a-` +
  8 hex). `mtime` and `by` are the last edit's: a move or a rename keeps
  both (`Tx.move` ⇄ `build_manifest`, `engine/src/cloud/unit.rs`, **change
  both**).
- **A file's making is the domain's** (`made`, `madeBy`; `made_at`,
  `made_by`): set by its row's first write, never sent by a writer and never
  changed — from the same id's row in another section (a move between
  sections), else from the latest gone row at its path with its bytes (put
  back as it was), else that write's `mtime` (or now) and `by`. A gone row
  keeps it; a row from before schema 22 has none. A writer holds its own
  change without reading it back, so a change's answer says the making of
  every file it left live (`storedAnswer`). A gone row may carry `to`: the file moved to another section, not
  deleted — a space id, or `""` for the shared workspace; sharing is that
  move, for every file of the item.
- `mounts` says where each share that sits in this section is: the folder of
  it its item is in (`dir`, `""` the top), and where the item was when it was
  shared (`was`; a document's without its extension), which is how its owner's
  other devices find the files they already have. **It never decides who can
  open a share** — that is D1's `parent`. The worker writes an entry when a
  share is made or moved here and takes it out when one is erased or moved
  away (`mounts.ts`); a device writes only a new `dir`. No entry is the top.
  None is taken in Library's list, or in a shared document's (`400`).
- A shared document's list holds one document at its root and nothing
  else: every path is `<name>.<ext>`, one name, never a `boards.json` (`400`
  with a sentence).
- A change's rows are checked as they come (`rowProblem`, `changeProblem`,
  `src/manifest.ts`): ids, hashes, relative paths (no traversal), rev/size
  ranges, slug grammar and reserved words, ≤ 1 `root` (none in a space),
  `mounts`' shape. One path per live file case-insensitively (`path_key`, the
  path lower-cased as JavaScript does it), no file where a folder is or
  inside another, and the caps are the batch's. Merge semantics are the
  engine's.
- **A page lives as long as its file.** A page is one document's, by the id
  of its markdown file, else its html (`file`): a rename or a move carries it,
  and nothing else names a path. Its file is a live row and a document
  (`isDocument`, `src/layout.ts` ⇄ `is_document`, `engine/src/lib.rs`,
  **change both**), or the change is refused (`400`, a sentence); a change
  that removes a file removes its pages and moves `pages_seq`, and a
  removal's answer names them (`unpublished`). A slug is one section's
  (`pages.slug` is the key): another's → `409 taken`. A folder has no page.
- Only documents, and boards: every row names a path `syncs` takes
  (`src/layout.ts` ⇄ `engine/src/lib.rs`, **change both**): the last
  segment, ASCII-lowercased, longer than and ending in `.md` `.markdown`
  `.mdown` `.mkd` `.html`, `.meta.jsonl` or `.view`, or exactly `boards.json`.
  Anything else → `400` with a sentence.
- `tags` is the workspace's tag list, in order, Library's alone (another
  section's with any → `400`), held to the app's rules (`listProblem`,
  `src/tags.ts` ⇄ `engine/src/cloud/tags.rs`, **change both**): each name and
  value, ≥ 1 value, no name or value twice in any case, ≤ 50 tags of ≤ 50
  values, `desc` ≤ 1000 characters. Every writer keeps it as it found it but
  for its own change, over the list as it is then: the later change wins.
- **A request costs what it touches.** It reads the rows it asks about
  (`FileList`), once each, and writes the rows its change touches; only a
  search's names, a deep listing (in pages) and a whole read go over a
  section's rows. The worker's tests check every hot query's plan: two
  shapes read every row — several path keys in one `IN`, and a join sorted
  by path — and are not used.
- **A hot route waits on the database once.** Each wait is a far device's:
  a Worker runs where the request came in, and every statement or batch it
  sends crosses to the database and back (about 0.16 s from Marseille to
  Singapore), so queries are sent together, never one after another's
  answer. A list read sends the section's row, the rows, and the pages and
  mounts (read only when their number is past the device's) in one batch
  (`readList`); a space's sends its gate in it too, and answers nothing read
  until the gate lets the caller in (`opensList`). Whether a read is whole
  is guessed from what the device sent and read again when the row says
  otherwise. The poll's batch carries Library's row, and a beat's writes
  (`readHere`, `recordBeat`). The sign-in is read beside them (*Ahead of
  the sign-in's read*). The worker's tests count the waits (`waits`,
  `test/fake-d1.mjs`).

## D1 (`src/schema.ts`, `SCHEMA_VERSION`)

```sql
meta         (key PK, schema_version)          survives wipe
members      (id m-…, email UNIQUE normalized, name, role, created_at, last_seen_at, disabled)
tokens       (hash PK, id t-…, member_id → members CASCADE, device_id, device_name, created_at)
invites      (hash PK, id i-…, member_id → members CASCADE, created_at, expires_at)
presence     (device_id PK, member_id, device_name, space_id '' = shared, path?, ts, until)
             read and swept by until (the beat's ttl from ts)
leases       ((space_id, path) PK, path lowercased, device_id, member_id, device_name, until)
             until = the claiming beat's
agents       (id a-…, name, scopes, created_at, last_used_at, member_id)
agent_codes  (hash PK, id c-…, agent_id → agents CASCADE, created_at, expires_at)
agent_tokens (hash PK, id t-…, agent_id → agents CASCADE, host, created_at)
search_text  ((space_id, fid) PK, signature, folded, misfit)  space_id '' = shared; md file id, else html;
             signature = what the row (and its links and tags) was read from, a note's view's hash
             last where it has one; folded NULL past 1 MB; misfit 1 when the note's view no longer
             fits it, 0 when it does, NULL with no view (or past 1 MB)
             a Drive file's (`d-`, signature NULL): its name and description, the Drive's to write
search_at    (space_id PK, seq, walk, walked)  the number the mirror is current at; while a walk
             over every file goes on, the path key it reached and the files it passed
links        ((space_id, fid, target) PK)  a note's md file id → each file it links to; '' shared; by target
tags         ((space_id, fid, name) PK, value, folded, member)  a note's md file id → each pair of
             its block; name and folded lower-cased; member = whom the value names, the member
             id the note's person records file its name under (NULL none), which a person tag's
             filter compares; by (space_id, name, folded)
             a Drive file's (`d-`) rows are its tags, set by the Drive's route alone: the
             documents' catch-up and search never touch a `d-` row, nor the Drive's a note's
             (`src/search.ts` ⇄ `src/driveTags.ts`, **change both**; `docs/drive.md`, *D1*)
superadmin     (id = 1 PK, member_id)   who last traded the key; one row or none
spent_keys     (hash PK, spent_at)      keys already traded; a wipe keeps it
removed_tokens (hash PK, removed_at)    credentials an owner took away; emptied by a wipe
spaces        (id s-…|p-…, kind private|team|folder|document, name, created_by, created_at,
               parent, deleted_at)   parent = the space it sits in (NULL a My files, a private
               library); deleted_at set on a deleted share and all inside it; by parent
space_members ((member_id, space_id) PK, added_by, added_at)   who a space is shared with; a My
               files holds its one person
sections      (space_id PK, seq, horizon, files, gone, name, tags, pages_seq, mounts_seq, tags_seq,
               versions_days, swept_to)   a section's list: its number, how far gone rows aged out,
               its counts (the caps), its name, Library's tags (JSON), the numbers its parts last
               changed at; how long its people keep versions (NULL forever), and the copy a sweep
               cut short got to
files         ((space_id, fid) PK, path, path_key, rev, hash, size, mtime, by_id, seq, gone,
               gone_at, to_space, made_at, made_by)   a row per file and gone one; unique
               (space_id, path_key) where not gone; by (space_id, seq); by fid; gone ones by
               (space_id, gone_at) and (space_id, path_key)
note_versions ((space_id, fid, rev) PK, hash, size, at, by_id, meta, view, name, kept_at)   what a
               note said at `rev`, who wrote it and when; meta and view its sidecar's and its view's
               copies then, <fid>/<hash>; kept_at = when something else was written over it; by
               (space_id, fid, hash)
pages         (slug PK, space_id, fid, title, desc, root, by_id, at)   every public address; by
               (space_id, fid)
mounts        ((space_id, id) PK, dir, rev, by_id, was)   where a share sits in its section
guard_fail    (stale, clash, full)      CHECK (= 0) each: a batch that finds a row moved on, a
                                        path taken or a cap passed inserts a 1, and fails whole;
                                        never holds a row
notifications (id n-… minted by the table, member_id, kind shared|mention|tagged|unowned|
               integration|answered|webhook, actor, space_id, file_id, tag, at, read_at)   member_id = whose it is
               to read; actor = a member, an agent or an integration; space_id = the share or private library, or a mention's
               section ('' = shared); file_id = a mention's file, '' otherwise; tag = the
               person tag a `tagged` row puts its reader in, a `webhook` row's trouble, NULL otherwise; by (member_id,
               at, id), and the unread rows by (member_id, at, space_id)
push_devices  (token_id PK, member_id, address, env production|sandbox, key, key_id, at)
               a sign-in told while its app is closed (Push); by member_id; no foreign key:
               every route that ends a sign-in deletes its row, and a send joins `tokens`
connections   ((member_id, service) PK, how key|signin, hook UNIQUE, hook_id, secret, key,
               account_name, account_email, space_id, dir, chosen_at, private, zone, made_at, heard_at,
               unsigned_at, every, check_at, checked_at, checking_until, folders, typed, trouble,
               trouble_at)   a person's account with another service; secret and key sealed;
               hook_id = the webhook its key made there, '' for none;
               space_id NULL until a folder is chosen, '' Library; for one signed in to, check_at
               = when it is checked next, checking_until = held by the request that does;
               checked_at = when it last was, or from when a key that took over has yet to list
connection_items ((member_id, service, item) PK, state waiting|in|left, why, title, at, told_at,
               changed_at, space_id, file_id, claimed_until)   what the service said is ready;
               space_id and file_id = its note; changed_at = as the service listed it, for one
               signed in to; by (member_id, service, told_at), the waiting ones by told_at
connection_sign_ins (state PK, member_id, service, begun, made_at)   a sign-in on its way, `state`
               hashed and `begun` sealed; good 15 minutes, once
webhooks      (agent_id PK, service, url, key, host, domain, made_at, most, day, calls, files_at,
               failing_at, paused, paused_at, claimed_until)   where an agent is called; url and
               key sealed; `calls` about notes on `day`; `domain` this one, for the links in a call
webhook_folders ((agent_id, space_id, dir_key) PK, dir, added, changed, removed, at, lost_at)
               a folder it is called about; by space_id
webhook_files ((agent_id, space_id, fid) PK, was, was_hash, now, now_hash, due, rev, called_at, at)
               a note something happened to: where it was before what is not told, where it is, and
               when that can be told; by (agent_id, due)
webhook_calls ((agent_id, id) PK, kind tag|files, state, why, at, next_at, space_id, file_id, dir,
               thread, comment, said, added, changed, removed)   the calls made, 90 days; `said` a
               tag's comment until it is sent; by (agent_id, at), next_at and (space_id, file_id, thread)
settings      (key PK, value)           key plan: free | paid; key push: on | off, absent = on;
                                        keys cloudflare.account, cloudflare.script: where the
                                        worker found itself; release.latest; a wipe keeps it
usage         (who PK, day, requests, at)  who = tokenId, day = floor(ms / 86400000); one report a
                                        credential, yesterday's swept by the next; a wipe keeps it
moves         ((to_space, to_key) PK, to_path, from_space, from_key, from_path, kind, by, answer,
               pages, at, after, done)  a browser's or an agent's move, noted before it is stored
                                        (*Sent again*); to_key = to_path lowercased; by (from_space,
                                        from_key, at); older than a day swept by the next settle
worker_update (id = 1 PK, tag, worker, phase, upload, done, release, staged, previous, by, at,
               error)   the update under way or the last; upload = the session's JWT, done =
                        its completion's; previous = the version it was staged beside
worker_update_files (hash PK, type, at, length, sent)   a file of it: where it is in the
                        release's web file, and whether Cloudflare holds it
drive_*       the Drive's twelve tables (step 23): `docs/drive.md`, *D1*
```

`members.disabled = 1` is a removed person: no tokens, not listed, still in
`/api/meta` `people`, as `gone`. `hash` columns are `sha256(token or code)`. Migrations: ordered `STEPS` run
on `/api/meta`, idempotent `CREATE … IF NOT EXISTS`, then `UPDATE meta SET
schema_version = <to> WHERE key = 'schema' AND schema_version = <the version read>`
so concurrent isolates converge. A table whose rows are worth keeping never
changes shape by `DROP`: a step that adds a column to one adds it only when a
read of it fails (`ALTER TABLE … ADD COLUMN` is not idempotent). One that holds
only what lapses in minutes (`presence`) is dropped and made again. Updates ship no migrations
directory: add a step, never a wrangler migration. A step runs while the
worker before it still serves everyone (the update checks the new version's
`/api/meta` before the switch), so it never breaks that worker: a table or
column goes only in a later step, once no worker in use reads it. A step that has shipped is
never renumbered or removed: a database stores only the number it reached, so a
number that changes meaning makes the runner skip a step it never ran.
Single-primary: no read replicas (a lease two Macs both believe they hold is
worse than none).

## Deploying

```sh
curl -fsSL https://github.com/boat-builder/doklin/releases/latest/download/doklin-cloud-worker.js -o doklin-cloud-worker.js
curl -fsSL https://github.com/boat-builder/doklin/releases/latest/download/doklin-cloud-web.tar.gz | tar -xz   # doklin-cloud-web/
npx -y wrangler@4 whoami
npx -y wrangler@4 r2 bucket create doklin-notes-example-com
npx -y wrangler@4 d1 create doklin-notes-example-com      # prints database_id
# wrangler.toml from cloud-worker/wrangler.toml.example: account id, database id, names, domain
npx -y wrangler@4 secret put OWNER_TOKEN
npx -y wrangler@4 deploy
curl -fsS -H "Authorization: Bearer $KEY" https://notes.example.com/api/meta     # d1 must be a number
```

After that the worker updates itself (*Updating itself*). A worker before v61
can't: deploy the latest release's worker over it once the same way, with a
`wrangler.toml` naming the domain's own worker, bucket and database
(`wrangler d1 info <name>` prints its id) — a name that doesn't exist deploys
a second worker.

`wrangler.toml` serves `[assets] directory = "doklin-cloud-web"`, declares the
timer's `[triggers] crons = ["*/5 * * * *"]` (one of an account's five on Free),
and carries two `[[ratelimits]]` blocks, `DEVICE_LIMIT` and `AGENT_LIMIT`
(namespaces `1001`, `1002`). The setup prompt and the example write the same
lines, held together by `verify-harness/cloudprompts.test.mjs`; a release
describes the example's for a worker updating itself. A namespace is the account's, so two
domains on one account share it; their keys (token ids) never meet.

Names: `notes.example.com` → `doklin-notes-example-com`; workers.dev name
`sherin-notes` → `doklin-sherin-notes` (`resourceName`, `src/cloudPrompts.ts`).
Teardown: app wipe, then `wrangler delete`, `wrangler d1 delete`, `wrangler r2 bucket delete`.

## Developing

```sh
pnpm typecheck:worker
pnpm test:worker       # node cloud-worker/test/run.mjs [--bundle <file>]; fake R2, D1 on node:sqlite
pnpm bundle:worker     # node scripts/bundle-worker.mjs [--no-app] → cloud-worker/dist/ (worker + doklin-cloud-web/)
node verify-harness/serve-worker.mjs   # bundle over test/seed.mjs on :8787
node verify-harness/drive-cli.mjs      # built cli/ against the worker
node verify-harness/drive-web.mjs      # the browser version, built, in real browsers over https
```
