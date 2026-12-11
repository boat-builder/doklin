// doklin-measure-d1: what a file list kept in D1 costs the worker, per
// request, as the list grows. Throwaway (measure/README.md): the tables are
// the ones the plan proposes (sections, files, links), each operation is the
// query or the transaction a route would make, and each answer carries the
// rows D1 says it read and wrote. CPU per request comes from `wrangler tail`.
//
// Every request needs `x-probe-key` = the PROBE_KEY secret.

const SPACE = "";

const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS sections (space_id TEXT PRIMARY KEY, seq INTEGER NOT NULL DEFAULT 0,
     horizon INTEGER NOT NULL DEFAULT 0, files INTEGER NOT NULL DEFAULT 0, gone INTEGER NOT NULL DEFAULT 0)`,
  `CREATE TABLE IF NOT EXISTS files (space_id TEXT NOT NULL, fid TEXT NOT NULL, path TEXT NOT NULL,
     path_key TEXT NOT NULL, rev INTEGER NOT NULL, hash TEXT NOT NULL, size INTEGER NOT NULL, mtime INTEGER,
     by_id TEXT NOT NULL, seq INTEGER NOT NULL, gone INTEGER NOT NULL DEFAULT 0, gone_at INTEGER, to_space TEXT,
     PRIMARY KEY (space_id, fid)) WITHOUT ROWID`,
  `CREATE UNIQUE INDEX IF NOT EXISTS files_path ON files (space_id, path_key) WHERE gone = 0`,
  `CREATE INDEX IF NOT EXISTS files_seq ON files (space_id, seq)`,
  `CREATE TABLE IF NOT EXISTS links (space_id TEXT NOT NULL, fid TEXT NOT NULL, target TEXT NOT NULL,
     PRIMARY KEY (space_id, fid, target)) WITHOUT ROWID`,
  `CREATE INDEX IF NOT EXISTS links_target ON links (space_id, target)`,
  // A guard that fails inserts a 1 here, which the CHECK refuses: the
  // batch, one transaction, is rolled back whole.
  `CREATE TABLE IF NOT EXISTS guard_fail (x INTEGER CHECK (x = 0))`,
];

const ROW = "fid, path, rev, hash, size, mtime, by_id, seq, gone";

/** Rows read and written over every result of one request. */
function tally(results) {
  let read = 0;
  let written = 0;
  let d1ms = 0;
  for (const r of results) {
    read += r?.meta?.rows_read ?? 0;
    written += r?.meta?.rows_written ?? 0;
    d1ms += r?.meta?.duration ?? 0;
  }
  return { rowsRead: read, rowsWritten: written, d1ms: Math.round(d1ms * 100) / 100 };
}

const seqNow = (db) => db.prepare("SELECT seq FROM sections WHERE space_id = ?1").bind(SPACE);
const stamp = "(SELECT seq FROM sections WHERE space_id = ?1)";
const guard = (db, fid, rev) =>
  db
    .prepare("INSERT INTO guard_fail (x) SELECT 1 WHERE NOT EXISTS (SELECT 1 FROM files WHERE space_id = ?1 AND fid = ?2 AND rev = ?3 AND gone = 0)")
    .bind(SPACE, fid, rev);
const bump = (db) => db.prepare("UPDATE sections SET seq = seq + 1 WHERE space_id = ?1").bind(SPACE);

async function rowsAt(db, paths) {
  const keys = paths.map((p) => p.toLowerCase());
  const res = await db
    .prepare(`SELECT ${ROW} FROM files WHERE space_id = ?1 AND gone = 0 AND path_key IN (${keys.map((_, i) => `?${i + 2}`).join(",")})`)
    .bind(SPACE, ...keys)
    .all();
  return res;
}

const ops = {
  async schema(db) {
    const results = await db.batch(SCHEMA.map((s) => db.prepare(s)));
    return { ...tally(results) };
  },

  /** The move from R2: D1 reads the manifest's own text (json_each), so the
   *  worker only passes it through. Body: `{"files": {fid: entry}}`. Rows
   *  moved in are stamped 0, so "changed since" counts only later changes. */
  async seed(db, url, body) {
    const results = await db.batch([
      db.prepare("INSERT INTO sections (space_id, seq) VALUES (?1, 0) ON CONFLICT (space_id) DO UPDATE SET seq = seq + 1").bind(SPACE),
      db
        .prepare(
          `INSERT OR IGNORE INTO files (space_id, fid, path, path_key, rev, hash, size, mtime, by_id, seq)
           SELECT ?1, key, json_extract(value, '$.path'), lower(json_extract(value, '$.path')), json_extract(value, '$.rev'),
                  json_extract(value, '$.hash'), json_extract(value, '$.size'), json_extract(value, '$.mtime'),
                  json_extract(value, '$.by'), 0
             FROM json_each(?2, '$.files')`,
        )
        .bind(SPACE, body),
      db.prepare("UPDATE sections SET files = (SELECT count(*) FROM files WHERE space_id = ?1 AND gone = 0) WHERE space_id = ?1").bind(SPACE),
    ]);
    return { bytes: body.length, ...tally(results) };
  },

  /** Body: `[[fid, target], …]`. */
  async seedlinks(db, url, body) {
    const results = await db.batch([
      db
        .prepare("INSERT OR IGNORE INTO links (space_id, fid, target) SELECT ?1, json_extract(value, '$[0]'), json_extract(value, '$[1]') FROM json_each(?2)")
        .bind(SPACE, body),
    ]);
    return { ...tally(results) };
  },

  /** A device's poll: every section's number. */
  async poll(db) {
    const res = await db.prepare("SELECT space_id, seq FROM sections").all();
    return { count: res.results.length, ...tally([res]) };
  },

  /** An agent reading a note: its row by path, and the section's number, in one round trip. */
  async read(db, url) {
    const path = url.searchParams.get("path");
    const results = await db.batch([
      db.prepare(`SELECT ${ROW} FROM files WHERE space_id = ?1 AND path_key = ?2 AND gone = 0`).bind(SPACE, path.toLowerCase()),
      seqNow(db),
    ]);
    return { found: results[0].results.length, ...tally(results) };
  },

  /** A device catching up: the rows changed since a number. */
  async since(db, url) {
    const back = Number(url.searchParams.get("back") ?? 10);
    const now = (await seqNow(db).first())?.seq ?? 0;
    const res = await db
      .prepare(`SELECT ${ROW} FROM files WHERE space_id = ?1 AND seq > ?2 ORDER BY seq LIMIT 1000`)
      .bind(SPACE, Math.max(now - back, 0))
      .all();
    const text = JSON.stringify({ seq: now, files: res.results });
    return { count: res.results.length, bytes: text.length, ...tally([res]) };
  },

  /** A change to files that exist (a save that also rewrites its links in a
   *  README): read their rows, then one transaction — the number moves, each
   *  row is guarded on the revision read, each is written. `fail=1` guards
   *  the last on a revision it no longer has: nothing may be stored. */
  async change(db, url) {
    const paths = url.searchParams.getAll("path");
    const fail = url.searchParams.get("fail") === "1";
    const read = await rowsAt(db, paths);
    const rows = read.results;
    if (rows.length !== paths.length) return { error: `found ${rows.length} of ${paths.length}` };
    const before = (await seqNow(db).first())?.seq;
    const statements = [bump(db)];
    rows.forEach((r, i) => statements.push(guard(db, r.fid, fail && i === rows.length - 1 ? r.rev + 999 : r.rev)));
    for (const r of rows) {
      statements.push(
        db
          .prepare(`UPDATE files SET rev = rev + 1, hash = ?3, size = ?4, mtime = ?5, seq = ${stamp} WHERE space_id = ?1 AND fid = ?2`)
          .bind(SPACE, r.fid, crypto.randomUUID().replaceAll("-", "").slice(0, 16), r.size + 1, Date.now()),
      );
    }
    try {
      const results = await db.batch(statements);
      return { stored: true, rows: rows.length, ...tally([read, ...results]) };
    } catch (e) {
      const after = (await seqNow(db).first())?.seq;
      const again = await rowsAt(db, paths);
      const untouched = after === before && again.results.every((r) => rows.find((o) => o.fid === r.fid)?.rev === r.rev);
      return { stored: false, refused: String(e.message ?? e).slice(0, 160), rolledBack: untouched, ...tally([read]) };
    }
  },

  /** A rename to a fresh name: guarded on its revision, the path unique by the index. */
  async rename(db, url) {
    const from = url.searchParams.get("from");
    const to = url.searchParams.get("to");
    const read = await rowsAt(db, [from]);
    const r = read.results[0];
    if (!r) return { error: "no such file" };
    const results = await db.batch([
      bump(db),
      guard(db, r.fid, r.rev),
      db
        .prepare(`UPDATE files SET path = ?3, path_key = ?4, rev = rev + 1, seq = ${stamp} WHERE space_id = ?1 AND fid = ?2`)
        .bind(SPACE, r.fid, to, to.toLowerCase()),
    ]);
    return { stored: true, ...tally([read, ...results]) };
  },

  /** A rename onto a path another file has: the unique index refuses it. */
  async clash(db, url) {
    const from = url.searchParams.get("from");
    const onto = url.searchParams.get("onto");
    const read = await rowsAt(db, [from]);
    const r = read.results[0];
    try {
      await db.batch([
        bump(db),
        guard(db, r.fid, r.rev),
        db.prepare(`UPDATE files SET path = ?3, path_key = ?4, rev = rev + 1, seq = ${stamp} WHERE space_id = ?1 AND fid = ?2`).bind(SPACE, r.fid, onto, onto.toLowerCase()),
      ]);
      return { stored: true };
    } catch (e) {
      return { stored: false, refused: String(e.message ?? e).slice(0, 160) };
    }
  },

  /** A folder moved: one statement over its paths, whatever it holds. */
  async movefolder(db, url) {
    const from = url.searchParams.get("from");
    const to = url.searchParams.get("to");
    const lo = `${from.toLowerCase()}/`;
    const hi = `${from.toLowerCase()}0`;
    const results = await db.batch([
      bump(db),
      db
        .prepare(
          `UPDATE files SET path = ?2 || substr(path, ?3), path_key = ?4 || substr(path_key, ?3), rev = rev + 1, seq = ${stamp}
            WHERE space_id = ?1 AND gone = 0 AND path_key >= ?5 AND path_key < ?6`,
        )
        .bind(SPACE, to, from.length + 1, to.toLowerCase(), lo, hi),
    ]);
    return { moved: results[1].meta?.changes ?? null, ...tally(results) };
  },

  /** One folder listed: its files and its folders, skipping over what each
   *  folder holds (a walk of the path index), never the whole subtree. */
  async ls(db, url) {
    const dir = (url.searchParams.get("dir") ?? "").toLowerCase();
    const lo = dir === "" ? "" : `${dir}/`;
    const hi = dir === "" ? "\u{10ffff}" : `${dir}0`;
    const res = await db
      .prepare(
        `WITH RECURSIVE walk(k) AS (
           SELECT (SELECT path_key FROM files WHERE space_id = ?1 AND gone = 0 AND path_key >= ?2 AND path_key < ?3 ORDER BY path_key LIMIT 1)
           UNION ALL
           SELECT (SELECT path_key FROM files WHERE space_id = ?1 AND gone = 0 AND path_key < ?3 AND path_key >=
                     CASE WHEN instr(substr(k, ?4), '/') > 0 THEN substr(k, 1, ?4 + instr(substr(k, ?4), '/') - 2) || '0' ELSE k || char(1) END
                   ORDER BY path_key LIMIT 1)
             FROM walk WHERE k IS NOT NULL)
         SELECT k FROM walk WHERE k IS NOT NULL`,
      )
      .bind(SPACE, lo, hi, lo.length + 1)
      .all();
    const folders = [];
    const fileKeys = [];
    for (const { k } of res.results) {
      const rest = k.slice(lo.length);
      const slash = rest.indexOf("/");
      if (slash >= 0) folders.push(rest.slice(0, slash));
      else fileKeys.push(k);
    }
    const results = [res];
    const files = [];
    for (let i = 0; i < fileKeys.length; i += 90) {
      const chunk = fileKeys.slice(i, i + 90);
      const got = await db
        .prepare(`SELECT path, size, mtime FROM files WHERE space_id = ?1 AND gone = 0 AND path_key IN (${chunk.map((_, j) => `?${j + 2}`).join(",")})`)
        .bind(SPACE, ...chunk)
        .all();
      results.push(got);
      files.push(...got.results);
    }
    const text = JSON.stringify({ folders, files });
    return { folders: folders.length, files: files.length, bytes: text.length, ...tally(results) };
  },

  /** Every file of the section, as a deep listing answers it. */
  async deep(db) {
    const res = await db.prepare("SELECT path, size, mtime FROM files WHERE space_id = ?1 AND gone = 0 ORDER BY path_key").bind(SPACE).all();
    const text = JSON.stringify({ files: res.results });
    return { count: res.results.length, bytes: text.length, ...tally([res]) };
  },

  /** The notes that link to one, with their paths. */
  async links(db, url) {
    const target = url.searchParams.get("fid");
    const res = await db
      .prepare(
        `SELECT f.path FROM links l JOIN files f ON f.space_id = l.space_id AND f.fid = l.fid
          WHERE l.space_id = ?1 AND l.target = ?2 AND f.gone = 0 ORDER BY f.path_key`,
      )
      .bind(SPACE, target)
      .all();
    return { count: res.results.length, ...tally([res]) };
  },

  /** Files whose name holds some words. */
  async search(db, url) {
    const q = (url.searchParams.get("q") ?? "").toLowerCase();
    const res = await db
      .prepare("SELECT path FROM files WHERE space_id = ?1 AND gone = 0 AND instr(path_key, ?2) > 0 ORDER BY path_key LIMIT 50")
      .bind(SPACE, q)
      .all();
    return { count: res.results.length, ...tally([res]) };
  },

  async count(db) {
    const res = await db.prepare("SELECT count(*) AS n, max(seq) AS seq FROM files WHERE space_id = ?1 AND gone = 0").bind(SPACE).all();
    return { ...res.results[0], ...tally([res]) };
  },

  async drop(db) {
    const results = await db.batch(["DROP TABLE IF EXISTS files", "DROP TABLE IF EXISTS links", "DROP TABLE IF EXISTS sections", "DROP TABLE IF EXISTS guard_fail"].map((s) => db.prepare(s)));
    return { ...tally(results) };
  },
};

export default {
  async fetch(request, env) {
    if (!env.PROBE_KEY || request.headers.get("x-probe-key") !== env.PROBE_KEY) return new Response("no\n", { status: 403 });
    const url = new URL(request.url);
    const op = ops[url.pathname.slice(1)];
    if (!op) return new Response("unknown\n", { status: 404 });
    const body = request.method === "POST" ? await request.text() : "";
    try {
      return Response.json({ op: url.pathname.slice(1), ...(await op(env.DB, url, body)) });
    } catch (e) {
      return Response.json({ op: url.pathname.slice(1), error: String(e?.message ?? e) }, { status: 500 });
    }
  },
};
