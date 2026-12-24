// What an agent's person can open, and what they call it, read in one trip
// to the database: for the calls an agent is made (webhooks.ts), where a
// note is named as its person names it, and a folder it is called about may
// hold a section beneath its own.
//
// The names are the ones an agent types (`Places`, agentPlace.ts), but for
// one thing: a share that has a file's name beside it is a number later
// there, which takes a read of every folder a share sits in. A call names a
// note by its link, which has no such doubt; its path is for reading.

import { shownNames, type Taken } from "./agentPlace";
import { LIBRARY_FOLDER, MY_FILES_FOLDER, RESERVED_TOPS, SHARED_FOLDER } from "./layout";
import { shownPath, type At } from "./mount";
import { OPEN_CTE, SPACES_SQL, isDocSpace, toSpace, type SpaceRow } from "./spaces";
import type { Space } from "./wire";
import { isHtmlPath, stemOf } from "./workspace";

/** Somewhere in the workspace: a section ("" Library), and a path in it. */
export type Spot = { space: string; path: string };

/** A section as its person sees it: where it is, and, for a share in a
 *  section they can open, where it is in that one. */
type Seen = { space: Space; at: At; inside?: { space: string; at: At } };

const none = (): Taken => ({ folders: new Set(), documents: new Set() });
const joined = (dir: string, name: string): string => [dir, name].filter((part) => part !== "").join("/");

export class Sight {
  private constructor(private readonly seen: ReadonlyMap<string, Seen>) {}

  /** What `member` can open now: one query. */
  static async of(db: D1Database, member: string): Promise<Sight> {
    const [spaces, mounts, people] = await db.batch<Record<string, unknown>>([
      db.prepare(SPACES_SQL).bind(member),
      db.prepare(`WITH RECURSIVE ${OPEN_CTE} SELECT m.space_id, m.id, m.dir FROM mounts m WHERE m.id IN (SELECT id FROM open)`).bind(member),
      db.prepare("SELECT id, name FROM members"),
    ]);
    const names = new Map(people.results.map((p) => [String(p.id), String(p.name)]));
    const dirs = new Map(mounts.results.map((m) => [`${String(m.space_id)} ${String(m.id)}`, String(m.dir)]));
    const open = (spaces.results as SpaceRow[]).map(toSpace).filter(isDocSpace).filter((s) => s.deletedAt === undefined);
    const seen = new Map<string, Seen>();
    const teams = open.filter((s) => s.kind === "team");
    const called = shownNames(teams, { folders: new Set(RESERVED_TOPS), documents: new Set() }, () => "");
    for (const s of open) {
      if (s.kind === "private") seen.set(s.id, { space: s, at: { mount: MY_FILES_FOLDER } });
      if (s.kind === "team") seen.set(s.id, { space: s, at: { mount: called.get(s.id) ?? s.name } });
    }
    // Shares, by the folder each is in: its section's, or `Shared with me`.
    const shares = open.filter((s) => s.kind === "folder" || s.kind === "document");
    const placed = (parent: string | null, mount: string): void => {
      const byDir = new Map<string, Space[]>();
      for (const s of shares) {
        if (s.parent !== parent) continue;
        const dir = parent === null ? "" : (dirs.get(`${parent} ${s.id}`) ?? "");
        byDir.set(dir, [...(byDir.get(dir) ?? []), s]);
      }
      for (const [dir, group] of byDir) {
        const shown = shownNames(group, none(), (id) => names.get(id) ?? "");
        for (const s of group) {
          const name = shown.get(s.id) ?? s.name;
          const at = (within: string): At => (s.kind === "document" ? { mount: within, named: { stored: s.name, shown: name } } : { mount: joined(within, name) });
          const here = at(joined(mount, dir));
          seen.set(s.id, { space: s, at: here, ...(parent === null ? {} : { inside: { space: parent, at: at(dir) } }) });
          if (s.kind === "folder") placed(s.id, here.mount);
        }
      }
    };
    for (const s of [...seen.values()]) placed(s.space.id, s.at.mount);
    placed(null, SHARED_FOLDER);
    return new Sight(seen);
  }

  /** Whether they can open the section. */
  opens(space: string): boolean {
    return space === "" || this.seen.has(space);
  }

  /** A note's path as they name it, without its extension. */
  named(spot: Spot): string {
    const at: At = spot.space === "" ? { mount: LIBRARY_FOLDER } : (this.seen.get(spot.space)?.at ?? { mount: "" });
    const path = shownPath(at, spot.path);
    return isHtmlPath(path) ? path.slice(0, -".html".length) : stemOf(path);
  }

  /** A folder's path as they name it: the section's own, for "". */
  folder(space: string, dir: string): string {
    return shownPath(space === "" ? { mount: LIBRARY_FOLDER } : (this.seen.get(space)?.at ?? { mount: "" }), dir);
  }

  /** A spot as each section that holds it names it: its own, then the ones
   *  that one sits in, for as far as they can open them. */
  along(spot: Spot): Spot[] {
    const out: Spot[] = [];
    let at: Spot | null = this.opens(spot.space) ? spot : null;
    while (at) {
      out.push(at);
      const inside = this.seen.get(at.space)?.inside;
      at = inside ? { space: inside.space, path: shownPath(inside.at, at.path) } : null;
    }
    return out;
  }

  /** Who can read what is in the section, as a sentence. */
  readers(space: string, workspace: string): string {
    if (space === "") return `Everyone in ${workspace} can read the thread.`;
    const seen = this.seen.get(space)?.space;
    const people = new Set([...(seen?.members ?? []), ...(seen?.above ?? [])]).size;
    return people > 1 ? `${people} people can read the thread, your person among them.` : "Only your person can read the thread.";
  }
}
