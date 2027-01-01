// The D1 database beside the bucket: its schema, and the runner that owns it.
//
// An update ships ONE bundled JS file and no migrations directory, so
// `wrangler d1 migrations apply` is not available to a domain being updated:
// the worker has to migrate itself. It does that from an ordered list of
// steps and a `schema_version` in `meta`, and three properties keep that safe
// when two isolates reach the database at the same moment:
//
//   · Idempotent statements. Every step is `CREATE TABLE IF NOT EXISTS` and
//     `CREATE INDEX IF NOT EXISTS`, so a step that runs twice converges
//     instead of colliding. A table whose shape changes is dropped and made
//     again only when it holds nothing worth keeping. One that does hold
//     something gains a column instead, and only after the step has looked
//     and found it missing: `ALTER TABLE … ADD COLUMN` is not idempotent.
//   · A guarded bump. The version only ever moves with
//     `UPDATE meta SET schema_version = <to> WHERE schema_version = <read>`,
//     so exactly one isolate wins each step and the loser re-reads and finds
//     the work done. A statement that moves *data* cannot lean on being
//     repeatable, so it carries the guard itself: it names the version it
//     migrates from in its own WHERE, and moves nothing once the bump has
//     landed.
//   · A per-isolate flag. `migrated` only goes false → true, so a stale one
//     costs one extra pass over idempotent statements, never a wrong answer.
//
// A step that has shipped is never renumbered or removed: a database stores
// only the number it reached, so a number that changes meaning makes the
// runner skip a step it never ran.
//
// A worker whose `DB` binding is missing or broken still answers the probe
// and reports `d1: null`. Nobody can sign in to it: every credential is a row
// here (members.ts), the superadmin's devices' included, so a database that
// cannot answer is a workspace that is down for everyone until it answers
// again.

import type { Env } from "./env";

type Step = {
  /** The schema version this step produces. */
  to: number;
  /** The tables it creates — what a wipe empties, in this order. One a wipe
   *  leaves, as it leaves `meta`, is made by `sql` and not listed. */
  tables: readonly string[];
  /** Idempotent statements, run in order before the version is bumped. */
  sql: readonly string[];
  /** Columns a table that holds something gains: each added only after the
   *  runner has looked and found it missing, then `sql` runs. */
  columns?: readonly { table: string; name: string; type: string }[];
  /** Columns a table loses once `sql` has moved what they held: each dropped
   *  only after the runner has looked and found it there, in one transaction
   *  with the bump. With every one of them gone, what they held has moved,
   *  and `sql` is not run again. */
  drops?: readonly { table: string; name: string }[];
};

/** Where a database starts once `meta` exists: Doklin's, and empty. */
const BASE_VERSION = 1;

const STEPS: readonly Step[] = [
  {
    // People and the credentials they hold. The separation is the whole
    // point: a *member* is permanent and keyed by their email, so a new Mac
    // re-reaches the same person; a *token* is per-device and disposable; an
    // *invite* is a token that has not been claimed yet. Nothing here stores
    // a code or a token in the clear — every credential table is keyed by
    // the sha256 of the secret, so the database is not a list of credentials.
    //
    // `superadmin` says who the one superadmin is: the person who last proved
    // they control the Cloudflare account, by trading the domain's key
    // (`claimSuperadmin`, members.ts). The CHECK is what makes a second
    // superadmin impossible to write.
    //
    // `spent_keys` remembers each key already traded, by its sha256, so a
    // key works once: a copy left in an agent's chat after setup or a
    // recovery lets nobody in. A wipe leaves it, as it leaves `meta` —
    // otherwise the key a freed domain was set up with would bind it again.
    //
    // `removed_tokens` remembers the credentials an owner took away, by the
    // same sha256 `tokens` held them under. It is what lets the worker tell
    // a Mac "your access was removed" — the one answer that has that Mac
    // delete its copy of the workspace — apart from a token it has merely
    // never heard of (a wiped domain's), which deletes nothing.
    //
    // Who is here, a row per device: an upsert of one row is atomic by
    // itself. Who holds which document, a row per leased path: one atomic
    // upsert is the whole of acquiring, renewing and refusing — the primary
    // key is the lock, and the upsert's WHERE says whose it may be. Both are
    // advisory, lapse by their time rather than by a reaper, and carry the
    // space each row is in. No index on `ts` or `device_id`: each table holds
    // a row per live device or open document, and an index would be a second
    // write on every beat.
    //
    // Agents and the credentials they hold — the same three lifetimes as
    // people, in tables of their own: an agent is not a member (no email,
    // permissions a member does not have, and a token that is only answered
    // on the document API). `scopes` is the permissions, space-separated
    // ("read comment edit"): four fixed words do not earn a table. `host` is
    // what the machine that logged in calls itself — a label for the People
    // view, never authority. `member_id` is the person the agent belongs to,
    // and sees what they see.
    //
    // The search mirror, once per space ('' the shared workspace): one row
    // per document holding its text, lower-cased, so "which documents contain
    // this" is one scan instead of a blob read per document, and a search
    // reads only the text its caller's person may read. `search_state` is the
    // manifest etag each space's mirror was last whole at, and `held` — a
    // JSON map of file id to the content hashes each row was read from, until
    // step 16 moved those onto the rows. Derived data, all of it: a wipe empties it and the next search fills
    // it again.
    //
    // Spaces: a person's My files, or something shared, is a small
    // workspace of its own stored under `spaces/<id>/` in the bucket, with
    // its own people. The shared workspace is not a row here — it is
    // everything outside that prefix, and everybody's. `spaces.etag` is the
    // space's manifest etag, written by the worker after each write it makes
    // there: it is how one poll says which of a person's spaces moved without
    // a bucket read for each. `addresses` says which space each public
    // address belongs to ('' the shared workspace): the primary key is what
    // makes an address one space's, and it is how the renderer finds a page
    // that is not in the shared workspace's own map.
    to: 9,
    // Children before parents: the wipe walks this list in order, so it
    // empties the tables that reference `members` and `agents` before those
    // themselves, and never leans on whether foreign keys are being enforced.
    tables: [
      "tokens",
      "invites",
      "members",
      "presence",
      "leases",
      "agent_tokens",
      "agent_codes",
      "agents",
      "search_text",
      "removed_tokens",
      "space_members",
      "spaces",
      "superadmin",
    ],
    sql: [
      `CREATE TABLE IF NOT EXISTS members (
         id           TEXT PRIMARY KEY,         -- m-xxxxxxxx
         email        TEXT NOT NULL UNIQUE,     -- normalized: trimmed, lowercased
         name         TEXT NOT NULL,
         role         TEXT NOT NULL,            -- 'owner' | 'member'
         created_at   INTEGER NOT NULL,
         last_seen_at INTEGER,                  -- written by the presence beat, not by auth
         disabled     INTEGER NOT NULL DEFAULT 0
       )`,
      `CREATE TABLE IF NOT EXISTS tokens (
         hash        TEXT PRIMARY KEY,          -- sha256(token) — the auth lookup
         id          TEXT NOT NULL,             -- t-xxxxxxxx, what revocation names
         member_id   TEXT NOT NULL REFERENCES members(id) ON DELETE CASCADE,
         device_id   TEXT,
         device_name TEXT,
         created_at  INTEGER NOT NULL
       )`,
      `CREATE INDEX IF NOT EXISTS tokens_by_member ON tokens(member_id)`,
      `CREATE TABLE IF NOT EXISTS invites (
         hash       TEXT PRIMARY KEY,           -- sha256(code) — never the plaintext
         id         TEXT NOT NULL,              -- i-xxxxxxxx
         member_id  TEXT NOT NULL REFERENCES members(id) ON DELETE CASCADE,
         created_at INTEGER NOT NULL,
         expires_at INTEGER NOT NULL
       )`,
      `CREATE INDEX IF NOT EXISTS invites_by_member ON invites(member_id)`,
      `CREATE TABLE IF NOT EXISTS superadmin (
         id        INTEGER PRIMARY KEY CHECK (id = 1),  -- one row, or none
         member_id TEXT NOT NULL                        -- m-xxxxxxxx
       )`,
      `CREATE TABLE IF NOT EXISTS spent_keys (
         hash     TEXT PRIMARY KEY,             -- sha256(key), as it was traded
         spent_at INTEGER NOT NULL
       )`,
      `CREATE TABLE IF NOT EXISTS removed_tokens (
         hash       TEXT PRIMARY KEY,           -- sha256(token), as the tokens table held it
         removed_at INTEGER NOT NULL
       )`,
      `CREATE TABLE IF NOT EXISTS presence (
         device_id   TEXT PRIMARY KEY,          -- x-doklin-device
         member_id   TEXT,                      -- the person
         device_name TEXT NOT NULL,
         space_id    TEXT NOT NULL DEFAULT '',  -- the space its path is in; '' the shared workspace
         path        TEXT,                      -- what they are editing, when anything
         ts          INTEGER NOT NULL
       )`,
      `CREATE TABLE IF NOT EXISTS leases (
         space_id    TEXT NOT NULL DEFAULT '',  -- '' the shared workspace
         path        TEXT NOT NULL,             -- relative to its space, lowercased
         device_id   TEXT NOT NULL,             -- the Mac that holds it
         member_id   TEXT,                      -- whose Mac
         device_name TEXT NOT NULL,
         until       INTEGER NOT NULL,
         PRIMARY KEY (space_id, path)
       )`,
      `CREATE TABLE IF NOT EXISTS agents (
         id           TEXT PRIMARY KEY,         -- a-xxxxxxxx
         name         TEXT NOT NULL,
         scopes       TEXT NOT NULL,            -- 'read comment edit publish', any subset holding 'read'
         created_at   INTEGER NOT NULL,
         last_used_at INTEGER,                  -- moved by a request, at most once an hour
         member_id    TEXT                      -- m-xxxxxxxx: whose agent it is
       )`,
      `CREATE TABLE IF NOT EXISTS agent_codes (
         hash       TEXT PRIMARY KEY,           -- sha256(code) — never the plaintext
         id         TEXT NOT NULL,              -- c-xxxxxxxx
         agent_id   TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
         created_at INTEGER NOT NULL,
         expires_at INTEGER NOT NULL
       )`,
      `CREATE INDEX IF NOT EXISTS agent_codes_by_agent ON agent_codes(agent_id)`,
      `CREATE TABLE IF NOT EXISTS agent_tokens (
         hash       TEXT PRIMARY KEY,           -- sha256(token) — the auth lookup
         id         TEXT NOT NULL,              -- t-xxxxxxxx, what revocation names
         agent_id   TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
         host       TEXT NOT NULL,
         created_at INTEGER NOT NULL
       )`,
      `CREATE INDEX IF NOT EXISTS agent_tokens_by_agent ON agent_tokens(agent_id)`,
      `CREATE TABLE IF NOT EXISTS search_text (
         space_id TEXT NOT NULL,                -- '' the shared workspace
         fid      TEXT NOT NULL,                -- the document's markdown file, or its html when it has no markdown
         folded   TEXT,                         -- lower-cased text, then comment bodies; NULL when too large to hold
         PRIMARY KEY (space_id, fid)
       )`,
      `CREATE TABLE IF NOT EXISTS search_state (
         space_id TEXT PRIMARY KEY,             -- '' the shared workspace
         etag     TEXT NOT NULL,                -- the manifest etag the mirror was last whole at ('' = never)
         held     TEXT NOT NULL                 -- {"<fid>": "<text hash>.<sidecar hash>"} for every row above
       )`,
      `CREATE TABLE IF NOT EXISTS spaces (
         id         TEXT PRIMARY KEY,           -- s-xxxxxxxx a share; p-xxxxxxxx a My files, after its member's id
         kind       TEXT NOT NULL,              -- 'private' | 'folder' | 'document'
         name       TEXT NOT NULL,
         created_by TEXT NOT NULL,              -- m-xxxxxxxx
         created_at INTEGER NOT NULL,
         etag       TEXT NOT NULL               -- its manifest's etag, as of the worker's last write there
       )`,
      `CREATE TABLE IF NOT EXISTS space_members (
         member_id TEXT NOT NULL,
         space_id  TEXT NOT NULL,
         added_by  TEXT NOT NULL,               -- m-xxxxxxxx
         added_at  INTEGER NOT NULL,
         PRIMARY KEY (member_id, space_id)      -- "which spaces is this person in" is the poll's question
       )`,
      `CREATE INDEX IF NOT EXISTS space_members_by_space ON space_members(space_id)`,
      `CREATE TABLE IF NOT EXISTS addresses (
         slug     TEXT PRIMARY KEY,
         space_id TEXT NOT NULL                 -- '' is the shared workspace
       )`,
      `CREATE INDEX IF NOT EXISTS addresses_by_space ON addresses(space_id)`,
    ],
  },
  {
    // What the account may spend and what it has spent (limits.ts).
    // `settings` holds the domain's own choices, a row each: `plan` is which
    // Cloudflare plan the account is on, the superadmin's to say. `usage`
    // holds each credential's own report of its requests today
    // (`x-doklin-used`), a row per token, replaced by the next report and
    // swept the day after. Both are the Cloudflare account's rather than the
    // workspace's, so a wipe leaves them, as it leaves `spent_keys`: the
    // account has spent today what it has, whichever workspace is next.
    //
    // A beat says how long it holds, so a presence row carries when it
    // lapses (`until`). Presence holds only what the last beats wrote, so it
    // is made again with the column: dropping it costs a beat.
    to: 10,
    tables: [],
    sql: [
      `CREATE TABLE IF NOT EXISTS settings (
         key   TEXT PRIMARY KEY,                -- 'plan'
         value TEXT NOT NULL                    -- 'free' | 'paid'
       )`,
      `CREATE TABLE IF NOT EXISTS usage (
         who      TEXT PRIMARY KEY,             -- the token id: a device's, or an agent machine's
         day      INTEGER NOT NULL,             -- the UTC day it counts, floor(ms / 86400000)
         requests INTEGER NOT NULL,             -- its requests that day, as it reported them
         at       INTEGER NOT NULL              -- when the report was written
       )`,
      `DROP TABLE IF EXISTS presence`,
      `CREATE TABLE IF NOT EXISTS presence (
         device_id   TEXT PRIMARY KEY,          -- x-doklin-device
         member_id   TEXT,                      -- the person
         device_name TEXT NOT NULL,
         space_id    TEXT NOT NULL DEFAULT '',  -- the space its path is in; '' the shared workspace
         path        TEXT,                      -- what they are editing, when anything
         ts          INTEGER NOT NULL,          -- the last beat
         until       INTEGER NOT NULL           -- when it lapses: the beat's ttl on from ts
       )`,
    ],
  },
  {
    // Which document links to which (search.ts, `targetsOf`): a row per
    // note and file it links to, in the section the note is in, so "what
    // links to this" is one look-up by target, filtered by the sections the
    // asker can see. Derived, like the search mirror beside it: the same
    // catch-up fills both, the signature it records says what is current
    // for both, and a wipe empties it.
    to: 11,
    tables: ["links"],
    sql: [
      `CREATE TABLE IF NOT EXISTS links (
         space_id TEXT NOT NULL,                -- '' the shared workspace: the section the linking note is in
         fid      TEXT NOT NULL,                -- the linking note's markdown file
         target   TEXT NOT NULL,                -- a file it links to, in whichever section
         PRIMARY KEY (space_id, fid, target)
       )`,
      `CREATE INDEX IF NOT EXISTS links_by_target ON links(target)`,
    ],
  },
  {
    // A note's frontmatter pairs (search.ts, `pairsOf`), so "which notes
    // have status Doing" is one look-up, filtered by the sections the asker
    // can see. Every pair, not only the listed tags', so a tag added to the
    // list later needs no note read again. The name is lower-cased, and so
    // is `folded`, the value a filter matches: tags match whatever their
    // case (src/tags.ts). Derived like `links` beside it: the same catch-up
    // fills both, and a wipe empties it.
    to: 12,
    tables: ["tags"],
    sql: [
      `CREATE TABLE IF NOT EXISTS tags (
         space_id TEXT NOT NULL,                -- '' the shared workspace
         fid      TEXT NOT NULL,                -- the note's markdown file
         name     TEXT NOT NULL,                -- the pair's key, lower-cased: the first line keyed so
         value    TEXT NOT NULL,                -- its value as the note spells it
         folded   TEXT NOT NULL,                -- the value, lower-cased
         PRIMARY KEY (space_id, fid, name)
       )`,
      `CREATE INDEX IF NOT EXISTS tags_by_value ON tags(space_id, name, folded)`,
    ],
  },
  {
    // Sections are a tree (spaces.ts). `parent` is the section a share sits
    // in — a My files, or another share — and NULL for a My files: whoever
    // can open a section can open everything beneath it, so `space_members`
    // holds only the people a share itself is shared with. `deleted_at` is
    // when a share was deleted, on it and on every share beneath it: the
    // rows and what they stored stay for thirty days (sweep.ts), so it can
    // be restored whole.
    to: 13,
    tables: [],
    columns: [
      { table: "spaces", name: "parent", type: "TEXT" },
      { table: "spaces", name: "deleted_at", type: "INTEGER" },
    ],
    sql: [`CREATE INDEX IF NOT EXISTS spaces_by_parent ON spaces(parent)`],
  },
  {
    // What somebody is told (notifications.ts): a row per person told.
    // `space_id` and `file_id` are what it is about, as ids and nothing
    // else: a row names no document, and shows only while its reader can
    // open that section. `actor` is who did it: a person, or an agent.
    // The id is minted here, so no statement that writes a row carries one.
    // `read_at` is on the row: read is the person's, on every device.
    //
    // Two indexes, for the two reads there are. A person's list, newest
    // first, is the first. The second is the poll's: how many are unread is
    // asked every few seconds by every device, so it is answered from the
    // unread rows alone, and never by walking what somebody has read.
    to: 14,
    tables: ["notifications"],
    sql: [
      `CREATE TABLE IF NOT EXISTS notifications (
         id        TEXT PRIMARY KEY DEFAULT ('n-' || lower(hex(randomblob(8)))),
         member_id TEXT NOT NULL,               -- whose it is to read
         kind      TEXT NOT NULL,               -- 'shared' | 'mention' | 'unowned' | 'tagged' | 'integration'
         actor     TEXT NOT NULL,               -- m-xxxxxxxx, an agent's a-xxxxxxxx, or an integration's x-…
         space_id  TEXT NOT NULL,               -- 'shared': the share. 'mention': the document's section, '' the shared workspace
         file_id   TEXT NOT NULL DEFAULT '',    -- 'mention': the document's file. '' for a share itself
         at        INTEGER NOT NULL,
         read_at   INTEGER                      -- NULL while unread
       )`,
      `CREATE INDEX IF NOT EXISTS notifications_by_member ON notifications(member_id, at, id)`,
      `CREATE INDEX IF NOT EXISTS notifications_unread ON notifications(member_id, at, space_id) WHERE read_at IS NULL`,
    ],
  },
  {
    // The devices that are told when their app is closed (push.ts): a row
    // per sign-in whose device signed up, keyed by that sign-in's id, so a
    // device has one and a sign-in that ends takes it along. `address` is
    // where Apple reaches the app on that device. `key` is what a
    // notification for it is sealed with: the device made it for this
    // workspace alone, and it opens nothing but what this worker seals.
    //
    // `settings` gains a key and no column: `push` is `off` once the
    // superadmin says nothing is sent, and absent until then.
    to: 15,
    tables: ["push_devices"],
    sql: [
      `CREATE TABLE IF NOT EXISTS push_devices (
         token_id  TEXT PRIMARY KEY,            -- t-xxxxxxxx: the device's sign-in
         member_id TEXT NOT NULL,               -- whose device it is
         address   TEXT NOT NULL,               -- the token Apple gave the app there, hex
         env       TEXT NOT NULL,               -- 'production' | 'sandbox': which of Apple's services it is on
         key       TEXT NOT NULL,               -- 32 bytes, base64
         key_id    TEXT NOT NULL,               -- which of the device's keys that is: 16 hex digits
         at        INTEGER NOT NULL             -- when it last signed up
       )`,
      `CREATE INDEX IF NOT EXISTS push_devices_by_member ON push_devices(member_id)`,
    ],
  },
  {
    // What each row of the search mirror was read from (search.ts,
    // `Searchable.signature`) is on the row itself, no longer in one map of
    // every row in `search_state.held`: a change the worker makes compares
    // and rewrites the rows of the documents it touched, and nothing reads,
    // copies or writes a record of every document in the section — which was
    // a row of D1's two megabytes at most besides. The signatures move onto
    // the rows, so no mirror is read again; a row left without one is read
    // again by the next catch-up.
    to: 16,
    tables: [],
    columns: [{ table: "search_text", name: "signature", type: "TEXT" }],
    sql: [
      `WITH held AS MATERIALIZED (
         SELECT s.space_id, j.key AS fid, j.value
           FROM search_state s, json_each(CASE WHEN json_valid(s.held) THEN s.held ELSE '{}' END) j
       )
       UPDATE search_text SET signature = held.value FROM held
        WHERE held.space_id = search_text.space_id AND held.fid = search_text.fid AND search_text.signature IS NULL
          AND (SELECT schema_version FROM meta WHERE key = 'schema') = 15`,
    ],
    drops: [{ table: "search_state", name: "held" }],
  },
  {
    // The moves a browser or an agent asked for, each noted before it is
    // stored (moves.ts): what the same move sent again is answered by —
    // its asker cut off before the answer — and where the links around it
    // are, written after it in rounds. A row per place a move went to, the
    // latest move there, kept a day. A wipe empties it: a move of a
    // workspace gone is nobody's.
    //
    // `cut_offs` held each credential's own report of its requests
    // Cloudflare cut off: a row per token and UTC day. Step 24 drops it.
    to: 17,
    tables: ["moves"],
    sql: [
      `CREATE TABLE IF NOT EXISTS moves (
         to_space   TEXT NOT NULL,              -- the section it went to: '' the shared workspace
         to_key     TEXT NOT NULL,              -- its path there, lowercased: what a name is the same by
         to_path    TEXT NOT NULL,              -- its path there, as stored: a document's without its extension
         from_space TEXT NOT NULL,
         from_key   TEXT NOT NULL,
         from_path  TEXT NOT NULL,
         kind       TEXT NOT NULL,              -- 'document' | 'folder'
         by         TEXT NOT NULL,              -- who moved it: a member id, an agent's
         answer     TEXT NOT NULL,              -- JSON: what the move answered, links aside
         pages      TEXT,                       -- JSON: pages taken out of where it was, not yet where it is
         at         INTEGER NOT NULL,           -- when it was noted
         after      TEXT,                       -- where the next round of its links starts
         done       INTEGER NOT NULL,           -- 1 once no link is left to write
         PRIMARY KEY (to_space, to_key)
       )`,
      `CREATE INDEX IF NOT EXISTS moves_by_from ON moves(from_space, from_key, at)`,
      `CREATE TABLE IF NOT EXISTS cut_offs (
         who   TEXT NOT NULL,                   -- the token id, as in usage
         day   INTEGER NOT NULL,                -- the UTC day, floor(ms / 86400000)
         count INTEGER NOT NULL,                -- its requests cut off that day, as it reported them
         PRIMARY KEY (who, day)
       )`,
    ],
  },
  {
    // The worker updating itself (update.ts): the one update under way, or
    // the last, and the release's files Cloudflare did not hold yet, each
    // marked once sent. A wipe empties both: `by` is a person of the
    // workspace gone, and an update under way starts over.
    to: 18,
    tables: ["worker_update", "worker_update_files"],
    sql: [
      `CREATE TABLE IF NOT EXISTS worker_update (
         id       INTEGER PRIMARY KEY CHECK (id = 1),
         tag      TEXT NOT NULL,                -- the release: v0.1.208
         worker   INTEGER NOT NULL,             -- its WORKER_VERSION
         phase    TEXT NOT NULL,                -- 'files' | 'staged' | 'switched' | 'failed'
         upload   TEXT NOT NULL,                -- Cloudflare's token for sending the files
         done     TEXT,                         -- Cloudflare's token saying they are all there
         release  TEXT NOT NULL,                -- JSON: the release, its file list aside
         staged   TEXT,                         -- the new version's id, beside the running one
         previous TEXT,                         -- the version that was running
         by       TEXT NOT NULL,                -- who started it: a member id
         at       INTEGER NOT NULL,             -- when it started, or switched
         error    TEXT                          -- why it failed, a sentence
       )`,
      `CREATE TABLE IF NOT EXISTS worker_update_files (
         hash   TEXT PRIMARY KEY,               -- Cloudflare's name for the file's bytes
         type   TEXT NOT NULL,                  -- the Content-Type it is served with
         at     INTEGER NOT NULL,               -- where its base64 starts in the release's web file
         length INTEGER NOT NULL,               -- and how long it is
         sent   INTEGER NOT NULL                -- 1 once Cloudflare holds it
       )`,
    ],
  },
  {
    // Each section's file list, a row per file (files.ts), where it was one
    // JSON object in the bucket: a request reads and writes the rows it
    // touches, and a device asks for the rows changed since the number it
    // last saw. Every table is new, so the worker this one replaces, which
    // still serves while this step runs (the one-click update's check calls
    // /api/meta), reads nothing different. The section's lists moved in once
    // the new worker served alone, by worker 63's last update step.
    //
    // `sections` is a row per section: the number its last change was
    // stamped with, how far deleted rows have been aged out (`horizon`), how
    // many rows of each kind it holds (the caps), and what is the section's
    // whole rather than any file's: its name, Library's tags, and the
    // numbers its pages, mounts and tags last changed at.
    //
    // `files` keeps a deleted file a while as a row that is `gone`, with
    // where it went (`to_space`): every device sees the delete. Only rows
    // not gone are unique by path, whatever its case (`path_key`, the path
    // lower-cased as JavaScript does it, never SQLite's `lower`).
    //
    // `pages` is every public address on the domain, a row each, so one slug
    // is one section's by its key: it takes over from `addresses`.
    //
    // A batch that finds the rows it read changed, or a path taken, or a cap
    // passed, inserts a 1 into the column of `guard_fail` that says which,
    // and its CHECK fails the batch, which D1 rolls back whole. The table
    // never holds a row.
    to: 19,
    tables: ["sections", "files", "pages", "mounts", "search_at"],
    sql: [
      `CREATE TABLE IF NOT EXISTS sections (
         space_id   TEXT PRIMARY KEY,           -- '' Library, the shared workspace
         seq        INTEGER NOT NULL,           -- the number of its last change
         horizon    INTEGER NOT NULL DEFAULT 0, -- the highest number a gone row aged out with
         files      INTEGER NOT NULL DEFAULT 0, -- rows not gone
         gone       INTEGER NOT NULL DEFAULT 0, -- rows gone
         name       TEXT,                       -- what the list was made with: Library's is the workspace's
         tags       TEXT,                       -- JSON: the workspace's tags, Library's alone
         pages_seq  INTEGER NOT NULL DEFAULT 0, -- the number its pages last changed at
         mounts_seq INTEGER NOT NULL DEFAULT 0,
         tags_seq   INTEGER NOT NULL DEFAULT 0
       ) WITHOUT ROWID`,
      `CREATE TABLE IF NOT EXISTS files (
         space_id TEXT NOT NULL,
         fid      TEXT NOT NULL,
         path     TEXT NOT NULL,
         path_key TEXT NOT NULL,                -- the path lower-cased: what a path is the same by
         rev      INTEGER NOT NULL,
         hash     TEXT NOT NULL,                -- its content's address, '' for a gone row never seen live
         size     INTEGER NOT NULL,
         mtime    INTEGER,                      -- when its content last changed, epoch ms
         by_id    TEXT NOT NULL,                -- who last changed it: a member id, an agent's
         seq      INTEGER NOT NULL,             -- the number of the change that last wrote it
         gone     INTEGER NOT NULL DEFAULT 0,   -- 1 once removed
         gone_at  INTEGER,                      -- when
         to_space TEXT,                         -- where it went, when it moved to another section ('' Library)
         PRIMARY KEY (space_id, fid)
       ) WITHOUT ROWID`,
      `CREATE UNIQUE INDEX IF NOT EXISTS files_path ON files(space_id, path_key) WHERE gone = 0`,
      `CREATE INDEX IF NOT EXISTS files_seq ON files(space_id, seq)`,
      `CREATE INDEX IF NOT EXISTS files_gone ON files(space_id, gone_at) WHERE gone = 1`,
      `CREATE TABLE IF NOT EXISTS pages (
         slug     TEXT PRIMARY KEY,
         space_id TEXT NOT NULL,
         fid      TEXT NOT NULL,                -- the file it shows: its document's markdown, else its html
         title    TEXT,
         desc     TEXT,
         root     INTEGER NOT NULL DEFAULT 0,   -- 1 for the page at / (Library's, one at most)
         by_id    TEXT NOT NULL,
         at       INTEGER NOT NULL
       ) WITHOUT ROWID`,
      `CREATE INDEX IF NOT EXISTS pages_by_space ON pages(space_id, fid)`,
      `CREATE TABLE IF NOT EXISTS mounts (
         space_id TEXT NOT NULL,                -- the section the share sits in
         id       TEXT NOT NULL,                -- the share
         dir      TEXT NOT NULL,                -- the folder of that section it is in; '' its top
         rev      INTEGER NOT NULL,
         by_id    TEXT NOT NULL,
         was      TEXT,                         -- where its item was in that section before it was shared
         PRIMARY KEY (space_id, id)
       ) WITHOUT ROWID`,
      `CREATE TABLE IF NOT EXISTS guard_fail (
         stale INTEGER CHECK (stale = 0),       -- a row changed since it was read
         clash INTEGER CHECK (clash = 0),       -- a file where a folder is, or one inside a file
         full  INTEGER CHECK (full = 0)         -- past a cap
       )`,
      // Where a section's search mirror is (search.ts): every row current at
      // the section's number `seq` — or, while a walk over every file goes
      // on, once it ends: `walk` the path key it has reached, `walked` the
      // files it has passed.
      `CREATE TABLE IF NOT EXISTS search_at (
         space_id TEXT PRIMARY KEY,
         seq      INTEGER NOT NULL,
         walk     TEXT,
         walked   INTEGER NOT NULL DEFAULT 0
       ) WITHOUT ROWID`,
    ],
  },
  {
    // What the file lists were kept by before they moved into D1 (step 19):
    // `addresses` (now `pages`), `search_state` (now `search_at`) and each
    // space's manifest etag. Worker 63 moved every list in as its update's
    // last step and read none of them since.
    to: 20,
    tables: [],
    sql: ["DROP TABLE IF EXISTS addresses", "DROP TABLE IF EXISTS search_state"],
    drops: [{ table: "spaces", name: "etag" }],
  },
  {
    // People in tags. A pair's `member`: whom its value names, by the
    // person record the note's sidecar files that name under (search.ts,
    // `pairsOf`), so a filter of a person tag finds a person's notes by who
    // they are, a line still saying a renamed person's old name too. NULL
    // where no record holds the name. And a `tagged` notification's `tag`:
    // the person tag they were put in, by the name it had then
    // (notifications.ts).
    to: 21,
    tables: [],
    sql: [],
    columns: [
      { table: "tags", name: "member", type: "TEXT" },
      { table: "notifications", name: "tag", type: "TEXT" },
    ],
  },
  {
    // Who made each file and when: a row's first write sets `made_at` and
    // `made_by`, and no later write changes them (files.ts,
    // `changeStatements`). A file a move between sections takes along keeps
    // its id, and the making its row has where it was (`files_fid`); one put
    // back where it was deleted from, with the bytes it had, the making its
    // gone row kept (`files_gone_path`). A row written before this step has
    // none: nothing guesses it.
    to: 22,
    tables: [],
    columns: [
      { table: "files", name: "made_at", type: "INTEGER" },
      { table: "files", name: "made_by", type: "TEXT" },
    ],
    sql: [
      `CREATE INDEX IF NOT EXISTS files_fid ON files(fid)`,
      `CREATE INDEX IF NOT EXISTS files_gone_path ON files(space_id, path_key) WHERE gone = 1`,
    ],
  },
  {
    // The Drive: the store for files that are not documents, beside the file
    // lists and never in them. Every table is new and nothing else reads
    // one, so the worker this one replaces is not disturbed.
    //
    // `drive_sections` is a row per section with a Drive (`space_id` '' is
    // Library's), made by the first upload or folder there: the bytes its
    // versions hold, each stored object once, and its files, live and
    // deleted. The cap is checked against the sum of `bytes`.
    //
    // A folder or a file is a row, and a name in one folder is one of
    // them, whatever its case (`name_key`, lower-cased as JavaScript does
    // it): each table's live rows are unique by it, and a change that would
    // take a name the other table holds fails `guard_fail`'s `clash`.
    // A deleted row holds no name. A file's id is the workspace's,
    // whichever section holds it. `placed_*` is who last named or moved it.
    // `deleted_with` says how a row was deleted: '' itself, a folder's id
    // when that folder's delete took it, NULL while it is live. Recently
    // deleted is the rows deleted themselves, newest first; everything else
    // that is deleted is found under what took it, by its folder and name.
    //
    // A file's row carries its current version's number, id, size, hash,
    // maker and time; `drive_versions` every version, each saying which
    // object holds it (`stored`, '<file id>/<version id>') and, in `bytes`,
    // its size when it is the first row to name that object, else 0.
    //
    // `drive_seen` is the newest version of a file a person opened or
    // uploaded, on any device. `drive_uploads` is an upload under way, by
    // the id of the version it becomes, with its parts' etags in
    // `drive_parts` (the binding cannot list them): `open`, then `stored`
    // once the bucket holds it whole, then `done` with the commit's answer.
    //
    // `drive_thumbs`, `drive_links`, `drive_comments`, `drive_mounts` and
    // `drive_leftovers` are thumbnails by version, links for other tools by
    // the hash of their secret, comment threads, where a Drive share sits,
    // and bucket keys nothing names any more that could not be removed yet.
    // A share's name is held in the folder it sits in, as a file's is:
    // `drive_mounts.name_key`, read beside the two tables' names.
    to: 23,
    tables: [
      "drive_sections",
      "drive_folders",
      "drive_files",
      "drive_versions",
      "drive_seen",
      "drive_uploads",
      "drive_parts",
      "drive_thumbs",
      "drive_links",
      "drive_comments",
      "drive_mounts",
      "drive_leftovers",
    ],
    sql: [
      `CREATE TABLE IF NOT EXISTS drive_sections (
         space_id TEXT PRIMARY KEY,             -- '' Library
         bytes    INTEGER NOT NULL DEFAULT 0,   -- what its versions hold, each stored object once
         files    INTEGER NOT NULL DEFAULT 0    -- its files, live and deleted
       ) WITHOUT ROWID`,
      `CREATE TABLE IF NOT EXISTS drive_folders (
         space_id     TEXT NOT NULL,
         id           TEXT NOT NULL,            -- g-xxxxxxxxxxxx
         parent       TEXT NOT NULL,            -- '' the section's top
         name         TEXT NOT NULL,
         name_key     TEXT NOT NULL,            -- the name lower-cased: what a name is the same by
         by_id        TEXT NOT NULL,            -- who made it: a member's id, or an agent's
         at           INTEGER NOT NULL,
         placed_by    TEXT NOT NULL,            -- who last named or moved it
         placed_at    INTEGER NOT NULL,
         deleted_at   INTEGER,
         deleted_by   TEXT,
         deleted_with TEXT,                     -- '' deleted itself; else the folder whose delete took it; NULL while live
         PRIMARY KEY (space_id, id)
       ) WITHOUT ROWID`,
      `CREATE UNIQUE INDEX IF NOT EXISTS drive_folders_name ON drive_folders(space_id, parent, name_key) WHERE deleted_at IS NULL`,
      `CREATE INDEX IF NOT EXISTS drive_folders_deleted ON drive_folders(space_id, deleted_at) WHERE deleted_with = ''`,
      `CREATE INDEX IF NOT EXISTS drive_folders_gone ON drive_folders(space_id, deleted_with, parent, name_key) WHERE deleted_with IS NOT NULL`,
      `CREATE TABLE IF NOT EXISTS drive_files (
         space_id     TEXT NOT NULL,
         id           TEXT NOT NULL,            -- d-xxxxxxxxxxxx
         folder       TEXT NOT NULL,            -- '' the section's top
         name         TEXT NOT NULL,
         name_key     TEXT NOT NULL,
         ext          TEXT NOT NULL,            -- its type: what follows the name's last dot, lower-cased
         n            INTEGER NOT NULL,         -- the current version's number
         version_id   TEXT NOT NULL,            -- and its id, size, hash, maker and time
         size         INTEGER NOT NULL,
         sha256       TEXT NOT NULL,
         by_id        TEXT NOT NULL,
         at           INTEGER NOT NULL,
         created_by   TEXT NOT NULL,            -- version 1's
         created_at   INTEGER NOT NULL,
         description  TEXT NOT NULL DEFAULT '',
         placed_by    TEXT NOT NULL,
         placed_at    INTEGER NOT NULL,
         deleted_at   INTEGER,
         deleted_by   TEXT,
         deleted_with TEXT,                     -- as a folder's
         PRIMARY KEY (space_id, id)
       ) WITHOUT ROWID`,
      `CREATE UNIQUE INDEX IF NOT EXISTS drive_files_name ON drive_files(space_id, folder, name_key) WHERE deleted_at IS NULL`,
      `CREATE UNIQUE INDEX IF NOT EXISTS drive_files_id ON drive_files(id)`,
      `CREATE INDEX IF NOT EXISTS drive_files_deleted ON drive_files(space_id, deleted_at) WHERE deleted_with = ''`,
      `CREATE INDEX IF NOT EXISTS drive_files_gone ON drive_files(space_id, deleted_with, folder, name_key) WHERE deleted_with IS NOT NULL`,
      `CREATE TABLE IF NOT EXISTS drive_versions (
         space_id  TEXT NOT NULL,
         file      TEXT NOT NULL,
         n         INTEGER NOT NULL,            -- 1, 2, 3… per file, never reused
         id        TEXT NOT NULL UNIQUE,        -- v-xxxxxxxxxxxxxxxx
         size      INTEGER NOT NULL,
         sha256    TEXT NOT NULL,
         stored    TEXT NOT NULL,               -- '<file id>/<version id>' of the object that holds it
         bytes     INTEGER NOT NULL,            -- size when this row is the first to name that object, else 0
         by_id     TEXT NOT NULL,
         at        INTEGER NOT NULL,
         made_from INTEGER,                     -- the number Make current took it from
         PRIMARY KEY (space_id, file, n)
       ) WITHOUT ROWID`,
      `CREATE INDEX IF NOT EXISTS drive_versions_stored ON drive_versions(stored)`,
      `CREATE TABLE IF NOT EXISTS drive_seen (
         member_id TEXT NOT NULL,
         space_id  TEXT NOT NULL,
         file      TEXT NOT NULL,
         n         INTEGER NOT NULL,            -- the newest version this person opened or uploaded
         PRIMARY KEY (member_id, space_id, file)
       ) WITHOUT ROWID`,
      // A file's rows, for when it moves to another section or is purged.
      `CREATE INDEX IF NOT EXISTS drive_seen_file ON drive_seen(space_id, file)`,
      `CREATE TABLE IF NOT EXISTS drive_uploads (
         id         TEXT PRIMARY KEY,           -- the version it becomes
         space_id   TEXT NOT NULL,
         file       TEXT NOT NULL,              -- the file its key is under
         folder     TEXT NOT NULL,              -- where it was aimed by name; '' and no name when aimed at a file
         name       TEXT NOT NULL,
         size       INTEGER NOT NULL,
         sha256     TEXT,                       -- what the uploader said at the start, if it did
         r2_upload  TEXT NOT NULL,              -- R2's id of the multipart upload
         by_id      TEXT NOT NULL,
         started_at INTEGER NOT NULL,
         touched_at INTEGER NOT NULL,
         state      TEXT NOT NULL,              -- 'open' | 'stored' | 'done'
         answer     TEXT                        -- the commit's, JSON
       ) WITHOUT ROWID`,
      `CREATE INDEX IF NOT EXISTS drive_uploads_touched ON drive_uploads(touched_at)`,
      // A section's uploads, for when it is erased.
      `CREATE INDEX IF NOT EXISTS drive_uploads_space ON drive_uploads(space_id)`,
      // The file id a new file's upload reserved, asked again by a start over.
      `CREATE INDEX IF NOT EXISTS drive_uploads_file ON drive_uploads(file)`,
      `CREATE TABLE IF NOT EXISTS drive_parts (
         upload TEXT NOT NULL,
         n      INTEGER NOT NULL,
         etag   TEXT NOT NULL,
         size   INTEGER NOT NULL,
         PRIMARY KEY (upload, n)
       ) WITHOUT ROWID`,
      `CREATE TABLE IF NOT EXISTS drive_thumbs (
         space_id TEXT NOT NULL,
         version  TEXT NOT NULL,
         file     TEXT NOT NULL,
         state    TEXT NOT NULL,                -- 'pending' | 'made' | 'failed' | 'later'
         small    TEXT,                         -- the small thumbnail, base64 WebP
         w        INTEGER,
         h        INTEGER,
         tried_at INTEGER,
         PRIMARY KEY (space_id, version)
       ) WITHOUT ROWID`,
      `CREATE INDEX IF NOT EXISTS drive_thumbs_state ON drive_thumbs(state, tried_at)`,
      `CREATE TABLE IF NOT EXISTS drive_links (
         hash       TEXT PRIMARY KEY,           -- sha256 of the link's secret
         id         TEXT NOT NULL UNIQUE,       -- k-xxxxxxxx
         space_id   TEXT NOT NULL,
         file       TEXT NOT NULL,
         n          INTEGER NOT NULL,
         kind       TEXT NOT NULL,              -- 'download' | 'view'
         by_id      TEXT NOT NULL,
         at         INTEGER NOT NULL,
         until      INTEGER NOT NULL,
         revoked_at INTEGER
       ) WITHOUT ROWID`,
      `CREATE INDEX IF NOT EXISTS drive_links_file ON drive_links(space_id, file)`,
      `CREATE INDEX IF NOT EXISTS drive_links_until ON drive_links(until)`,
      // The links one person or agent made, for when they are removed.
      `CREATE INDEX IF NOT EXISTS drive_links_by ON drive_links(by_id)`,
      `CREATE TABLE IF NOT EXISTS drive_comments (
         space_id    TEXT NOT NULL,
         id          TEXT NOT NULL,             -- c-xxxxxxxxxxxx
         file        TEXT NOT NULL,
         thread      TEXT NOT NULL,             -- the id of the comment that began it
         n           INTEGER NOT NULL,          -- the file's current version when it was written
         by_id       TEXT NOT NULL,
         at          INTEGER NOT NULL,
         body        TEXT NOT NULL,
         people      TEXT NOT NULL,             -- JSON [{name, id}]: whom its @names mean
         resolved_at INTEGER,
         resolved_by TEXT,
         PRIMARY KEY (space_id, id)
       ) WITHOUT ROWID`,
      `CREATE INDEX IF NOT EXISTS drive_comments_thread ON drive_comments(space_id, file, thread, at)`,
      // The mentions on a Drive file (notifications.ts), by its id: what its purge removes.
      `CREATE INDEX IF NOT EXISTS notifications_file ON notifications(file_id)`,
      `CREATE TABLE IF NOT EXISTS drive_mounts (
         space_id TEXT PRIMARY KEY,             -- a Drive share
         parent   TEXT NOT NULL,                -- the space it sits in
         folder   TEXT NOT NULL,                -- that Drive's folder it shows in; '' the top
         item     TEXT NOT NULL,                -- the folder (g-) or the file (d-) that was shared
         name_key TEXT NOT NULL                 -- its name, lower-cased: held in that folder
       ) WITHOUT ROWID`,
      `CREATE INDEX IF NOT EXISTS drive_mounts_place ON drive_mounts(parent, folder, name_key)`,
      `CREATE INDEX IF NOT EXISTS drive_mounts_item ON drive_mounts(item)`,
      // What fails a batch whose folder holds a Drive share (`shared`), as
      // `guard_fail` fails others.
      `CREATE TABLE IF NOT EXISTS drive_guard (
         shared INTEGER CHECK (shared = 0)
       )`,
      `CREATE TABLE IF NOT EXISTS drive_leftovers (
         key  TEXT PRIMARY KEY,
         made INTEGER NOT NULL                  -- when it was stored, as near as the rows said
       ) WITHOUT ROWID`,
      `CREATE INDEX IF NOT EXISTS drive_leftovers_made ON drive_leftovers(made)`,
    ],
  },
  {
    // `cut_offs` (step 17): each client's own count of its requests
    // Cloudflare cut off. Cloudflare usage reads Cloudflare's count instead
    // (usage.ts), and no client reports one any more.
    to: 24,
    tables: [],
    sql: ["DROP TABLE IF EXISTS cut_offs"],
  },
  {
    // Whether a note's custom view still fits it (docs/views.md), as the
    // search mirror last read the two (search.ts, `misfitsIn`): 1 when it
    // no longer does, 0 when it does, NULL for a note with no view or one
    // too large to read. A listing says it without reading a note. No row
    // is read again for it: a note with a view has its view's hash in its
    // signature, which no row read before has.
    to: 25,
    tables: [],
    columns: [{ table: "search_text", name: "misfit", type: "INTEGER" }],
    sql: [],
  },
  {
    // The accounts people connected with other services (integrations.ts):
    // a row per person and service. `hook` is the last part of the address
    // the service calls when something is ready, and is how a call finds its
    // row. `secret`, what the service signs its calls with, and `key`, what
    // the worker reads the account with, are sealed (seal.ts). `space_id`
    // and `dir` are the folder its notes go in: NULL until somebody chose
    // one. `trouble` is why notes stopped arriving, while they do.
    //
    // `connection_items` is a row per thing a service said is ready: on its
    // way (`waiting`), brought in as a note (`in`), or left out (`left`),
    // with why. `claimed_until` is one request's hold on a waiting one, so
    // two calls about one meeting never both bring it in. A title is kept
    // for the person's list of what arrived, and never for one left out as
    // private.
    to: 26,
    tables: ["connection_items", "connections"],
    sql: [
      `CREATE TABLE IF NOT EXISTS connections (
         member_id     TEXT NOT NULL,           -- m-xxxxxxxx: whose account it is
         service       TEXT NOT NULL,           -- 'fireflies' | 'granola' (src/integrations.ts)
         hook          TEXT NOT NULL UNIQUE,    -- 32 hex digits
         secret        TEXT NOT NULL,           -- sealed
         key           TEXT NOT NULL,           -- sealed
         account_name  TEXT NOT NULL,           -- the account, as the service names it; '' when it does not
         account_email TEXT NOT NULL,
         space_id      TEXT,                    -- '' Library; NULL until a folder is chosen
         dir           TEXT NOT NULL DEFAULT '', -- the folder of that section; '' its top
         chosen_at     INTEGER,                 -- when its person chose that folder
         private       INTEGER NOT NULL DEFAULT 0, -- 1: private things are brought in too
         zone          TEXT NOT NULL DEFAULT '', -- where its person is (Asia/Kolkata): the day a title says
         made_at       INTEGER NOT NULL,
         heard_at      INTEGER,                 -- the last call signed with the secret
         unsigned_at   INTEGER,                 -- the last call that was not
         trouble       TEXT,                    -- 'key' | 'signin' | 'folder' | 'full' | 'down'
         trouble_at    INTEGER,
         PRIMARY KEY (member_id, service)
       ) WITHOUT ROWID`,
      `CREATE TABLE IF NOT EXISTS connection_items (
         member_id     TEXT NOT NULL,
         service       TEXT NOT NULL,
         item          TEXT NOT NULL,           -- the service's own id for it
         state         TEXT NOT NULL,           -- 'waiting' | 'in' | 'left'
         why           TEXT,                    -- 'summary' | 'private' | what trouble says
         title         TEXT,
         at            INTEGER,                 -- when it took place, once known
         told_at       INTEGER NOT NULL,        -- when the service first said it is ready
         space_id      TEXT,                    -- the note it became: its section
         file_id       TEXT,                    -- and its file there
         claimed_until INTEGER NOT NULL DEFAULT 0,
         PRIMARY KEY (member_id, service, item)
       ) WITHOUT ROWID`,
      `CREATE INDEX IF NOT EXISTS connection_items_told ON connection_items(member_id, service, told_at)`,
      // The ones on their way, whosever: what the daily run looks for.
      `CREATE INDEX IF NOT EXISTS connection_items_waiting ON connection_items(told_at) WHERE state = 'waiting'`,
    ],
  },
  {
    // Calling a person's own agent (webhooks.ts). `webhooks` is a row per
    // agent that has one: where it is called and with what, both sealed
    // (seal.ts), and how its calls are going. One is there only once a test
    // call was answered. `domain` is the address its person's app reaches
    // this workspace at, which the links a call carries name: the run that
    // makes the calls is asked by nobody and knows of no address.
    //
    // `webhook_folders` is the folders it is called about, each by its
    // section and its path there, with what of three it is called for.
    //
    // `webhook_files` is a row per note something happened to in a section
    // with such a folder, or beneath one, that the agent has yet to be told
    // of (`due`), or was told of within the hour (`called_at`). `was` is
    // where it was before the first of what happened, NULL for nowhere here,
    // and `now` where the last left it: a call says the difference, never
    // each step. `rev` counts what happened, so one that happens during a
    // call is not taken for told.
    //
    // `webhook_calls` is what was called and how it went: a tag by its
    // comment, and the calls about files its person's list shows.
    to: 27,
    tables: ["webhook_calls", "webhook_files", "webhook_folders", "webhooks"],
    sql: [
      `CREATE TABLE IF NOT EXISTS webhooks (
         agent_id      TEXT PRIMARY KEY,        -- a-xxxxxxxx, a personal agent's
         service       TEXT NOT NULL,           -- 'grok' | 'claude' | 'other' (webhookSend.ts)
         url           TEXT NOT NULL,           -- sealed
         key           TEXT NOT NULL,           -- sealed
         host          TEXT NOT NULL,           -- the address's host, for its person to know it by
         domain        TEXT NOT NULL,           -- this workspace's own address
         made_at       INTEGER NOT NULL,
         most          INTEGER NOT NULL,        -- calls about files a day, at which they pause
         day           INTEGER NOT NULL DEFAULT 0, -- the UTC day calls are counted for, floor(ms / 86400000)
         calls         INTEGER NOT NULL DEFAULT 0, -- about files, that day
         files_at      INTEGER NOT NULL DEFAULT 0, -- the last call about files, answered or not
         failing_at    INTEGER,                 -- since when no call was answered; NULL while they are
         paused        TEXT,                    -- 'limit' | 'unreachable' | 'key': calls about files wait
         paused_at     INTEGER,
         claimed_until INTEGER NOT NULL DEFAULT 0  -- one run's hold on its calls about files
       ) WITHOUT ROWID`,
      `CREATE TABLE IF NOT EXISTS webhook_folders (
         agent_id TEXT NOT NULL,
         space_id TEXT NOT NULL,                -- '' Library
         dir_key  TEXT NOT NULL,                -- dir lower-cased, as a path's key is
         dir      TEXT NOT NULL,                -- '' the whole section
         added    INTEGER NOT NULL,
         changed  INTEGER NOT NULL,
         removed  INTEGER NOT NULL,
         at       INTEGER NOT NULL,
         lost_at  INTEGER,                      -- since when its person can't open it
         PRIMARY KEY (agent_id, space_id, dir_key)
       ) WITHOUT ROWID`,
      // Whom a change in a section is for: asked in every change's batch.
      `CREATE INDEX IF NOT EXISTS webhook_folders_space ON webhook_folders(space_id)`,
      `CREATE TABLE IF NOT EXISTS webhook_files (
         agent_id  TEXT NOT NULL,
         space_id  TEXT NOT NULL,
         fid       TEXT NOT NULL,
         was       TEXT,
         was_hash  TEXT,
         now       TEXT,
         now_hash  TEXT,
         due       INTEGER,                     -- when it can be told; NULL with nothing to tell
         rev       INTEGER NOT NULL DEFAULT 1,
         called_at INTEGER,                     -- when it was last told of
         at        INTEGER NOT NULL,            -- when the last of it happened
         PRIMARY KEY (agent_id, space_id, fid)
       ) WITHOUT ROWID`,
      `CREATE INDEX IF NOT EXISTS webhook_files_due ON webhook_files(agent_id, due) WHERE due IS NOT NULL`,
      `CREATE TABLE IF NOT EXISTS webhook_calls (
         agent_id TEXT NOT NULL,
         id       TEXT NOT NULL,                -- call-xxxxxxxxxxxx, what the call itself says
         kind     TEXT NOT NULL,                -- 'tag' | 'files'
         state    TEXT NOT NULL,                -- 'sent' | 'trying' | 'failed'
         why      TEXT,                         -- 'down' | 'key'
         at       INTEGER NOT NULL,             -- when it was asked for
         next_at  INTEGER,                      -- when a 'trying' tag is tried again
         space_id TEXT,                         -- a tag's note; the folder calls about files were all in, when one
         file_id  TEXT,
         dir      TEXT,
         thread   TEXT,                         -- a tag's thread, and its comment by when it was written
         comment  INTEGER,
         said     TEXT,                         -- a tag's comment, until it is sent
         added    INTEGER,
         changed  INTEGER,
         removed  INTEGER,
         PRIMARY KEY (agent_id, id)
       ) WITHOUT ROWID`,
      `CREATE INDEX IF NOT EXISTS webhook_calls_at ON webhook_calls(agent_id, at)`,
      `CREATE INDEX IF NOT EXISTS webhook_calls_trying ON webhook_calls(next_at) WHERE state = 'trying'`,
      // A thread's: whether an answer in it is one somebody waits for.
      `CREATE INDEX IF NOT EXISTS webhook_calls_file ON webhook_calls(space_id, file_id, thread) WHERE kind = 'tag'`,
    ],
  },
  {
    // A connection by signing in (`how`; integrations.ts), beside one by an
    // API key: its `key` is then a pair of tokens, sealed as a key is, and
    // its `secret` nothing. The service does not call, so it is asked
    // (checks.ts): every `every` minutes, next at `check_at`, which is NULL
    // while there is nothing to ask for; `checked_at` is the last time it
    // answered, and `checking_until` one request's hold on the account.
    // `folders` are the ones there it is limited to, [{id, name}], [] for
    // none; `typed`, whether what its person typed is in the note too.
    //
    // An item's `changed_at` is when the service said it last changed: one
    // that waits for its summary is read again once that moves on.
    //
    // `connection_sign_ins` is a row per sign-in on its way, for a quarter
    // of an hour: what the browser comes back with, by its hash, whose it
    // is, and what the worker keeps to itself of it (`begun`), sealed.
    to: 28,
    tables: ["connection_sign_ins"],
    columns: [
      { table: "connections", name: "how", type: "TEXT NOT NULL DEFAULT 'key'" },
      { table: "connections", name: "every", type: "INTEGER NOT NULL DEFAULT 180" },
      { table: "connections", name: "check_at", type: "INTEGER" },
      { table: "connections", name: "checked_at", type: "INTEGER" },
      { table: "connections", name: "checking_until", type: "INTEGER NOT NULL DEFAULT 0" },
      { table: "connections", name: "folders", type: "TEXT NOT NULL DEFAULT '[]'" },
      { table: "connections", name: "typed", type: "INTEGER NOT NULL DEFAULT 0" },
      { table: "connection_items", name: "changed_at", type: "INTEGER" },
    ],
    sql: [
      `CREATE TABLE IF NOT EXISTS connection_sign_ins (
         state     TEXT PRIMARY KEY,
         member_id TEXT NOT NULL,
         service   TEXT NOT NULL,
         begun     TEXT NOT NULL,           -- sealed
         made_at   INTEGER NOT NULL
       ) WITHOUT ROWID`,
    ],
  },
  {
    // The webhook the worker made at a service with its person's key, by its
    // id there, to delete it by; '' for one its person made, and for none.
    to: 29,
    tables: [],
    columns: [{ table: "connections", name: "hook_id", type: "TEXT NOT NULL DEFAULT ''" }],
    sql: [],
  },
  {
    // What a note said before, and who wrote it (noteVersions.ts): a row per
    // version kept, by the revision its file had then. Its bytes, its
    // sidecar's and its view's are the copies the bucket had of them, which
    // the sweep leaves while a row names them. A section also says how long
    // its people chose to keep versions, and how far round its copies the
    // last sweep got, when it was cut short.
    to: 30,
    tables: ["note_versions"],
    columns: [
      { table: "sections", name: "versions_days", type: "INTEGER" },
      { table: "sections", name: "swept_to", type: "TEXT" },
    ],
    sql: [
      `CREATE TABLE IF NOT EXISTS note_versions (
         space_id TEXT NOT NULL,           -- '' Library
         fid      TEXT NOT NULL,
         rev      INTEGER NOT NULL,        -- the file's revision while it said this
         hash     TEXT NOT NULL,
         size     INTEGER NOT NULL,
         at       INTEGER NOT NULL,        -- when it was written
         by_id    TEXT NOT NULL,           -- and by whom
         meta     TEXT,                    -- its sidecar then, <fid>/<hash>; NULL when it had none
         view     TEXT,                    -- and its custom view
         name     TEXT,                    -- what somebody called this version
         kept_at  INTEGER NOT NULL,        -- when something else was written over it
         PRIMARY KEY (space_id, fid, rev)
       ) WITHOUT ROWID`,
      // Whether a note said this before, and whether a copy in the bucket is a version's.
      `CREATE INDEX IF NOT EXISTS note_versions_hash ON note_versions(space_id, fid, hash)`,
    ],
  },
];

/** What a fully migrated database reports. */
export const SCHEMA_VERSION = STEPS.at(-1)?.to ?? BASE_VERSION;

/** Every table the steps list. The wipe empties these and leaves `meta`,
 *  which is the runner's own bookkeeping, and `spent_keys`, `settings`,
 *  `usage`, which are the domain's and its account's rather
 *  than anyone's. */
export const DATA_TABLES: readonly string[] = STEPS.flatMap((s) => s.tables);

// Per isolate, not per request: the check costs one round trip the first time
// an isolate needs the database and nothing after that.
let migrated = false;

/**
 * Bring the database up to `SCHEMA_VERSION` and answer the version it is at —
 * or null when this deployment has no `DB` binding, or D1 could not be
 * reached. Every route but the `/api/meta` probe reads null as "no
 * database"; the probe reports it.
 */
export async function ensureSchema(env: Env): Promise<number | null> {
  const db = env.DB;
  if (!db) return null;
  if (migrated) return SCHEMA_VERSION;
  try {
    let version = await bootstrap(db);
    for (const step of STEPS) {
      if (version >= step.to) continue;
      try {
        version = (await takeStep(db, step, version)) ? step.to : await readVersion(db);
      } catch (e) {
        // A step another isolate has taken can fail here — a statement that
        // names a column it has dropped. Where it reached is where this one
        // goes on from; a step nobody has taken is a database that can't.
        version = await readVersion(db);
        if (version < step.to) throw e;
      }
      // Another isolate is mid-migration and holds the step: leave the rest
      // to it rather than racing ahead of a version that hasn't landed.
      if (version < step.to) break;
    }
    migrated = version >= SCHEMA_VERSION;
    return version;
  } catch {
    return null;
  }
}

/**
 * Run something against the migrated database, or answer null: "this
 * deployment has no `DB` binding", "the database could not be migrated" and
 * "the query threw" are one answer, which a route turns into a 503 or into
 * going without — never a 500, and never a route that throws because
 * somebody deleted a database out from under a deployed worker.
 */
export async function withDb<T>(env: Env, fn: (db: D1Database) => Promise<T>): Promise<T | null> {
  const db = env.DB;
  if (!db) return null;
  try {
    if ((await ensureSchema(env)) == null) return null;
    return await fn(db);
  } catch {
    return null;
  }
}

/* ---------- A run on a budget of queries ---------- */

/** What a run on a budget of queries has left of it, to plan by: a duty
 *  stops before a step it could not finish, and goes on the next run. */
export type Queries = { readonly remaining: number };

/** What one run has left of the calls to the bucket, or of the queries to
 *  D1: every one takes one. */
export class Budget {
  constructor(private left: number) {}
  take(): boolean {
    if (this.left <= 0) return false;
    this.left -= 1;
    return true;
  }
  get remaining(): number {
    return this.left;
  }
  /** What one duty may make of it: at most `most`, counted from now. */
  part(most: number): Queries {
    const from = this.left;
    const left = (): number => this.left;
    return {
      get remaining() {
        return Math.max(0, Math.min(most - (from - left()), left()));
      },
    };
  }
}

/** The queries of a request, which no budget counts. */
export const UNCOUNTED: Queries = { remaining: Infinity };

/** What is left of `queries` once `n` are kept for what comes after. */
export const leaving = (queries: Queries, n: number): Queries => ({
  get remaining() {
    return Math.max(0, queries.remaining - n);
  },
});

/**
 * `db` as one run on a budget uses it: every round trip takes one of
 * `budget` — a statement run on its own, a batch, an `exec`, the way D1
 * counts them against an invocation's limit — and one with none left is
 * refused before it reaches D1. The run plans by what is left (`Queries`),
 * so a refusal is a wall it never meets, not a way it stops.
 */
export function metered(db: D1Database, budget: { take(): boolean }): D1Database {
  const spend = (): void => {
    if (!budget.take()) throw new Error("This run has made every query to the database it may make.");
  };
  const inner = new WeakMap<D1PreparedStatement, D1PreparedStatement>();
  const statement = (one: D1PreparedStatement): D1PreparedStatement => {
    const outer = new Proxy(one, {
      get(target, key) {
        if (key === "bind") return (...values: unknown[]) => statement(target.bind(...values));
        const value: unknown = Reflect.get(target, key);
        if (typeof value !== "function") return value;
        // first, all, run, raw: each a query of its own.
        return (...args: unknown[]) => {
          spend();
          return (value as (...a: unknown[]) => unknown).apply(target, args);
        };
      },
    });
    inner.set(outer, one);
    return outer;
  };
  // A batch is D1's own statements, one query.
  const own = (statements: D1PreparedStatement[]): D1PreparedStatement[] => statements.map((s) => inner.get(s) ?? s);
  return {
    prepare: (query) => statement(db.prepare(query)),
    batch: <T>(statements: D1PreparedStatement[]) => {
      spend();
      return db.batch<T>(own(statements));
    },
    exec: (query) => {
      spend();
      return db.exec(query);
    },
    withSession: (constraint) => {
      const session = db.withSession(constraint);
      return {
        prepare: (query) => statement(session.prepare(query)),
        batch: <T>(statements: D1PreparedStatement[]) => {
          spend();
          return session.batch<T>(own(statements));
        },
        getBookmark: () => session.getBookmark(),
      };
    },
    dump: () => {
      spend();
      return db.dump();
    },
  };
}

/** The ids of the rows a statement wrote, for one that ends `RETURNING id`:
 *  its answer, alone or in a batch. None when it wrote nothing. */
export const idsOf = (result: D1Result | undefined): string[] =>
  ((result?.results ?? []) as { id?: unknown }[]).flatMap((row) => (typeof row.id === "string" ? [row.id] : []));

/**
 * The D1 half of the owner's wipe: empty every table a step created,
 * so a rebound domain inherits no ghost members. The schema is brought up
 * first — a wipe of a database nobody has migrated has nothing to delete
 * from — and `meta` survives, since it holds no one's data.
 */
export async function wipeSchema(env: Env): Promise<number | null> {
  const db = env.DB;
  if (!db) return null;
  const version = await ensureSchema(env);
  if (version == null) return null;
  if (DATA_TABLES.length === 0) return version;
  try {
    // The names come from STEPS, never from a request.
    await db.batch(DATA_TABLES.map((t) => db.prepare(`DELETE FROM ${t}`)));
  } catch {
    return null;
  }
  return version;
}

/** Run `step` on a database at `version`: whether this isolate's bump
 *  landed, which it does for exactly one of them. */
async function takeStep(db: D1Database, step: Step, version: number): Promise<boolean> {
  const has = async (table: string, name: string): Promise<boolean> => {
    // The names come from STEPS, never from a request.
    const { results } = await db.prepare(`PRAGMA table_info(${table})`).all<{ name: string }>();
    return results.some((c) => c.name === name);
  };
  for (const column of step.columns ?? []) {
    if (!(await has(column.table, column.name))) await db.prepare(`ALTER TABLE ${column.table} ADD COLUMN ${column.name} ${column.type}`).run();
  }
  const drops: D1PreparedStatement[] = [];
  for (const column of step.drops ?? []) {
    if (await has(column.table, column.name)) drops.push(db.prepare(`ALTER TABLE ${column.table} DROP COLUMN ${column.name}`));
  }
  if (!step.drops?.length || drops.length > 0) for (const sql of step.sql) await db.prepare(sql).run();
  const bump = db.prepare("UPDATE meta SET schema_version = ? WHERE key = 'schema' AND schema_version = ?").bind(step.to, version);
  const answers = await db.batch([...drops, bump]);
  return answers.at(-1)?.meta.changes === 1;
}

/** `meta` itself, created outside the step list because the runner reads its
 *  own bookkeeping before it can know which steps to run. Both statements are
 *  idempotent, so a second isolate through here changes nothing. A database
 *  that has its row already — every one but a new one — is read in one trip:
 *  the one an isolate's first request waits on. */
async function bootstrap(db: D1Database): Promise<number> {
  const known = await readVersion(db).catch(() => 0);
  if (known > 0) return known;
  await db.prepare("CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, schema_version INTEGER NOT NULL)").run();
  await db.prepare("INSERT OR IGNORE INTO meta (key, schema_version) VALUES ('schema', ?)").bind(BASE_VERSION).run();
  return readVersion(db);
}

async function readVersion(db: D1Database): Promise<number> {
  const row = await db.prepare("SELECT schema_version AS v FROM meta WHERE key = 'schema'").first<{ v: number }>();
  return row ? Number(row.v) : 0;
}
