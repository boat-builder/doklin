// Publishing, whoever asks for it.
//
// Publishing is what it is on a Mac: a page of the section's, keyed by its
// slug (files.ts). Nothing is uploaded and nothing is
// rendered ahead of time — the page is drawn from the synced files when
// somebody asks for it — so an address answers the moment the entry lands.
// Only a document is published: a page shows one document, and a folder is
// never a page.
//
// The rules an entry keeps are the engine's (`queue_publish` and
// `fold_public`, engine/src/cloud/unit.rs): one page per document, a slug
// that is free or already its own, the first publisher's name and date kept
// when a page is republished. A document's page belongs to its markdown file.
//
// An agent's routes (agentPages.ts) and a person's in a browser
// (webPages.ts) both publish through here.

import { Refusal, type Tx } from "./commit";
import { Index, locate, nameOf, pathProblem, type Entry } from "./documents";
import { RESERVED_SLUGS, SLUG_RE } from "./layout";
import type { PublicEntry } from "./manifest";

/** The alphabet a random slug is drawn from — no look-alikes, as the engine's
 *  is (`SLUG_ALPHABET`, engine/src/cloud/manifest.rs). */
const SLUG_ALPHABET = "abcdefghjkmnpqrstuvwxyz23456789";
const RANDOM_SLUG_LEN = 8;

function randomSlug(): string {
  const buf = new Uint8Array(RANDOM_SLUG_LEN);
  crypto.getRandomValues(buf);
  return [...buf].map((b) => SLUG_ALPHABET[b % SLUG_ALPHABET.length]).join("");
}

/** The document a page shows: its markdown file, and its name. */
export type Found = { entry: Entry; name: string };

/** The address of the page `map` already has of what `found` names. */
export const pageOf = (map: Readonly<Record<string, PublicEntry>>, found: Found): string | undefined =>
  Object.keys(map).find((slug) => map[slug].file === found.entry.fid);

/** A title or a description as an entry keeps one, or undefined for none. */
export const cleanText = (raw: unknown, max: number): string | undefined => {
  const text = typeof raw === "string" ? raw.trim().slice(0, max) : "";
  return text === "" ? undefined : text;
};

/** Why `slug` cannot be an address, or null. */
export const slugProblem = (slug: string): string | null =>
  SLUG_RE.test(slug) && !RESERVED_SLUGS.has(slug)
    ? null
    : "an address is 3 to 64 characters — lowercase letters, digits and dashes, starting with a letter or a digit — and not a word Doklin keeps";

/** What a folder is told when it is named to publish or to stop. */
export const FOLDER_SENTENCE = (path: string): string =>
  `"${path}" is a folder, and only a document has a page — publish or stop the documents in it one at a time`;

/**
 * The document a path names, to publish or to stop. A path is a document's
 * name, so nothing but a document is found; a folder, or a path that ends in
 * a slash, is told that it has no page.
 */
export async function pageTarget(index: Index, raw: string): Promise<Found | Refusal> {
  const path = raw.replace(/^\/+|\/+$/g, "");
  const problem = pathProblem(path);
  if (problem) return new Refusal(400, problem);
  if (!raw.endsWith("/")) {
    const at = await locate(index, path);
    if (at instanceof Refusal) return at;
    if (at.doc.md) return { entry: at.doc.md, name: at.doc.stem };
  }
  if (raw.endsWith("/") || (await index.isFolder(path))) return new Refusal(400, FOLDER_SENTENCE(path));
  return new Refusal(404, `there is no document at "${path}" to publish`);
}

/** Put a page of a document among the section's pages: a new one, or the
 *  one it has, at another address or with another title. */
export async function publish(
  tx: Tx,
  found: Found,
  ask: { wanted: string; title?: string; desc?: string },
  origin: string,
): Promise<(Record<string, unknown> & { slug: string; created: boolean }) | Refusal> {
  const map = await tx.pages();
  const existing = pageOf(map, found);
  if (ask.wanted && map[ask.wanted] && ask.wanted !== existing) {
    const other = (await tx.file(map[ask.wanted].file))?.path;
    return new Refusal(409, `"${ask.wanted}" is already the address of ${other ? nameOf(other).stem : "another page"}`, { code: "slug_taken" });
  }
  let slug = ask.wanted || existing;
  while (!slug) {
    const candidate = randomSlug();
    if (!map[candidate] && !RESERVED_SLUGS.has(candidate)) slug = candidate;
  }

  const prev = existing ? map[existing] : undefined;
  const next: PublicEntry = {
    file: found.entry.fid,
    ...((ask.title ?? prev?.title) ? { title: ask.title ?? prev?.title } : {}),
    ...((ask.desc ?? prev?.desc) ? { desc: ask.desc ?? prev?.desc } : {}),
    ...(prev?.root ? { root: true } : {}),
    // Who published it first, and when, stay: republishing renames or
    // retitles a page, it does not take it over.
    by: prev?.by ?? tx.by,
    at: prev?.at ?? tx.now,
  };
  if (!prev || existing !== slug || JSON.stringify(prev) !== JSON.stringify(next)) {
    if (existing && existing !== slug) delete map[existing];
    map[slug] = next;
    tx.touch();
  }
  return { slug, url: `${origin}/${slug}`, path: found.name, created: !prev };
}
