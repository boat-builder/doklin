// What a private library and something shared are called where a path names
// them: in an agent's path (agentPlace.ts), a webhook's (webhookSight.ts) and
// the path an app's Drive copies (`drivePlaces`, driveShares.ts), which are
// one name.
//
// A share is called what a Mac calls it (`candidates`,
// engine/src/cloud/space.rs — change both): its name; its name and its
// owner's when that name is taken where it sits; then a number. A private
// library is nobody's, so the second of one name gets the number.

import { MAX_ITEM_NAME_LEN, RESERVED_TOPS } from "./layout";
import type { DriveShare, Space } from "./wire";

/** A name a file on a Mac can carry (`item_name`, engine/src/cloud/space.rs —
 *  change both). */
export function fileName(name: string): string {
  const cleaned = name
    .replace(/[/:\0\\]/g, "-")
    .trim()
    .replace(/^\.+|\.+$/g, "");
  return cleaned === "" ? "Untitled" : [...cleaned].slice(0, MAX_ITEM_NAME_LEN).join("");
}

/** What is already called something in one folder: its folders, and its
 *  documents by their names without an extension. Lower-cased. */
export type Taken = { folders: Set<string>; documents: Set<string> };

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

/** The private libraries somebody is in, in the order they were made: the
 *  folder each is at, beside the fixed three. */
export const libraryNames = (libraries: readonly Pick<Space, "id" | "name">[]): Map<string, string> =>
  shownNames(
    libraries.map((l) => ({ id: l.id, kind: "team", name: l.name, owner: "" })),
    { folders: new Set(RESERVED_TOPS), documents: new Set() },
    () => "",
  );

/** The Drive shares at the top of somebody's Shared with me, in the order
 *  they were made, a file's among the folders'. The people's names (`people`,
 *  by id) are read only where an owner's is needed: a name taken twice. */
export async function driveShareNames(
  shares: readonly Pick<DriveShare, "id" | "name" | "owner">[],
  people: () => Promise<ReadonlyMap<string, string>>,
): Promise<Map<string, string>> {
  const named = (owners: ReadonlyMap<string, string>): Map<string, string> =>
    shownNames(
      shares.map((s) => ({ id: s.id, kind: "folder", name: s.name, owner: s.owner })),
      { folders: new Set(), documents: new Set() },
      (id) => owners.get(id) ?? "",
    );
  const plain = named(new Map());
  return shares.every((s) => plain.get(s.id)?.toLowerCase() === fileName(s.name).toLowerCase()) ? plain : named(await people());
}
