// Where an agent's path is.
//
// A personal agent sees what its person sees, under the names on that
// person's disk, and every path it types starts with one of these folders:
//
//   Library/…           everyone in the workspace
//   My files/…          its person's own
//   <a library's name>/…  a private library its person is in: only its people
//   Shared with me/…    what others shared with its person, each under its own name
//
// A workspace agent is nobody's, and has only the first and the third: the
// private libraries it is on itself. It has no My files and nothing is
// shared with it, so a path under either is refused with a sentence saying
// so — never answered from somebody else's.
//
// A path is literal. Nothing but its segments says where it is, and no
// setting changes what a path means. A path that starts with none of them
// is in no section, and is refused with a sentence that says which to use:
// nothing reaches everyone by being left unsaid. A first folder is matched
// against the three fixed names before any private library's, and no
// private library carries one of those (`RESERVED_TOPS`, layout.ts). The
// workspace itself (`""`) is the sections side by side, a place to list and
// search and nothing else, and so is `Shared with me`.
//
// Sections are a tree (spaces.ts): something shared is a section of its own,
// and sits where its item is. For somebody who can open the section it sits
// in, that is inside My files, a private library or another shared folder —
// `My files/Work/Plans` — in the folder the parent section's file list says
// (`mounts`). For somebody it is shared with, who cannot open that folder,
// it is at the top of `Shared with me`. So a path is answered in the deepest
// section that holds it: `My files/Work/Plan` reaches a shared document
// where it sits, with that section's part of the bucket and its file list
// mounted there (mount.ts).
//
// Whether the agent's person can open a section is asked on every request, of
// the rows their own token is asked of: something shared with them, taken
// back, their removal from the workspace — the agent follows by its next
// command. What they cannot open answers what nothing answers. A workspace
// agent is asked as itself, the same way: taken off a library, it stops
// seeing it by its next command.
//
// A share is called what a Mac calls it (`candidates`,
// engine/src/cloud/space.rs — change both): its name; its name and its
// owner's when that name is taken where it sits; then a number. A private
// library is nobody's, so the second of one name gets the number. A Mac
// gives the names out in the order shares reach it and the worker in the
// order they were made, so of two with one name a Mac may have the other one
// first — `doklin ls "Shared with me"` says what each is called here, and
// `doklin ls` what each private library is.

import type { Auth } from "./auth";
import { Refusal } from "./commit";
import type { Env } from "./env";
import { byName, pathProblem } from "./documents";
import { LIBRARY_FOLDER, MAX_ITEM_NAME_LEN, MY_FILES_FOLDER, RESERVED_TOPS, SHARED_FOLDER } from "./layout";
import type { FileList } from "./files";
import { listDirectory } from "./members";
import { splitName } from "./mount";
import { withDb } from "./schema";
import { ensurePrivate, listOpenSpaces, sharedEnv, spaceEnv, type Where } from "./spaces";
import { sharedWith } from "./driveShares";
import { readTagList } from "./tagList";
import type { DriveShare, Space } from "./wire";
import { dbOf, isHtmlPath, isMarkdownPath, openWorkspace, type Workspace } from "./workspace";

/** Where a share's item is, as its person names paths. */
export type Shared = {
  space: Space;
  /** The section it sits in, when its person can open that; null for one at
   *  the top of `Shared with me`. */
  parent: Section | null;
  /** The folder its item is in: `My files/Work`, or `Shared with me`. */
  dir: string;
  /** The name its item goes by there. */
  shown: string;
};

/** A section, and which kind it is: `shared` is Library, `team` a private
 *  library. `mount` is the folder its paths are under, as its person names
 *  them: `Library`, `My files`, a private library's `Founders`, a shared
 *  folder's own `My files/Work/Plans`, and for a shared document the folder
 *  it is in. */
export type Section = Where & {
  kind: "shared" | "private" | "team" | "folder" | "document";
  /** For something shared. */
  share?: Shared;
  /** For a private library: its people, by member id. */
  people?: readonly string[];
};

/** A section's line in the workspace's own listing: the folder every path in
 *  it starts with, and who can open it. `library` is everyone's, `private`
 *  the agent's person's alone, `team` a private library — `people` names who
 *  is in it — and `shared` the folder of what others shared with the person. */
export type SectionRow = { path: string; kind: "library" | "private" | "team" | "shared"; people?: string[] };

/** The path of a share's item: a folder, or a document without its extension. */
export const itemPath = (s: Shared): string => `${s.dir}/${s.shown}`;

const same = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();
const under = (path: string, dir: string): boolean => path.toLowerCase().startsWith(`${dir.toLowerCase()}/`);

/** Whether a section's own files could be at or under `dir`. */
export const reaches = (s: Section, dir: string): boolean =>
  s.share && s.kind === "document"
    ? same(s.share.dir, dir) || under(s.share.dir, dir)
    : same(s.mount, dir) || under(s.mount, dir);

/** A name a file on a Mac can carry (`item_name`, engine/src/cloud/space.rs —
 *  change both). */
function fileName(name: string): string {
  const cleaned = name
    .replace(/[/:\0\\]/g, "-")
    .trim()
    .replace(/^\.+|\.+$/g, "");
  return cleaned === "" ? "Untitled" : [...cleaned].slice(0, MAX_ITEM_NAME_LEN).join("");
}

/** What is already called something in one folder: its folders, and its
 *  documents by their names without an extension. Lower-cased. */
export type Taken = { folders: Set<string>; documents: Set<string> };

/** What a section's own files take in the folder `dir` of it ("" its top),
 *  of the names that start the way one of `names` does — the only names a
 *  share called one of them is ever held against (`shownNames`). A
 *  document's name is taken by its markdown or its html, never by a sidecar
 *  or a board's `boards.json` (`name_taken`, engine/src/cloud/space.rs —
 *  change both). */
export async function takenIn(list: FileList, dir: string, names: readonly string[]): Promise<Taken> {
  const taken: Taken = { folders: new Set(), documents: new Set() };
  const prefix = dir === "" ? "" : `${dir.toLowerCase()}/`;
  const starts = [...new Set(names.map((n) => `${prefix}${fileName(n).toLowerCase()}`))];
  for (const start of starts) {
    for (const f of await list.prefixed(start)) {
      const rest = f.path.toLowerCase().slice(prefix.length);
      const slash = rest.indexOf("/");
      if (slash >= 0) taken.folders.add(rest.slice(0, slash));
      else if (isMarkdownPath(rest) || isHtmlPath(rest)) taken.documents.add(splitName(rest)[0]);
    }
  }
  return taken;
}

/**
 * The name each share goes by in one folder, given in the order they were
 * made: a folder among the folders there, a document among the documents.
 */
export function shownNames(
  shares: readonly Pick<Space, "id" | "kind" | "name" | "owner">[],
  taken: Taken,
  ownerName: (id: string) => string,
): Map<string, string> {
  const names = new Map<string, string>();
  for (const s of shares) {
    const among = s.kind === "document" ? taken.documents : taken.folders;
    const base = fileName(s.name);
    const owner = ownerName(s.owner);
    const tries = [base, ...(owner ? [`${base} (${fileName(owner)})`] : [])];
    let name = tries.find((t) => !among.has(t.toLowerCase()));
    for (let n = 2; name === undefined; n += 1) {
      if (!among.has(`${base} ${n}`.toLowerCase())) name = `${base} ${n}`;
    }
    among.add(name.toLowerCase());
    names.set(s.id, name);
  }
  return names;
}

const noDatabase = (): Refusal => new Refusal(503, "this domain's database is not answering — try again in a moment");

/** The folders a path can start with, as a sentence's list of choices:
 *  `inside` is what follows each, `teams` the private libraries by the names
 *  they go by, and `shared` what the last one holds — null for a workspace
 *  agent, which has only Library and its libraries. */
const choices = (inside: string, teams: readonly string[], shared: string | null): string => {
  const library = `${LIBRARY_FOLDER}/${inside} (everyone)`;
  const libraries = teams.map((name) => `"${name}/${inside}" (a private library: only its people)`);
  const all =
    shared === null
      ? [library, ...libraries]
      : [library, `"${MY_FILES_FOLDER}/${inside}" (only your person)`, ...libraries, `"${SHARED_FOLDER}/<name>/…" (${shared})`];
  return all.length === 1 ? all[0] : `${all.slice(0, -1).join(", ")} or ${all.at(-1)}`;
};

/** What a workspace agent is told of a path under My files or Shared with me. */
const NOT_HERE = (mine: boolean): string =>
  `${mine ? `A workspace agent has no ${MY_FILES_FOLDER}` : "Nothing is shared with a workspace agent"}: it works in ${LIBRARY_FOLDER} and the private libraries it was added to — \`doklin ls\` lists them.`;

/** What the folders of an older Doklin are called now. */
const RENAMED: Record<string, string> = {
  private: `Private is called "${MY_FILES_FOLDER}" now — use "${MY_FILES_FOLDER}/…".`,
  restricted: `There is no Restricted any more: what is shared stays where it was shared from — under "${MY_FILES_FOLDER}/…" for its owner, and under "${SHARED_FOLDER}/…" for the people it is shared with.`,
};

/** Every section one agent can see, read at most once a request. */
export class Places {
  private readonly shared: Section;
  private listed: Promise<Section[] | null> | undefined;
  private rows: Promise<Space[] | null> | undefined;
  private names: Promise<Map<string, string>> | undefined;
  private tops: Promise<Section[] | null> | undefined;
  private driveTops: Promise<{ share: DriveShare; shown: string }[]> | undefined;
  private readonly opened = new Map<string, Promise<Workspace | null>>();

  constructor(
    env: Env,
    /** The agent's own `Auth`: its `memberId` is its person, or for a
     *  workspace agent its own id. */
    private readonly caller: Auth,
  ) {
    const whole = sharedEnv(env);
    this.shared = { space: "", kind: "shared", mount: LIBRARY_FOLDER, env: whole };
  }

  /** A workspace agent: nobody's, with no My files. */
  private get nobodys(): boolean {
    return this.caller.agent?.workspace === true;
  }

  /** A section's tree, read once a request. */
  open(section: Pick<Where, "space" | "env">): Promise<Workspace | null> {
    let ws = this.opened.get(section.space);
    if (!ws) this.opened.set(section.space, (ws = openWorkspace(section.env)));
    return ws;
  }

  /** The spaces the agent can open, as the database lists them — its
   *  person's own My files among them, made if this is the first anything
   *  asks. A workspace agent has none. */
  private spaces(): Promise<Space[] | null> {
    this.rows ??= (async () => {
      const env = this.shared.env;
      const rows = await listOpenSpaces(env, this.caller);
      if (rows === null) return null;
      if (this.nobodys || rows.some((r) => r.kind === "private")) return rows;
      const mine = await ensurePrivate(env, this.caller);
      return mine === null ? null : [mine, ...rows];
    })();
    return this.rows;
  }

  private ownerName = async (id: string): Promise<string> => {
    this.names ??= listDirectory(this.shared.env).then((all) => new Map((all ?? []).map((p) => [p.id, p.name])));
    return (await this.names).get(id) ?? "";
  };

  /** The private libraries the agent is in, each at the folder it goes by: its
   *  name, and a number after it for the second of one name. Read from the
   *  rows alone. Null when the database cannot say. */
  private teams(): Promise<Section[] | null> {
    this.tops ??= (async () => {
      const rows = await this.spaces();
      if (rows === null) return null;
      const teams = rows.filter((r) => r.kind === "team");
      const names = shownNames(teams, { folders: new Set(RESERVED_TOPS), documents: new Set() }, () => "");
      return teams.map(
        (t): Section => ({
          space: t.id,
          kind: "team",
          mount: names.get(t.id) ?? t.name,
          env: spaceEnv(this.shared.env, t),
          people: t.members,
        }),
      );
    })();
    return this.tops;
  }

  /** Library, then My files (a workspace agent has none), the private
   *  libraries, what is shared from those, then what is shared with the
   *  person — each kind by the folder it is at. Null when the database
   *  cannot say. */
  all(): Promise<Section[] | null> {
    this.listed ??= this.list();
    return this.listed;
  }

  private async list(): Promise<Section[] | null> {
    const env = this.shared.env;
    const rows = await this.spaces();
    if (rows === null) return null;
    const mine = rows.find((r) => r.kind === "private");
    if (!mine && !this.nobodys) return null;
    const own: Section | null = mine ? { space: mine.id, kind: "private", mount: MY_FILES_FOLDER, env: spaceEnv(env, mine) } : null;

    const teams = await this.teams();
    if (teams === null) return null;

    const kids = new Map<string | null, Space[]>();
    for (const r of rows) {
      if (r.kind === "private" || r.kind === "team") continue;
      kids.set(r.parent, [...(kids.get(r.parent) ?? []), r]);
    }
    // The owners' names are read only where one is needed: a name taken twice.
    const owners = new Map<string, string>();
    const named = async (shares: readonly Space[], taken: Taken): Promise<Map<string, string>> => {
      const first = shownNames(shares, { folders: new Set(taken.folders), documents: new Set(taken.documents) }, () => "");
      if (shares.every((s) => same(first.get(s.id) ?? "", fileName(s.name)))) return first;
      for (const s of shares) if (!owners.has(s.owner)) owners.set(s.owner, await this.ownerName(s.owner));
      return shownNames(shares, taken, (id) => owners.get(id) ?? "");
    };
    const section = (space: Space, parent: Section | null, dir: string, shown: string): Section => {
      const share: Shared = { space, parent, dir, shown };
      return space.kind === "document"
        ? { space: space.id, kind: "document", mount: dir, named: { stored: space.name, shown }, env: spaceEnv(env, space), share }
        : { space: space.id, kind: "folder", mount: `${dir}/${shown}`, env: spaceEnv(env, space), share };
    };

    const shares: Section[] = [];
    // What sits in a section: placed by that section's file list, each folder
    // of it naming its own.
    const place = async (parent: Section): Promise<void> => {
      const inside = kids.get(parent.space);
      if (!inside) return;
      const ws = await this.open(parent);
      const mounts = ws ? await ws.mounts() : {};
      const byDir = new Map<string, Space[]>();
      for (const s of inside) {
        const dir = mounts[s.id]?.dir ?? "";
        byDir.set(dir.toLowerCase(), [...(byDir.get(dir.toLowerCase()) ?? []), s]);
      }
      for (const group of byDir.values()) {
        const dir = mounts[group[0].id]?.dir ?? "";
        const taken = ws ? await takenIn(ws.section, dir, group.map((s) => s.name)) : { folders: new Set<string>(), documents: new Set<string>() };
        const names = await named(group, taken);
        for (const s of group) {
          const made = section(s, parent, dir === "" ? parent.mount : `${parent.mount}/${dir}`, names.get(s.id) ?? s.name);
          shares.push(made);
          if (made.kind === "folder") await place(made);
        }
      }
    };
    if (own) await place(own);
    for (const team of teams) await place(team);
    const tops = kids.get(null) ?? [];
    const names = await named(tops, { folders: new Set(), documents: new Set() });
    for (const s of tops) {
      const made = section(s, null, SHARED_FOLDER, names.get(s.id) ?? s.name);
      shares.push(made);
      if (made.kind === "folder") await place(made);
    }
    const byPath = (a: Section, b: Section): number =>
      byName(itemPath(a.share!), itemPath(b.share!)) || (a.space < b.space ? -1 : 1);
    const mineFirst = (s: Section): number => (under(s.share!.dir, MY_FILES_FOLDER) || same(s.share!.dir, MY_FILES_FOLDER) ? 0 : 1);
    shares.sort((a, b) => mineFirst(a) - mineFirst(b) || byPath(a, b));
    return [this.shared, ...(own ? [own] : []), ...teams, ...shares];
  }

  /** The deepest of `all` that holds `path`. `folder`: the path names a
   *  folder, which a shared document is not. */
  private deepest(all: readonly Section[], path: string, folder: boolean): Section | null {
    const stem = (() => {
      const slash = path.lastIndexOf("/");
      const [name] = splitName(path.slice(slash + 1));
      return `${path.slice(0, slash + 1)}${name}`;
    })();
    let best: Section | null = null;
    for (const s of all) {
      if (s.share && s.kind === "document") {
        // A shared document is the deepest thing there can be at its path.
        if (!folder && (same(itemPath(s.share), stem) || same(itemPath(s.share), path))) return s;
        continue;
      }
      if (!same(s.mount, path) && !under(path, s.mount)) continue;
      if (!best || s.mount.length > best.mount.length) best = s;
    }
    return best;
  }

  /**
   * The section a path is in. Two paths are in none, and say which place
   * they are for the callers that list what is there: "" is the workspace
   * itself, and exactly `Shared with me` the folder that holds what is
   * shared with the person. `folder`: the path names a folder, never a
   * shared document that has its name.
   */
  async at(path: string, folder = false): Promise<Section | "workspace" | "shared" | Refusal> {
    const trimmed = path.replace(/^\/+|\/+$/g, "");
    if (trimmed === "") return "workspace";
    const problem = pathProblem(trimmed);
    if (problem) return new Refusal(400, problem);
    const segs = trimmed.split("/");
    const top = segs[0].toLowerCase();
    if (top === LIBRARY_FOLDER.toLowerCase()) return this.shared;
    if (this.nobodys && (top === MY_FILES_FOLDER.toLowerCase() || top === SHARED_FOLDER.toLowerCase())) {
      return new Refusal(400, NOT_HERE(top === MY_FILES_FOLDER.toLowerCase()));
    }
    if (top === MY_FILES_FOLDER.toLowerCase()) {
      // One read of the rows, and no file list's, when nothing is shared from it: the usual case.
      const rows = await this.spaces();
      if (rows === null) return noDatabase();
      const mine = rows.find((r) => r.kind === "private");
      if (!mine) return noDatabase();
      if (!rows.some((r) => r.parent === mine.id)) {
        return { space: mine.id, kind: "private", mount: MY_FILES_FOLDER, env: spaceEnv(this.shared.env, mine) };
      }
      const all = await this.all();
      if (all === null) return noDatabase();
      return this.deepest(all.filter((s) => s.kind !== "shared"), trimmed, folder) ?? noDatabase();
    }
    if (top !== SHARED_FOLDER.toLowerCase()) {
      const teams = await this.teams();
      if (teams === null) return noDatabase();
      const team = teams.find((t) => same(t.mount, segs[0]));
      if (!team) {
        return new Refusal(
          400,
          RENAMED[top] ??
            `${trimmed} is in no section. Say which: ${choices(trimmed, teams.map((t) => t.mount), this.nobodys ? null : "something shared with them")}.`,
        );
      }
      // The rows alone, again, when nothing is shared from it.
      const rows = await this.spaces();
      if (rows === null) return noDatabase();
      if (!rows.some((r) => r.parent === team.space)) return team;
      const all = await this.all();
      if (all === null) return noDatabase();
      return this.deepest(all.filter((s) => s.kind !== "shared"), trimmed, folder) ?? noDatabase();
    }
    if (segs.length === 1) return "shared";
    const all = await this.all();
    if (all === null) return noDatabase();
    return (
      this.deepest(all.filter((s) => s.share), trimmed, folder) ??
      new Refusal(
        404,
        `nothing called "${segs[1]}" is shared with this agent's person — \`doklin ls "${SHARED_FOLDER}"\` lists what is`,
      )
    );
  }

  /** The person's own My files, from the rows alone. Null for a workspace
   *  agent, which has none, and when the database cannot say. */
  private async mine(): Promise<Section | null> {
    const mine = this.nobodys ? undefined : (await this.spaces())?.find((r) => r.kind === "private");
    return mine ? { space: mine.id, kind: "private", mount: MY_FILES_FOLDER, env: spaceEnv(this.shared.env, mine) } : null;
  }

  /** The Drive shares at the top of the person's Shared with me — what
   *  others shared with them that they open through no section — each by
   *  the name it goes by there, as a Mac names something shared
   *  (`shownNames`). A workspace agent is on none. */
  driveShared(): Promise<{ share: DriveShare; shown: string }[]> {
    this.driveTops ??= (async () => {
      if (this.nobodys) return [];
      const db = await dbOf(this.shared.env);
      // A shared file's row carries its tags, shown by the list.
      const tags = await readTagList(this.shared.env);
      const shares = await sharedWith(db, this.caller, { id: this.caller.agent?.id ?? this.caller.memberId, person: null, tags });
      const asShares = shares.map((s) => ({ id: s.id, kind: "folder" as const, name: s.name, owner: s.owner }));
      const empty = (): Taken => ({ folders: new Set(), documents: new Set() });
      let names = shownNames(asShares, empty(), () => "");
      // The owners' names are read only where one is needed: a name taken twice.
      if (!shares.every((s) => same(names.get(s.id) ?? "", fileName(s.name)))) {
        const owners = new Map<string, string>();
        for (const s of shares) if (!owners.has(s.owner)) owners.set(s.owner, await this.ownerName(s.owner));
        names = shownNames(asShares, empty(), (id) => owners.get(id) ?? "");
      }
      return shares.map((share) => ({ share, shown: names.get(share.id) ?? share.name }));
    })();
    return this.driveTops;
  }

  /** The sections with a Drive: Library, the person's My files and the
   *  private libraries the agent is in. Read from the rows alone: no file
   *  list says where a Drive is. Null when the database cannot say. */
  async drives(): Promise<Section[] | null> {
    const teams = await this.teams();
    if (teams === null) return null;
    const mine = await this.mine();
    if (!mine && !this.nobodys) return null;
    return [this.shared, ...(mine ? [mine] : []), ...teams];
  }

  /**
   * The section whose Drive a path's first folder names. Any other first
   * folder is answered as a document's is (`at`): one in no section is told
   * its choices, and "none" is `Shared with me`, which holds no Drive of its
   * own.
   */
  async driveAt(top: string): Promise<Section | "none" | Refusal> {
    const drives = await this.drives();
    if (drives === null) return noDatabase();
    const named = drives.find((s) => same(s.mount, top));
    if (named) return named;
    const at = await this.at(top, true);
    return at instanceof Refusal ? at : "none";
  }

  /** The section a document or a file is in — never the workspace itself or
   *  `Shared with me`, which hold sections and nothing else. */
  async of(path: string, folder = false): Promise<Section | Refusal> {
    const at = await this.at(path, folder);
    if (at === "workspace") {
      const teams = await this.teams();
      if (teams === null) return noDatabase();
      return new Refusal(
        400,
        `name a document or a folder, starting with where it is: ${choices("…", teams.map((t) => t.mount), this.nobodys ? null : "what others shared with them")}`,
      );
    }
    return at === "shared"
      ? new Refusal(400, `"${SHARED_FOLDER}" holds what others shared and nothing else — name something inside one of them`)
      : at;
  }

  /** The folders every path starts with, for this agent, in the order the
   *  app lists them: Library, the private libraries by name, My files (a
   *  personal agent's alone), and `Shared with me` only once something is.
   *  Null when the database cannot say. */
  async headings(): Promise<string[] | null> {
    const sections = await this.sections(false);
    return sections === null ? null : sections.map((s) => s.path);
  }

  /** The workspace's own listing: each section the person has, in the order
   *  of `headings`, and — unless `named` is false — a private library's
   *  people by name. Null when the database cannot say. */
  async sections(named = true): Promise<SectionRow[] | null> {
    const rows = await this.spaces();
    const teams = await this.teams();
    if (rows === null || teams === null) return null;
    const out: SectionRow[] = [{ path: LIBRARY_FOLDER, kind: "library" }];
    for (const team of [...teams].sort((a, b) => byName(a.mount, b.mount))) {
      if (!named) {
        out.push({ path: team.mount, kind: "team" });
        continue;
      }
      const people = await Promise.all((team.people ?? []).map(this.ownerName));
      out.push({ path: team.mount, kind: "team", people: people.filter(Boolean).sort((a, b) => a.localeCompare(b)) });
    }
    if (!this.nobodys) out.push({ path: MY_FILES_FOLDER, kind: "private" });
    if (rows.some((r) => r.kind !== "private" && r.kind !== "team" && r.parent === null)) out.push({ path: SHARED_FOLDER, kind: "shared" });
    return out;
  }

  /** The agent's own `Auth`, asked as its person or as itself, for a change
   *  whoever can open a section may make (a shared folder's name). */
  get auth(): Auth {
    return this.caller;
  }

  /** The agent's person, as the directory names them — null for a workspace
   *  agent, which has none, and when the database cannot say. */
  async who(): Promise<{ id: string; name: string } | null> {
    if (this.nobodys) return null;
    return withDb(this.shared.env, (db) =>
      db
        .prepare("SELECT id, name FROM members WHERE id = ?1")
        .bind(this.caller.memberId)
        .first<{ id: string; name: string }>(),
    );
  }
}
