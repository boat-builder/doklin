// What a board reads of its folder, and what it writes into the folder's
// notes as it is made: the tag's first value, for each note with none
// (`unvalued`, src/boards.ts), so every card starts in a column of the
// tag's. A folder made a board, or a board grouped by another tag, asks the
// person first (`BoardFill`, src/TagDialogs.tsx).

import { backend, type CardPair, type TreeNode } from "./backend";
import { holdsTags, isBoardsFile, unvalued, type BoardNote } from "./boards";
import type { TagDef } from "./tags";

const DOC_RE = /\.(md|markdown|mdown|mkd|html)$/i;
const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/** Each of a folder's notes' tag pairs, by its lowercased file name. */
export type Pairs = Map<string, CardPair[]>;

/** The documents directly in a folder, by file name: its board's cards. */
export const cardNames = (node: TreeNode | null): string[] =>
  node?.kind === "dir"
    ? node.children
        .filter((c) => c.kind === "file" && c.supported !== false && DOC_RE.test(c.name) && !isBoardsFile(c.name))
        .map((c) => c.name)
    : [];

/** The folder's notes' tags, in one call (`Boards.cards`). */
export const cardPairs = async (dir: string): Promise<Pairs> =>
  new Map(Object.entries(await backend.boards.cards(dir)).map(([name, pairs]) => [name.toLowerCase(), pairs]));

/** `names` as a board grouped by `def` sees them: each with its value for
 *  the tag. */
export const notesBy = (names: string[], pairs: Pairs, def: TagDef): BoardNote[] =>
  names.map((name) => ({
    name,
    value: holdsTags(name) ? (pairs.get(name.toLowerCase())?.find((p) => same(p.name, def.name))?.value ?? null) : null,
  }));

/** The notes in `dir` that a board grouped by `def` gives the tag's first
 *  value. */
export async function unvaluedIn(dir: string, def: TagDef): Promise<string[]> {
  const names = cardNames(await backend.documents.tree(dir));
  if (def.values.length === 0 || !names.some(holdsTags)) return [];
  return unvalued(def, notesBy(names, await cardPairs(dir), def));
}

/**
 * Gives each of `names` in `dir` the first value of `def`, a note at a time,
 * as a tag chip writes it. A note another device holds is left as it is.
 * Resolves to a sentence about the notes still without a value, or null when
 * every one has it. The iPhone says it in the same words
 * (`Workspace.fillFirst`, ios/DoklinKit): change both.
 */
export async function fillFirst(
  dir: string,
  names: string[],
  def: TagDef,
  heldBy: (path: string) => string | null,
  setTag: (path: string, tag: string, value: string) => Promise<string | null>,
): Promise<string | null> {
  const left: string[] = [];
  let why = "";
  for (const name of names) {
    const path = `${dir}/${name}`;
    const failed = heldBy(path) ?? (await setTag(path, def.name, def.values[0]));
    if (failed === null) continue;
    if (left.length === 0) why = failed;
    left.push(name.replace(DOC_RE, ""));
  }
  if (left.length === 0) return null;
  return left.length === 1
    ? `“${left[0]}” still has no ${def.name}. ${why}`
    : `${left.length} notes still have no ${def.name}. “${left[0]}”: ${why}`;
}
