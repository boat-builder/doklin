// A Drive file's tags, its description and the Drive's search
// (docs/drive-plan.md, *Tags, descriptions and search*).
//
//   PATCH D/files/<id>  {description}               → {file}            (drive.ts)
//   POST  D/files/<id>/tags  {set: [{name, value | null, person?}], today?}
//                                                    → {file, told?}
//   GET   /api/drive/search?q=&where=…&kind=&type=&in=&sort=&limit=&after=&today=&zone=
//                                                    → {files: [found], more, where}
//   POST  /api/drive/tags/rename  {name, to?, value?, toValue?} → 204
//
// A Drive file takes the workspace's tags exactly as a document does — the
// list, its kinds and values, the `where` grammar and the refusals are
// src/tags.ts's and tagList.ts's — and differs in one thing: a note's tags
// are lines of its text, a file's are rows of the `tags` table under its
// `d-` id, which are the tags themselves. Its name and description are its
// row of `search_text`, so a search of the Drive is a walk of rows the
// documents' search already keeps, never of a section's files. Neither
// table is the documents' mirror for a Drive file: their catch-up never
// touches a `d-` row (search.ts).
//
// Tagging or describing a file is not an edit: it makes no version, moves
// neither `at` nor `by_id`, and no row says who did it.
//
// The search reads D1 alone, in one statement: the folders of every section
// with a Drive the caller opens (or of one folder and everything beneath
// it), the live files in them, each one's `search_text` row, its tags held
// to the filters, ordered and counted in the database.

import type { Auth } from "./auth";
import { Refusal } from "./commit";
import type { Env } from "./env";
import {
  TAGS_COL,
  driveFailed,
  fileById,
  notFound,
  toFile,
  trailOf,
  trailRead,
  type Crumb,
  type DriveCaller,
  type DriveSection,
  type FileRow,
  type TrailRow,
} from "./driveFiles";
import { THUMB_COLS } from "./driveThumbs";
import { DRIVE_KINDS, extsOf } from "./driveTypes";
import { json, readJsonObject } from "./http";
import { DRIVE_FOLDER_ID_RE, MAX_PATH_DEPTH } from "./layout";
import { DRIVE_DESC_MAX, DRIVE_PAGE_ROWS } from "./limits";
import { listDirectory } from "./members";
import { tellOfFile, toldOfFile, wouldTellOfFile } from "./notifications";
import { filtersOf, listedFilters, noSuchTag, peopleOf, personRefusal, readTagList, readyFilters, todayOf, todaySaid, valueRefusal } from "./tagList";
import type { DirectoryEntry, DriveFound, DriveKind, DriveSearchAnswer, DriveTagSet } from "./wire";
import { dbOf } from "./workspace";
import { dayNamed, isoDay, type Day } from "../../src/docDates";
import { foldName } from "../../src/docPeople";
import { NAME_MAX, VALUE_MAX, autoKindNamed, isAutoTag, tagNamed, type TagDef, type TagFilter } from "../../src/tags";

const same = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();

/* ---------- The rows beside a file ---------- */

/** What a file's `search_text` row holds: its name, a newline, its
 *  description, lower-cased. */
export const foldedText = (name: string, description: string): string => `${name}\n${description}`.toLowerCase();

/** A file's `search_text` row as its name and description are now: in the
 *  batch that makes version 1, renames it or describes it. */
export const textRow = (db: D1Database, space: string, id: string, name: string, description: string): D1PreparedStatement =>
  db
    .prepare("INSERT OR REPLACE INTO search_text (space_id, fid, signature, folded) VALUES (?1, ?2, NULL, ?3)")
    .bind(space, id, foldedText(name, description));

/** The `tags` and `search_text` rows of the files `ids` (JSON) of the
 *  section `from`, moved to the section `to`: in the batch of a move to another
 *  section. */
export const rowsMoved = (db: D1Database, from: string, to: string, ids: string): D1PreparedStatement[] =>
  ["tags", "search_text"].map((table) =>
    db.prepare(`UPDATE ${table} SET space_id = ?2 WHERE space_id = ?1 AND fid IN (SELECT value FROM json_each(?3))`).bind(from, to, ids),
  );

/** The same, for the files a walk names: `sub` is a statement that begins
 *  with a `WITH` whose last table is `moved(id)`, bound to the section as ?1
 *  and the one it goes to as ?4, as driveMoves.ts and driveShares.ts move
 *  their files. */
export const rowsMovedWith = (db: D1Database, sub: string, binds: readonly unknown[]): D1PreparedStatement[] =>
  ["tags", "search_text"].map((table) =>
    db.prepare(`${sub} UPDATE ${table} SET space_id = ?4 WHERE space_id = ?1 AND fid IN (SELECT id FROM moved)`).bind(...binds),
  );

/** The batch fails (`stale`) unless the file is there and live. */
const liveGuard = (db: D1Database, space: string, id: string): D1PreparedStatement =>
  db
    .prepare("INSERT INTO guard_fail (stale) SELECT 1 WHERE NOT EXISTS (SELECT 1 FROM drive_files WHERE space_id = ?1 AND id = ?2 AND deleted_at IS NULL)")
    .bind(space, id);

/* ---------- A description ---------- */

/** A description as it is kept: trimmed, its newlines kept — or why not. */
export function descriptionOf(raw: unknown): string | Refusal {
  if (typeof raw !== "string") return new Refusal(400, "A description is text: say \"\" to clear it.");
  const text = raw.replace(/\r\n?/g, "\n").trim();
  const chars = [...text].length;
  if (chars > DRIVE_DESC_MAX) {
    return new Refusal(
      400,
      `A description is at most ${DRIVE_DESC_MAX.toLocaleString("en-US")} characters; this one has ${chars.toLocaleString("en-US")}.`,
      { code: "too_long", most: DRIVE_DESC_MAX },
    );
  }
  return text;
}

/**
 * Give a live file a description ("" none). It changes nothing else of it:
 * not its version, not who edited it or when. `dry` refuses what the
 * change would and writes nothing. Answers the file as it is after.
 */
export async function describeFile(
  db: D1Database,
  section: DriveSection,
  caller: DriveCaller,
  id: string,
  raw: unknown,
  dry = false,
): Promise<FileRow | Refusal> {
  const description = descriptionOf(raw);
  if (description instanceof Refusal) return description;
  const row = await fileById(db, section, caller, id);
  if (!row || row.deleted_at !== null) return notFound();
  if (dry || row.description === description) return { ...row, description };
  try {
    await db.batch([
      liveGuard(db, section.space, id),
      db.prepare("UPDATE drive_files SET description = ?3 WHERE space_id = ?1 AND id = ?2").bind(section.space, id, description),
      textRow(db, section.space, id, row.name, description),
    ]);
  } catch (e) {
    if (driveFailed(e) === "stale") return notFound();
    throw e;
  }
  return { ...row, description };
}

/* ---------- Tags ---------- */

/** One tag a change sets, as the list spells it: its row's value, and whom
 *  a person tag's names. `value` null removes it. */
type Change = { def: TagDef; value: string | null; member: string | null };

/** A file's rows of `tags` (`TAGS_COL`): by the name, lower-cased. */
function rowsOf(raw: string | null | undefined): Map<string, { value: string; member: string | null }> {
  const out = new Map<string, { value: string; member: string | null }>();
  try {
    const rows: unknown = raw ? JSON.parse(raw) : [];
    if (Array.isArray(rows)) {
      for (const r of rows) {
        if (Array.isArray(r) && typeof r[0] === "string" && typeof r[1] === "string") out.set(r[0], { value: r[1], member: typeof r[2] === "string" ? r[2] : null });
      }
    }
  } catch {
    // none
  }
  return out;
}

/** What a set asks, as `POST D/files/<id>/tags` takes it, or why it is no set. */
export function setOf(raw: unknown): DriveTagSet[] | Refusal {
  const wrong = new Refusal(400, "Say which tags to set: {set: [{name, value}]}, a value of null to remove one.");
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > 50) return wrong;
  const out: DriveTagSet[] = [];
  for (const one of raw) {
    if (one === null || typeof one !== "object") return wrong;
    const { name, value, person } = one as Record<string, unknown>;
    if (typeof name !== "string" || (value !== null && typeof value !== "string") || (person !== undefined && typeof person !== "string")) return wrong;
    out.push({ name, value, ...(person === undefined ? {} : { person }) });
  }
  return out;
}

/**
 * Each tag a set names, held to the list as a note's `POST tag` is
 * (agentTags.ts): a listed tag, never an automatic one; one of a choice
 * tag's values; a date tag's day from any words `dayNamed` reads on
 * `today`; a person tag's person by `person`, the member id an app picked,
 * by a name exactly one person here has, by `me` (`meId`, null for a
 * workspace agent, which is nobody's), or by the name the file's row holds
 * already. The directory is read only for a person.
 */
async function changesOf(
  env: Env,
  asked: readonly DriveTagSet[],
  list: readonly TagDef[],
  today: Day,
  meId: string | null,
  held: ReadonlyMap<string, { value: string; member: string | null }>,
): Promise<Change[] | Refusal> {
  const people = asked.some((a) => a.value !== null && tagNamed(a.name.trim(), list)?.kind === "person") ? await listDirectory(env) : [];
  if (people === null) return new Refusal(503, "The domain's database isn't answering. Try again in a moment.");
  const changes: Change[] = [];
  for (const a of asked) {
    const def = tagNamed(a.name.trim(), list);
    if (!def) return noSuchTag(a.name.trim(), [...list]);
    if (isAutoTag(def)) return valueRefusal(def, "")!;
    if (a.value === null) {
      changes.push({ def, value: null, member: null });
      continue;
    }
    const words = a.value.trim();
    if (def.kind === "person") {
      const person = personOf(def, words, a.person, people, meId, held.get(def.name.toLowerCase()));
      if (person instanceof Refusal) return person;
      changes.push({ def, value: person.name, member: person.id });
      continue;
    }
    const day = def.kind === "date" ? dayNamed(words, today) : null;
    const typed = day ? isoDay(day) : words;
    const wrong = valueRefusal(def, typed);
    if (wrong) return wrong;
    changes.push({ def, value: def.kind ? typed : def.values.find((v) => same(v, typed))!, member: null });
  }
  // The last of a name said twice wins.
  const byName = new Map(changes.map((c) => [c.def.name, c]));
  return [...byName.values()];
}

/** Whom a person tag's value names: an app's pick, `me`, the one person
 *  here of that name, or the person the row names already by it. */
function personOf(
  def: TagDef,
  words: string,
  picked: string | undefined,
  directory: readonly DirectoryEntry[],
  meId: string | null,
  had: { value: string; member: string | null } | undefined,
): { id: string; name: string } | Refusal {
  const people = peopleOf(directory).filter((p) => !p.gone);
  if (picked !== undefined) {
    const one = people.find((p) => p.id === picked);
    if (one) return one;
    return new Refusal(400, `${def.name} takes a person of this workspace, and that one isn't here any more.`, {
      code: "tag_value",
      tag: def.name,
      kind: "person",
      people: people.map((p) => p.name),
    });
  }
  const key = foldName(words);
  if (key === "me") {
    const me = meId === null ? undefined : people.find((p) => p.id === meId);
    if (me) return me;
    return new Refusal(400, "a workspace agent is nobody's, so me names nobody — write the person's name instead", {
      code: "tag_value",
      tag: def.name,
      kind: "person",
    });
  }
  if (had && had.member && foldName(had.value) === key) return { id: had.member, name: had.value };
  const named = people.filter((p) => foldName(p.name) === key);
  if (named.length === 1) return named[0];
  return personRefusal(def, words, directory, new Set()) ?? new Refusal(400, `nobody here is called "${words}"`, { code: "tag_value", tag: def.name, kind: "person" });
}

/** What setting tags did, or would do: the file as it is after, the tags
 *  set and removed (as the list spells them), and whom it told, by member
 *  id — whom it would tell, in a dry run. */
export type TagsSet = { file: FileRow; set: string[]; removed: string[]; told: string[]; toldIds: readonly string[] };

/**
 * Set or remove tags of a live file, in one batch, with the notifications
 * of whom it newly puts in a person tag (`tellOfFile`): never the caller,
 * never somebody who cannot open the section, nothing in a My files. `me`
 * is whom `me` names: the person asking, or an agent's person (null for a
 * workspace agent). `dry` writes nothing and says whom it would tell.
 */
export async function setTags(
  env: Env,
  db: D1Database,
  section: DriveSection,
  caller: DriveCaller,
  id: string,
  asked: readonly DriveTagSet[],
  opts: { today: unknown; me: string | null; dry?: boolean },
): Promise<TagsSet | Refusal> {
  const row = await fileById(db, section, caller, id);
  if (!row || row.deleted_at !== null) return notFound();
  const held = rowsOf(row.tags);
  const changes = await changesOf(env, asked, caller.tags, todaySaid(opts.today), opts.me, held);
  if (changes instanceof Refusal) return changes;

  const set = changes.filter((c) => c.value !== null).map((c) => c.def.name);
  const removed = changes.filter((c) => c.value === null && held.has(c.def.name.toLowerCase())).map((c) => c.def.name);
  // Whom each person tag now names that it did not.
  const newly = changes.filter((c) => c.member !== null && held.get(c.def.name.toLowerCase())?.member !== c.member);
  const tells = newly.map((c) => ({ space: section.space, file: id, actor: caller.id, writer: caller.person, people: [c.member!], tag: c.def.name }));
  const after = new Map(held);
  for (const c of changes) {
    if (c.value === null) after.delete(c.def.name.toLowerCase());
    else after.set(c.def.name.toLowerCase(), { value: c.value, member: c.member });
  }
  const tagsJson = JSON.stringify([...after].map(([name, r]) => [name, r.value, r.member]));

  if (opts.dry) {
    const would = new Set<string>();
    for (const t of tells) for (const p of await wouldTellOfFile(db, t)) would.add(p);
    return { file: { ...row, tags: tagsJson }, set, removed, told: [...would], toldIds: [] };
  }
  const names = JSON.stringify(changes.map((c) => c.def.name.toLowerCase()));
  const rows = JSON.stringify(changes.filter((c) => c.value !== null).map((c) => [c.def.name.toLowerCase(), c.value, c.value!.toLowerCase(), c.member]));
  const now = Date.now();
  const telling = tells.map((t) => tellOfFile(db, t, now));
  let results: D1Result[];
  try {
    results = await db.batch([
      liveGuard(db, section.space, id),
      db.prepare("DELETE FROM tags WHERE space_id = ?1 AND fid = ?2 AND name IN (SELECT value FROM json_each(?3))").bind(section.space, id, names),
      db
        .prepare(
          `INSERT INTO tags (space_id, fid, name, value, folded, member)
           SELECT ?1, ?2, json_extract(j.value, '$[0]'), json_extract(j.value, '$[1]'), json_extract(j.value, '$[2]'), json_extract(j.value, '$[3]')
             FROM json_each(?3) j`,
        )
        .bind(section.space, id, rows),
      ...telling.flat(),
    ]);
  } catch (e) {
    if (driveFailed(e) === "stale") return notFound();
    throw e;
  }
  const told = toldOfFile(results.slice(3));
  return { file: { ...row, tags: tagsJson }, set, removed, told: told.people, toldIds: told.ids };
}

/**
 * Rename a tag (`to`), or one of its values (`value` → `toValue`), on every
 * Drive file's row, in every section, in D1 alone: what the apps' rename of
 * a tag in the list does to the Drive once it has rewritten the notes. A
 * statement each, by the `tags` index of each section; a document's rows
 * (`f-`) are its notes' lines, which the app rewrites, never these.
 */
export async function renameTag(db: D1Database, body: Record<string, unknown>): Promise<Refusal | null> {
  const text = (v: unknown): string | null | undefined => (v === undefined ? undefined : typeof v === "string" && v.trim() !== "" ? v.trim() : null);
  const [name, to, value, toValue] = [text(body.name), text(body.to), text(body.value), text(body.toValue)];
  const wrong = new Refusal(400, "Say the tag and what it is called now: {name, to}, or one of its values: {name, value, toValue}.");
  if (!name || to === null || value === null || toValue === null || (value === undefined) !== (toValue === undefined) || (to === undefined && value === undefined)) return wrong;
  if ((to && [...to].length > NAME_MAX) || (toValue && [...toValue].length > VALUE_MAX)) return wrong;
  // Every section, Library's too: each is a seek of the index by section and name.
  const SECTIONS = "(SELECT '' UNION ALL SELECT id FROM spaces)";
  const writes: D1PreparedStatement[] = [];
  if (value !== undefined && toValue !== undefined) {
    writes.push(
      db
        .prepare(
          `UPDATE tags SET value = ?4, folded = ?5
            WHERE space_id IN ${SECTIONS} AND name = ?1 AND folded = ?2 AND fid >= 'd-' AND fid < 'd.' AND value <> ?3`,
        )
        .bind(name.toLowerCase(), value.toLowerCase(), toValue, toValue, toValue.toLowerCase()),
    );
  }
  if (to !== undefined && to.toLowerCase() !== name.toLowerCase()) {
    // A row the file kept of a name the list no longer has gives way.
    writes.push(
      db
        .prepare(`UPDATE OR REPLACE tags SET name = ?2 WHERE space_id IN ${SECTIONS} AND name = ?1 AND fid >= 'd-' AND fid < 'd.'`)
        .bind(name.toLowerCase(), to.toLowerCase()),
    );
  }
  if (writes.length > 0) await db.batch(writes);
  return null;
}

/* ---------- The search ---------- */

/** How a search's files are ordered: a column, or a tag. */
type Sort = { by: "name" | "created" | "edited" | "size" | "createdBy" | "editedBy" | { def: TagDef }; down: boolean };

/** What to look for. */
export type DriveAsk = {
  query: string;
  filters: TagFilter[];
  kind: DriveKind | null;
  type: string | null;
  sort: Sort | null;
  limit: number;
  after: number;
};

/** Where to look: every section with a Drive the caller opens — the ones
 *  named (`roots`, "" Library) and those of `member` (a person's id; "" for
 *  an agent), each with what sits in it — or one folder of one section,
 *  with everything beneath it unless `deep` is false. */
export type DriveScope = { roots: readonly string[]; member: string } | { space: string; folder: string; deep: boolean };

/** The search's default number of files a page. */
const SEARCH_ROWS = 50;

/** A request's `sort`, or why it names nothing to sort by. */
function sortOf(raw: string | null, list: readonly TagDef[]): Sort | null | Refusal {
  if (raw === null || raw.trim() === "") return null;
  const down = raw.trim().startsWith("-");
  const name = raw.trim().replace(/^-/, "").trim();
  const column = ["name", "created", "edited", "size"].find((c) => same(c, name));
  if (column) return { by: column as Sort["by"], down };
  const auto = autoKindNamed(name);
  if (auto) return { by: auto, down };
  const def = tagNamed(name, list);
  if (def) return { by: { def }, down };
  const names = list.filter((d) => !isAutoTag(d)).map((d) => d.name);
  return new Refusal(
    400,
    `There is no tag called "${name}" to sort by: sort by name, created, edited, size${names.length > 0 ? ` or a tag (${names.join(", ")})` : ""}.`,
    { code: "no_tag", tags: names },
  );
}

/**
 * What a request asks the Drive's search: `q`, `kind`, `type`, `sort`,
 * `limit` and `after`, beside `filters` read already by the documents'
 * rules and ready to ask (`askFor`).
 */
export function driveAskOf(params: URLSearchParams, filters: TagFilter[], list: readonly TagDef[]): DriveAsk | Refusal {
  const query = (params.get("q") ?? "").trim();
  if (/[\r\n]/.test(query)) return new Refusal(400, "Search for text within one line.");
  const rawKind = params.get("kind");
  const kind = rawKind === null || rawKind.trim() === "" ? null : (DRIVE_KINDS.find((k) => same(k, rawKind.trim())) ?? null);
  if (rawKind !== null && rawKind.trim() !== "" && kind === null) {
    return new Refusal(400, `There is no kind called "${rawKind.trim()}": a file is ${DRIVE_KINDS.slice(0, -1).join(", ")} or ${DRIVE_KINDS.at(-1)}.`, {
      code: "kind",
      kinds: DRIVE_KINDS,
    });
  }
  const rawType = params.get("type");
  const type = rawType === null || rawType.trim() === "" ? null : rawType.trim().replace(/^\./, "").toLowerCase();
  const sort = sortOf(params.get("sort"), list);
  if (sort instanceof Refusal) return sort;
  const asked = Number(params.get("limit") ?? SEARCH_ROWS);
  const limit = Number.isInteger(asked) && asked > 0 ? Math.min(asked, DRIVE_PAGE_ROWS) : SEARCH_ROWS;
  const from = Number(params.get("after") ?? 0);
  const after = Number.isInteger(from) && from > 0 ? from : 0;
  return { query, filters, kind, type, sort, limit, after };
}

/** Whether an ask names anything to look for. */
export const asksSomething = (ask: DriveAsk): boolean => ask.query !== "" || ask.filters.length > 0 || ask.kind !== null || ask.type !== null;

/** A file the search found, with what it was found by and its total. */
type FoundRow = FileRow & { folded: string | null; total: number };

/** What a search answers: the files of the page, in order, with where each
 *  is (its folders), and how many matched past them. */
export type DriveFoundFile = { row: FileRow; trail: Crumb[]; inName: boolean; line: string | null };
export type DriveFoundPage = { found: DriveFoundFile[]; more: number };

/** The columns of an automatic tag's filter. */
const AUTO_COLUMN = { created: "f.created_at", createdBy: "f.created_by", edited: "f.at", editedBy: "f.by_id" } as const;

/** Days as a date tag's row writes them, which compare as text. */
const DAY_GLOB = "'[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'";

/**
 * Search the Drive: one statement, of the live files in `scope`. `person`
 * is whose *seen* the rows carry ("" for an agent).
 */
export async function searchDrive(db: D1Database, scope: DriveScope, ask: DriveAsk, person: string): Promise<DriveFoundPage> {
  const binds: unknown[] = [];
  const p = (v: unknown): string => {
    binds.push(v);
    return `?${binds.length}`;
  };
  const depth = p(MAX_PATH_DEPTH);
  const walk = `SELECT w.space, g.id, w.depth + 1 FROM tree w CROSS JOIN drive_folders g INDEXED BY drive_folders_name
                   ON g.space_id = w.space AND g.parent = w.id AND g.deleted_at IS NULL WHERE w.depth < ${depth}`;
  let tree: string;
  if ("roots" in scope) {
    // What the caller opens: the sections named and the person's, and every
    // section beneath those — the Drive shares sitting in them among them.
    tree = `open(id) AS (
        SELECT value FROM json_each(${p(JSON.stringify(scope.roots))})
        UNION SELECT s.id FROM space_members m JOIN spaces s ON s.id = m.space_id WHERE m.member_id = ${p(scope.member)} AND s.deleted_at IS NULL
        UNION SELECT c.id FROM open o JOIN spaces c ON c.parent = o.id WHERE c.deleted_at IS NULL),
      tree(space, id, depth) AS (SELECT id, '', 0 FROM open UNION ALL ${walk})`;
  } else if (scope.deep) {
    // A folder and everything beneath it, the Drive shares sitting there too.
    tree = `tree(space, id, depth) AS (
        SELECT ${p(scope.space)}, ${p(scope.folder)}, 0
        UNION ALL ${walk}
        UNION ALL SELECT m.space_id, '', 0 FROM tree w CROSS JOIN drive_mounts m INDEXED BY drive_mounts_place
                    ON m.parent = w.space AND m.folder = w.id
                  JOIN spaces s ON s.id = m.space_id AND s.deleted_at IS NULL)`;
  } else {
    tree = `tree(space, id, depth) AS (SELECT ${p(scope.space)}, ${p(scope.folder)}, 0)`;
  }

  const folded = "coalesce(st.folded, lower(f.name) || char(10))";
  const where: string[] = [];
  let named = "0";
  if (ask.query !== "") {
    const needle = p(ask.query.toLowerCase());
    where.push(`instr(${folded}, ${needle}) > 0`);
    named = `instr(substr(${folded}, 1, instr(${folded}, char(10)) - 1), ${needle}) > 0`;
  }
  if (ask.kind !== null) {
    const { exts, not } = extsOf(ask.kind);
    where.push(`f.ext ${not ? "NOT IN" : "IN"} (SELECT value FROM json_each(${p(JSON.stringify(exts))}))`);
  }
  if (ask.type !== null) where.push(`f.ext = ${p(ask.type)}`);
  for (const f of ask.filters) {
    const auto = autoKindNamed(f.name);
    if (auto) {
      const column = AUTO_COLUMN[auto];
      if (f.value === null) continue;
      if (auto === "createdBy" || auto === "editedBy") {
        where.push(`${column} ${f.op === "!=" ? "<>" : "="} ${p(f.person ?? f.value)}`);
      } else if (!f.span) {
        where.push("0");
      } else {
        const [start, next] = f.span;
        where.push(
          {
            "=": `(${column} >= ${p(start)} AND ${column} < ${p(next)})`,
            "!=": `(${column} < ${p(start)} OR ${column} >= ${p(next)})`,
            "<": `${column} < ${p(start)}`,
            "<=": `${column} < ${p(next)}`,
            ">": `${column} >= ${p(next)}`,
            ">=": `${column} >= ${p(start)}`,
          }[f.op ?? "="],
        );
      }
      continue;
    }
    let holds = "";
    if (f.value !== null) {
      const value = f.value.toLowerCase();
      if (f.person !== undefined) {
        const [who, words] = [p(f.person), p(value)];
        holds =
          f.op === "!="
            ? ` AND (CASE WHEN g.member IS NOT NULL THEN g.member <> ${who} ELSE g.folded <> ${words} END)`
            : ` AND (CASE WHEN g.member IS NOT NULL THEN g.member = ${who} ELSE g.folded = ${words} END)`;
      } else if (f.op === "!=") {
        holds = ` AND g.folded <> ${p(value)}`;
      } else if (f.op) {
        holds = ` AND g.value GLOB ${DAY_GLOB} AND g.value ${f.op} ${p(f.value)}`;
      } else {
        holds = ` AND g.folded = ${p(value)}`;
      }
    }
    where.push(`EXISTS (SELECT 1 FROM tags g WHERE g.space_id = f.space_id AND g.fid = f.id AND g.name = ${p(f.name.toLowerCase())}${holds})`);
  }

  let order: string;
  const dir = ask.sort?.down ? "DESC" : "ASC";
  const by = ask.sort?.by;
  if (by === undefined) order = `${ask.query === "" ? "" : `${named} DESC, `}f.name_key, f.id`;
  else if (by === "name") order = `f.name_key ${dir}, f.id`;
  else if (typeof by === "string") {
    const column = { created: "f.created_at", edited: "f.at", size: "f.size", createdBy: "f.created_by", editedBy: "f.by_id" }[by];
    order = `${column} ${dir}, f.name_key, f.id`;
  } else {
    // Files without the tag last, either way; a choice tag by its values' order.
    const value = `(SELECT g.folded FROM tags g WHERE g.space_id = f.space_id AND g.fid = f.id AND g.name = ${p(by.def.name.toLowerCase())})`;
    const rank = by.def.kind
      ? "0"
      : `coalesce((SELECT j.key FROM json_each(${p(JSON.stringify(by.def.values.map((v) => v.toLowerCase())))}) j WHERE j.value = ${value}), ${p(by.def.values.length)})`;
    order = `${value} IS NULL, ${rank} ${dir}, ${value} ${dir}, f.name_key, f.id`;
  }

  const sql = `WITH RECURSIVE ${tree}
    SELECT f.space_id, f.id, f.folder, f.name, f.name_key, f.ext, f.n, f.version_id, f.size, f.sha256, f.by_id, f.at,
           f.created_by, f.created_at, f.description, f.placed_by, f.placed_at, f.deleted_at, f.deleted_by, f.deleted_with, s.n AS seen,
           (SELECT COUNT(*) FROM drive_comments c INDEXED BY drive_comments_thread
             WHERE c.space_id = f.space_id AND c.file = f.id AND c.id = c.thread AND c.resolved_at IS NULL) AS threads,
           ${TAGS_COL}, ${THUMB_COLS}, st.folded AS folded, COUNT(*) OVER () AS total
      FROM tree CROSS JOIN drive_files f INDEXED BY drive_files_name ON f.space_id = tree.space AND f.folder = tree.id AND f.deleted_at IS NULL
      LEFT JOIN search_text st ON st.space_id = f.space_id AND st.fid = f.id
      LEFT JOIN drive_seen s ON s.member_id = ${p(person)} AND s.space_id = f.space_id AND s.file = f.id
      LEFT JOIN drive_thumbs t ON t.space_id = f.space_id AND t.version = f.version_id
     ${where.length > 0 ? `WHERE ${where.join(" AND ")}` : ""}
     ORDER BY ${order}
     LIMIT ${p(ask.limit)} OFFSET ${p(ask.after)}`;
  const { results } = await db.prepare(sql).bind(...binds).all<FoundRow>();
  const total = results.length > 0 ? Number(results[0].total) : 0;

  // Where each is, in its section: one round trip for every folder named.
  const folders = [...new Map(results.filter((r) => r.folder !== "").map((r) => [`${r.space_id}/${r.folder}`, r])).values()];
  const read = folders.length > 0 ? await db.batch<TrailRow>(folders.map((r) => trailRead(db, { space: r.space_id, name: "" }, r.folder))) : [];
  const trails = new Map(folders.map((r, i) => [`${r.space_id}/${r.folder}`, read[i].results.map(({ id, name }) => ({ id, name }))]));

  const needle = ask.query.toLowerCase();
  const found = results.map(({ folded: _folded, total: _total, ...row }): DriveFoundFile => {
    const inName = needle !== "" && row.name.toLowerCase().includes(needle);
    const line = needle === "" ? null : (row.description.split("\n").find((l) => l.toLowerCase().includes(needle))?.trim().slice(0, 200) ?? null);
    return { row, trail: trails.get(`${row.space_id}/${row.folder}`) ?? [], inName, line };
  });
  return { found, more: Math.max(0, total - ask.after - results.length) };
}

/** A filter as a caller is told it was read: without the span a day of
 *  Created or Edited was compared with. */
export const saidFilter = ({ span: _span, ...f }: TagFilter): TagFilter => f;

/* ---------- The routes of their own ---------- */

/** A file the search found, as a device or a browser is answered it. */
export const foundOf = (f: DriveFoundFile, caller: DriveCaller): DriveFound => ({
  ...toFile(f.row, caller),
  trail: f.trail,
  ...(f.inName ? { inName: true as const } : {}),
  ...(f.line !== null ? { line: f.line } : {}),
});

/** A request's filters (`key`), as the list spells them, ready to ask. */
export async function askFor(env: Env, auth: Auth, params: URLSearchParams, key: "where" | "tag", list: readonly TagDef[]): Promise<DriveAsk | Refusal> {
  const asked = filtersOf(params, key);
  if (asked instanceof Refusal) return asked;
  const listed = listedFilters(asked, [...list], todayOf(params));
  if (listed instanceof Refusal) return listed;
  // Whom each names found, each day of Created or Edited spanned where the caller is.
  const ready = listed.length > 0 ? await readyFilters(env, auth, params, listed, list) : listed;
  return driveAskOf(params, ready, list);
}

/**
 * `GET /api/drive/search`: Drive files of every section the person opens,
 * or of `in` — `<space>[:<folder>]`, behind the gate as every Drive route
 * is (`open`) — and everything beneath it. D1 alone, never `202`.
 */
export async function getDriveSearch(env: Env, auth: Auth, url: URL, open: (space: string) => Promise<DriveSection | null>): Promise<Response | Refusal> {
  const list = await readTagList(env);
  const ask = await askFor(env, auth, url.searchParams, "where", list);
  if (ask instanceof Refusal) return ask;
  const raw = url.searchParams.get("in");
  const db = await dbOf(env);
  let scope: DriveScope;
  if (raw !== null) {
    const colon = raw.indexOf(":");
    const [space, folder] = colon < 0 ? [raw, ""] : [raw.slice(0, colon), raw.slice(colon + 1)];
    if (folder !== "" && !DRIVE_FOLDER_ID_RE.test(folder)) return notFound();
    const section = await open(space);
    if (!section) return notFound();
    if (folder !== "" && !(await trailOf(db, section, folder))) return notFound();
    scope = { space: section.space, folder, deep: true };
  } else {
    if (!asksSomething(ask)) return new Refusal(400, "Say what to search for.");
    scope = { roots: [""], member: auth.memberId };
  }
  const page = await searchDrive(db, scope, ask, auth.memberId);
  const caller: DriveCaller = { id: auth.memberId, person: auth.memberId, tags: list };
  return json({ files: page.found.map((f) => foundOf(f, caller)), more: page.more, where: ask.filters.map(saidFilter) } satisfies DriveSearchAnswer);
}

/** `POST /api/drive/tags/rename`: a person's, once the app has rewritten
 *  the notes (`renameTag`). */
export async function postTagRename(env: Env, request: Request): Promise<Response | Refusal> {
  const body = await readJsonObject(request);
  if (!body) return new Refusal(400, "invalid json body");
  const wrong = await renameTag(await dbOf(env), body);
  return wrong ?? new Response(null, { status: 204 });
}
