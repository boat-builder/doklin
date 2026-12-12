// Every public address on the domain — an owner's to see, and to take down.
//
// A page is published from the section its file is in, and to anybody
// outside that section the section does not exist. A public page is not
// private, though: its address answers the whole internet. So an owner is
// told what the internet is told — the address, the page's title, who
// published it and when — and nothing more: not which section it is in, not
// the file's path.
//
// Taking a page down edits that section's public map the way one of its own
// people would (commit.ts), so their Macs hear of it as any other change.

import { spaceAt } from "./addresses";
import { commit, Refusal } from "./commit";
import type { Env } from "./env";
import { listDirectory } from "./members";
import { withDb } from "./schema";
import { sharedEnv, spaceStore } from "./spaces";
import { basename } from "./workspace";

export type EveryPage = {
  slug: string;
  title: string;
  /** Who published it, as a name; "" when nobody signed it. */
  by: string;
  at: number;
  /** In the shared workspace, where everyone here can open its file. */
  shared: boolean;
};

const DOC_EXT_RE = /\.(md|markdown|mdown|mkd|html)$/i;

/**
 * Every page the domain serves, each with the title it goes by: its
 * publisher's, else its document's name. A deleted share's pages answer
 * nowhere, so they are not listed. Null when the database cannot say.
 */
export async function listEveryPage(env: Env): Promise<{ pages: EveryPage[] } | null> {
  const shared = sharedEnv(env);
  const rows = await withDb(shared, async (db) => {
    const { results } = await db
      .prepare(
        `SELECT p.slug, p.space_id, p.title, p.by_id, p.at, f.path
           FROM pages p
           LEFT JOIN spaces s ON s.id = p.space_id
           JOIN files f ON f.space_id = p.space_id AND f.fid = p.fid AND f.gone = 0
          WHERE p.space_id = '' OR s.deleted_at IS NULL`,
      )
      .all<{ slug: string; space_id: string; title: string | null; by_id: string; at: number; path: string }>();
    return results;
  });
  if (rows === null) return null;
  const names = new Map((await listDirectory(shared))?.map((p) => [p.id, p.name]) ?? []);
  const pages: EveryPage[] = rows.map((r) => ({
    slug: r.slug,
    title: r.title?.trim() || basename(r.path).replace(DOC_EXT_RE, ""),
    by: r.by_id ? (names.get(r.by_id) ?? r.by_id) : "",
    at: Number(r.at),
    shared: r.space_id === "",
  }));
  pages.sort((a, b) => a.slug.localeCompare(b.slug));
  return { pages };
}

/**
 * Stop serving the page at `slug`, whichever section published it. A refusal
 * when nothing is published there.
 */
export async function takeDownPage(env: Env, by: string, slug: string): Promise<true | Refusal> {
  const shared = sharedEnv(env);
  const holder = await spaceAt(shared, slug);
  const target = holder ? spaceStore(shared, holder) : shared;
  const done = await commit(target, by, async (tx) => {
    const map = await tx.pages();
    if (!map[slug]) return new Refusal(404, `nothing is published at "${slug}"`);
    delete map[slug];
    tx.touch();
    return true as const;
  });
  return done instanceof Refusal ? done : true;
}
