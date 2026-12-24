// A page's link, in a browser: made here, followed here, and read out of
// the page's own address. The link as it is copied and sent is
// src/pageLink.ts's. The link page (site/public/open.html) sends a browser
// here with what the link carries after its `#`:
//
//   /app#w=<workspace>&s=<space>&f=<file>[&v=<version>]
//
// A link is resolved in the file lists already held, so following one asks
// the worker nothing, and like every link it is an address, never access:
// what opens a page is being in its section.
//
// A Drive file's link (its `f` starts `d-`) names no page: it is handed to
// the app as a link to follow (`DriveLinkShow`), which the app opens in the
// Drive, as the Mac's is (src-tauri/src/links.rs).

import type { Show } from "../backend";
import type { CloudPageLink } from "../cloud";
import { DRIVE_PREFIX, pageLinkOf, pageLinkUrl, versionOf } from "../pageLink";
import type { Workspace } from "./workspace";

/** The link to the stored file at `path`, and who can open it, as the engine
 *  says it (`linked`, engine/src/cloud/engine.rs) and the `@` list does
 *  (`whoCanOpen`, src/docLinks.ts, which the iPhone ports) — change all
 *  four. Null when the workspace holds no file there. */
export function linkTo(ws: Workspace, path: string): CloudPageLink | null {
  const file = ws.stored(path);
  if (!file) return null;
  const url = pageLinkUrl({ domain: location.host, workspace: ws.wsId, space: file.space, file: file.fid });
  const space = ws.status().spaces.find((s) => s.id === file.space);
  const alone = space ? [...space.members, ...space.above].every((person) => person === ws.me) : false;
  const who = !space
    ? `Everyone in ${ws.name} can open it.`
    : space.kind === "private" || alone
      ? "Only you can open it, on any device of yours."
      : space.kind === "team"
        ? `Only the people in “${space.name}” can open it.`
        : `Only the people “${space.name}” is shared with can open it.`;
  return { url, who };
}

/** What a link to a page of this domain carries after its `#`, less the
 *  domain: what this page's own address takes. Null for any other address. */
export function ownLink(url: string): string | null {
  const link = pageLinkOf(url);
  if (link === null || link.domain !== location.host) return null;
  const own = new URLSearchParams();
  if (link.workspace !== "") own.set("w", link.workspace);
  if (link.space !== "") own.set("s", link.space);
  if (link.file !== "") own.set("f", link.file);
  if (link.version !== undefined) own.set("v", String(link.version));
  return own.toString();
}

/** A Drive file's link, as `takeLink` hands it to the app: the link to
 *  follow (`url`, the file's *Copy link* on this domain, its version
 *  kept), with `path` the workspace's folder, as a Mac hands over a link
 *  whose page isn't here (`Show::link`, src-tauri/src/external_open.rs).
 *  What it names is `driveDestinationOf(url)` (src/pageLink.ts): `{domain,
 *  workspace, space, file, version}`, `space` "" for Library and `version`
 *  null for the newest. The app opens it in the Drive, never as a page. */
export type DriveLinkShow = { path: string; kind: "link"; url: string };

/** What a Drive file's link says when it is followed as a page's. */
export const DRIVE_LINK = "That link is to a file in the Drive, not a page: open it in the Drive.";

/** Whether a link's `f` names a Drive file. */
const isDriveFile = (file: string | null): boolean => (file ?? "").startsWith(DRIVE_PREFIX);

/** The document the address asks for, taken out of the address: a reload
 *  opens what was open, not the link again. None when the address carries no
 *  link. A Drive file's is handed on as the link to it (`DriveLinkShow`).
 *  Throws the reason, as a sentence, for a link that opens nothing. */
export function takeLink(ws: Workspace): Show[] {
  const link = new URLSearchParams(location.hash.slice(1));
  if (!link.get("f") && !link.get("w")) return [];
  history.replaceState(history.state, "", location.pathname + location.search);
  if (isDriveFile(link.get("f"))) return [driveLinkShow(ws, link)];
  return [{ path: pathOfLink(ws, link), kind: "file" }];
}

/** A Drive file's link in this page's address, as the app is handed it. */
function driveLinkShow(ws: Workspace, link: URLSearchParams): DriveLinkShow {
  const workspace = ourWorkspace(ws, link);
  const version = versionOf(link.get("v") ?? "");
  const url = pageLinkUrl({
    domain: location.host,
    workspace,
    space: link.get("s") ?? "",
    file: link.get("f") ?? "",
    ...(version !== null ? { version } : {}),
  });
  return { path: ws.root, kind: "link", url };
}

/** Where a link to a page of this domain leads, a click in a note's own way
 *  there (`Cloud.follow`): the file's path. Null for any other address.
 *  Throws the reason, as a sentence, for one that opens nothing, and for a
 *  Drive file's, which the app opens in the Drive.
 *
 *  A page this browser holds is found at once. One it doesn't may have been
 *  written a moment ago, and reach it on a poll: the worker is asked first
 *  (`cloud_follow_link`, engine/src/cloud/mod.rs, does the same). */
export async function followLink(ws: Workspace, url: string): Promise<string | null> {
  const own = ownLink(url);
  if (own === null) return null;
  const link = new URLSearchParams(own);
  if (isDriveFile(link.get("f"))) throw new Error(DRIVE_LINK);
  ourWorkspace(ws, link);
  if (heldPath(ws, link) === null) await ws.catchUp();
  return pathOfLink(ws, link);
}

/** The workspace a link's `w` names, when it is this one. Throws the reason,
 *  as a sentence, when it is cut short or is of another. */
function ourWorkspace(ws: Workspace, link: URLSearchParams): string {
  const file = link.get("f");
  const workspace = link.get("w");
  if (!file || !workspace) throw new Error("That link is cut short. Ask whoever sent it to copy it again.");
  if (workspace !== ws.wsId) {
    throw new Error(`That link is from before ${location.host} was set up again, and its page is gone.`);
  }
  return workspace;
}

/** The file a link's `s` and `f` name, by the lists held here. */
const heldPath = (ws: Workspace, link: URLSearchParams): string | null => ws.pathOfFile(link.get("s") ?? "", link.get("f") ?? "");

/** The file a link's `w`, `s` and `f` name. Says the same of a page that was
 *  deleted, one in a section this person is not in and one that never was. */
function pathOfLink(ws: Workspace, link: URLSearchParams): string {
  ourWorkspace(ws, link);
  const path = heldPath(ws, link);
  if (path === null) {
    throw new Error(
      `That page isn't one you can open in ${ws.name}: it may have been deleted, or moved where you can't see it.`,
    );
  }
  return path;
}
