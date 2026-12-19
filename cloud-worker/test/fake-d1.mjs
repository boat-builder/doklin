// An in-memory stand-in for the D1 binding, over node's own SQLite
// (`node:sqlite`, experimental in 22 — the warning it prints on import is
// expected). Real SQL, so the schema runner's `CREATE TABLE IF NOT EXISTS`,
// its guarded `UPDATE … WHERE schema_version = …` and the `changes` it reads
// back are exercised rather than mimed; only the shapes D1 wraps them in are
// faked.
//
// The D1 surface the worker uses: prepare / bind / run / first / all, and
// batch as one transaction (D1 rolls a batch back if any statement fails,
// which is what the lease upsert rests on).
//
// `queries` records every statement prepared, so a test can assert that an
// isolate migrates once and then stops asking; `ran` and `plans` say how
// SQLite ran each statement a request made, so a test can assert none walks
// a whole table. `billed` counts the queries the worker made the way D1
// counts them against an invocation's limit: a statement run on its own
// (`first`, `all`, `run`, `raw`) is one, an `exec` is one, and a batch is
// one, whatever it holds; `trips` says what each was, while a test sets it
// to a list. `waits` counts the times the worker waited on the database:
// queries sent together are one wait, while a test sets it to 0.
import { DatabaseSync } from "node:sqlite";

/** Whether a statement only reads: a SELECT, or one behind a WITH that
 *  writes nothing. D1 answers the rows of either. */
export const reads = (sql) =>
  /^\s*SELECT/i.test(sql) || (/^\s*WITH/i.test(sql) && !/\b(INSERT INTO|UPDATE|DELETE FROM)\b/i.test(sql));

/** Whether a statement that writes answers the rows it wrote (`RETURNING`):
 *  D1 answers those in a batch too, one row for each it changed. */
const returns = (sql) => !reads(sql) && /\bRETURNING\b/i.test(sql);

class FakeD1Statement {
  constructor(owner, sql, params) {
    this.owner = owner;
    this.db = owner.db;
    this.sql = sql;
    this.params = params ?? [];
  }

  bind(...params) {
    return new FakeD1Statement(this.owner, this.sql, params);
  }

  /** Noted in `ran` while a test records. */
  #ran() {
    this.owner.ran?.push({ sql: this.sql, params: this.params });
  }

  /** A query of its own: what D1 counts one, outside a batch. */
  #billed() {
    this.owner.bill([this.sql]);
  }

  /** D1 hands back plain objects; node:sqlite's rows have a null prototype. */
  #rows() {
    this.#ran();
    return this.db.prepare(this.sql).all(...this.params).map((r) => ({ ...r }));
  }

  #meta(info) {
    return {
      changes: info?.changes ?? 0,
      last_row_id: Number(info?.lastInsertRowid ?? 0),
      duration: 0,
      rows_read: 0,
      rows_written: info?.changes ?? 0,
    };
  }

  async run() {
    return this.owner.fly(() => {
      this.#billed();
      return this.#run();
    });
  }

  async first(column) {
    return this.owner.fly(() => {
      this.#billed();
      const row = this.#rows()[0];
      if (row === undefined) return null;
      return column === undefined ? row : (row[column] ?? null);
    });
  }

  async all() {
    return this.owner.fly(() => {
      this.#billed();
      return this.#all();
    });
  }

  async raw(options) {
    return this.owner.fly(() => {
      this.#billed();
      const rows = this.#rows();
      const values = rows.map((r) => Object.values(r));
      return options?.columnNames ? [rows.length > 0 ? Object.keys(rows[0]) : [], ...values] : values;
    });
  }

  /** The statement's answer inside a batch, which is billed as one: its
   *  rows when it reads or returns them. */
  inBatch() {
    return reads(this.sql) || returns(this.sql) ? this.#all() : this.#run();
  }

  #run() {
    this.#ran();
    const info = this.db.prepare(this.sql).run(...this.params);
    return { success: true, results: [], meta: this.#meta(info) };
  }

  #all() {
    const results = this.#rows();
    return { success: true, results, meta: this.#meta(returns(this.sql) ? { changes: results.length } : null) };
  }
}

export class FakeD1 {
  constructor() {
    this.db = new DatabaseSync(":memory:");
    this.db.exec("PRAGMA foreign_keys = ON");
    /** Every statement prepared through this binding, in order. */
    this.queries = [];
    /** Every statement run, with what it was bound to, while a test sets
     *  this to a list (`plans`). */
    this.ran = null;
    /** The queries made, as D1 counts them against an invocation's limit. */
    this.billed = 0;
    /** Each query counted in `billed`, while a test sets this to a list: the
     *  statements it ran, one alone or a batch's. */
    this.trips = null;
    /** How many times the worker waited on the database, while a test sets
     *  this to 0 (`fly`). */
    this.waits = null;
    this.flying = 0;
  }

  /**
   * Run a query's `work` the way a far database answers it: a while later.
   * While a test counts `waits`, a query sent while none is on its way
   * begins a wait, and one sent while another is joins it — so queries sent
   * together count once, and one sent after another's answer counts again.
   */
  async fly(work) {
    if (this.waits === null) return work();
    if (this.flying === 0) this.waits += 1;
    this.flying += 1;
    try {
      const out = await work();
      await new Promise((resolve) => setTimeout(resolve, 5));
      return out;
    } finally {
      this.flying -= 1;
    }
  }

  /** Count one query: a statement alone, or a batch. */
  bill(sqls) {
    this.billed += 1;
    this.trips?.push(sqls);
  }

  prepare(sql) {
    this.queries.push(sql);
    return new FakeD1Statement(this, sql);
  }

  /** How SQLite runs each statement in `ran`: its query plan's lines. */
  plans(ran) {
    return ran.map(({ sql, params }) => ({
      sql,
      plan: this.db
        .prepare(`EXPLAIN QUERY PLAN ${sql}`)
        .all(...params)
        .map((r) => r.detail),
    }));
  }

  async exec(sql) {
    this.queries.push(sql);
    this.bill([sql]);
    this.db.exec(sql);
    return { count: 1, duration: 0 };
  }

  /** All or nothing, the way D1's batch is — and, the way D1's is, a read
   *  inside one answers its rows (the presence beat ends on one). One at a
   *  time, as D1 runs them: two requests' batches never share a transaction
   *  (a usage report in `waitUntil` lands while the next request runs). */
  batch(statements) {
    const run = async () => {
      this.bill(statements.map((s) => s.sql));
      this.db.exec("BEGIN");
      try {
        const out = [];
        for (const statement of statements) out.push(statement.inBatch());
        this.db.exec("COMMIT");
        return out;
      } catch (err) {
        this.db.exec("ROLLBACK");
        throw err;
      }
    };
    const turn = (this.turn ?? Promise.resolve()).then(run, run);
    this.turn = turn.catch(() => {});
    return this.fly(() => turn);
  }

  /* ---------- what tests look at ---------- */

  /** The tables that exist, sorted — sqlite's own bookkeeping left out. */
  tables() {
    return this.db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
      .all()
      .map((r) => r.name);
  }

  /** Run a statement directly — how a test moves the clock on a stored row,
   *  or looks at one the routes wrote. Never the worker's path. */
  run(sql, ...params) {
    return this.db.prepare(sql).run(...params);
  }

  /** One scalar, for asserting on a row without ceremony. */
  value(sql, ...params) {
    const row = this.db.prepare(sql).get(...params);
    return row === undefined ? undefined : Object.values(row)[0];
  }

  rows(sql, ...params) {
    return this.db.prepare(sql).all(...params).map((r) => ({ ...r }));
  }
}

/** A binding that is there and does not work — a database deleted out from
 *  under a deployed worker. Every route must survive one. */
export const brokenD1 = () => ({
  prepare() {
    throw new Error("D1_ERROR: no such database");
  },
  async batch() {
    throw new Error("D1_ERROR: no such database");
  },
  async exec() {
    throw new Error("D1_ERROR: no such database");
  },
});
