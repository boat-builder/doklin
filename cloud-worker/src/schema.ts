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
         kind      TEXT NOT NULL,               -- 'shared' | 'mention' | 'unowned' | 'tagged'
         actor     TEXT NOT NULL,               -- m-xxxxxxxx, or an agent's a-xxxxxxxx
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
    // `cut_offs` holds each credential's own report of its requests
    // Cloudflare cut off (`x-doklin-cut`, limits.ts): a row per token and
    // UTC day, replaced by the next report, kept a week. Like `usage` it is
    // the account's, so a wipe leaves it.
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
];

/** What a fully migrated database reports. */
export const SCHEMA_VERSION = STEPS.at(-1)?.to ?? BASE_VERSION;

/** Every table the steps list. The wipe empties these and leaves `meta`,
 *  which is the runner's own bookkeeping, and `spent_keys`, `settings`,
 *  `usage` and `cut_offs`, which are the domain's and its account's rather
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
 *  idempotent, so a second isolate through here changes nothing. */
async function bootstrap(db: D1Database): Promise<number> {
  await db.prepare("CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, schema_version INTEGER NOT NULL)").run();
  await db.prepare("INSERT OR IGNORE INTO meta (key, schema_version) VALUES ('schema', ?)").bind(BASE_VERSION).run();
  return readVersion(db);
}

async function readVersion(db: D1Database): Promise<number> {
  const row = await db.prepare("SELECT schema_version AS v FROM meta WHERE key = 'schema'").first<{ v: number }>();
  return row ? Number(row.v) : 0;
}
