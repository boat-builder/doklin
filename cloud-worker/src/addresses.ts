// Public addresses, across sections.
//
// An address is one section's by its row in `pages` (files.ts): the slug is
// the key, so of two sections asking for one address exactly one holds it —
// the other's change fails, and is told the address is taken (commit.ts).
// The same row is how the renderer finds a page that is not Library's
// (public.ts).

import type { Env } from "./env";
import { withDb } from "./schema";

/** The space — never the shared workspace — whose page answers at `slug`.
 *  A deleted share keeps its addresses, for the day it is restored, and
 *  answers at none of them. */
export async function spaceAt(env: Env, slug: string): Promise<string | null> {
  const id = await withDb(env, (db) =>
    db
      .prepare(
        `SELECT p.space_id FROM pages p JOIN spaces s ON s.id = p.space_id
          WHERE p.slug = ? AND s.deleted_at IS NULL`,
      )
      .bind(slug)
      .first<string>("space_id"),
  );
  return id ?? null;
}

/** Every space — never the shared workspace — that holds an address. Null
 *  when the database cannot say. */
export async function spacesWithPages(env: Env): Promise<Set<string> | null> {
  return withDb(env, async (db) => {
    const { results } = await db.prepare("SELECT DISTINCT space_id FROM pages WHERE space_id <> ''").all<{ space_id: string }>();
    return new Set(results.map((r) => r.space_id));
  });
}
