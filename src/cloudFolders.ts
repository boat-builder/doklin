// Folders of a workspace, as the Cloud window has them chosen: where the
// notes of an integration go (CloudIntegrations.tsx), and what an agent is
// called about (CloudWebhook.tsx). The domain knows a folder by the section
// it is in and its path there; a person by where it is on this device, and
// by who can open it. Pure, so it is tested without a page
// (verify-harness/integrations.test.mjs). The iPhone's screens go by the
// same rules (`IntegrationFolders`,
// ios/DoklinKit/Sources/DoklinKit/Models/Integrations.swift): change both.

import { LIBRARY_DIR, MY_FILES_DIR, SHARED_DIR, audienceLine, placeOf, type CloudStatus } from "./cloud";

type Sections = Pick<CloudStatus, "spaces">;

/** Where a folder is here, workspace-relative, from the section it is in
 *  ("" Library) and its path there. Null while that section is not on this
 *  device. */
export function pathOfFolder(cloud: Sections, folder: { space: string; dir: string }): string | null {
  const top = folder.space === "" ? LIBRARY_DIR : cloud.spaces.find((s) => s.id === folder.space)?.path;
  if (!top) return null;
  return folder.dir === "" ? top : `${top}/${folder.dir}`;
}

/** Who can open the folder at `path`: a shared document of the same name
 *  beside it is no section a folder is in. */
const placeOfFolder = (cloud: Sections, path: string) => placeOf({ spaces: cloud.spaces.filter((s) => s.kind !== "document") }, path);

/** The section and the path in it of the folder at `path`, which nobody need
 *  have made. Null for one in no section. */
export function folderAt(cloud: Sections, path: string): { space: string; dir: string } | null {
  const place = placeOfFolder(cloud, path);
  if (place.kind === "nowhere") return null;
  const [space, top] = place.kind === "library" ? ["", LIBRARY_DIR] : [place.space.id, place.space.path];
  return { space, dir: path.slice(top.length + 1) };
}

/** A folder in words: "Library / Sales / Calls". */
export const folderWords = (path: string): string => path.split("/").join(" / ");

/** "Everyone in Acme", "Only you", "You and 2 others". */
export const whoOpens = (cloud: CloudStatus, path: string): string => audienceLine(cloud, placeOfFolder(cloud, path));

/** A private library's folders wear its lock, as in the sidebar. */
export const folderIcon = (cloud: Sections, path: string): "folder" | "lock" => (placeOfFolder(cloud, path).kind === "team" ? "lock" : "folder");

export type FolderChoice = {
  /** Workspace-relative. */
  path: string;
  /** Nobody made it yet: the first note does. */
  fresh: boolean;
};

/** The folder offered first: `name` in My files, which only its person
 *  opens. */
export const offeredFolder = (cloud: Sections, name: string): string =>
  `${cloud.spaces.find((s) => s.kind === "private" && s.path !== "")?.path ?? LIBRARY_DIR}/${name}`;

const same = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();

/** What was typed, as a folder's path: under the section it starts with, or
 *  in My files. Null when it names no folder. */
function typedFolder(cloud: Sections, typed: string): string | null {
  const parts = typed.split("/").map((part) => part.trim()).filter((part) => part !== "");
  if (parts.length === 0) return null;
  const tops = [LIBRARY_DIR, MY_FILES_DIR, SHARED_DIR, ...cloud.spaces.filter((s) => s.kind === "team" && s.path !== "").map((s) => s.path)];
  const top = tops.find((t) => same(t, parts[0]));
  return top ? [top, ...parts.slice(1)].join("/") : offeredFolder(cloud, parts.join("/"));
}

/**
 * The folders to choose from, of the workspace's `folders`
 * (workspace-relative, in the tree's order). With nothing typed: the one
 * offered, whether it is there or not, then the others called `name`, then
 * the rest. Else those whose path holds what was typed, and last what was
 * typed as a new folder, unless there is one. `name` null: only a folder
 * that is there can be chosen, and none is offered first.
 */
export function folderChoices(cloud: Sections, folders: string[], name: string | null, typed: string): FolderChoice[] {
  const there = folders.filter((path) => folderAt(cloud, path) !== null);
  const existing = (path: string): string | undefined => there.find((f) => same(f, path));
  const wanted = typed.trim();
  if (wanted === "") {
    if (name === null) return there.map((path) => ({ path, fresh: false }));
    const offered = offeredFolder(cloud, name);
    const first = existing(offered) ?? offered;
    const rest = there.filter((path) => path !== first);
    const named = (path: string) => same(path.slice(path.lastIndexOf("/") + 1), name);
    return [
      { path: first, fresh: existing(offered) === undefined },
      ...[...rest.filter(named), ...rest.filter((path) => !named(path))].map((path) => ({ path, fresh: false })),
    ];
  }
  const plain = wanted.toLowerCase().replace(/\s*\/\s*/g, "/");
  const found = there.filter((path) => path.toLowerCase().includes(plain)).map((path) => ({ path, fresh: false }));
  const made = name === null ? null : typedFolder(cloud, wanted);
  return made === null || existing(made) !== undefined || folderAt(cloud, made) === null ? found : [...found, { path: made, fresh: true }];
}
