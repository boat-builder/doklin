// A *Copy link*: the link to a page of a workspace, as it is copied and sent,
//
//   https://doklin.cc/open#d=<domain>&w=<workspace>&s=<space>&f=<file>[&v=<n>]
//
// with `s` absent for the shared workspace. A Drive file's link is the same
// link with the Drive file's id, which starts `d-`: that prefix alone sends
// every reader to the Drive, never to a document; `v` pins one of its
// versions. The address and the key names are engine/src/cloud/link.rs's,
// whose tests hold this file to them: change both. Made and read here for
// the browser version (src/web/address.ts) and the worker's public pages
// (cloud-worker/src/pages.ts), and a Drive file's link as a note's
// destination writes it for the link rules (src/docLinks.ts). Pure string
// work, so all of them can.

/** The address every link has, before its `#`. */
const PAGE = "https://doklin.cc/open";

/** What a Drive file's id starts with, and nothing else's. */
export const DRIVE_PREFIX = "d-";

/** What a link names: the domain its workspace answers on, lower-cased, and
 *  the ids of the workspace, the space its file is in ("" the shared one) and
 *  the file. An id the link leaves out is "". `version`: the version a Drive
 *  file's link pins, when it pins one. */
export type PageLink = { domain: string; workspace: string; space: string; file: string; version?: number };

/** The link to a page, or to a Drive file. */
export function pageLinkUrl(link: PageLink): string {
  const params = new URLSearchParams({ d: link.domain, w: link.workspace });
  if (link.space !== "") params.set("s", link.space);
  params.set("f", link.file);
  if (link.version !== undefined) params.set("v", String(link.version));
  return `${PAGE}#${params}`;
}

/** A version's number as `v` says it: 1 and up, in digits, no leading zero,
 *  at most nine of them. Null for anything else. `version_of` in
 *  engine/src/cloud/link.rs ⇄ `DocLinks.driveLink`: change all three. */
export function versionOf(v: string): number | null {
  return /^[1-9][0-9]{0,8}$/.test(v) ? Number(v) : null;
}

/** What a link to a page names; null for any other address, and for one that
 *  names no domain. */
export function pageLinkOf(url: string): PageLink | null {
  let at: URL;
  try {
    at = new URL(url.trim());
  } catch {
    return null;
  }
  const page = new URL(PAGE);
  if (!/^https?:$/.test(at.protocol) || at.hostname !== page.hostname || at.port !== "") return null;
  if (at.pathname !== page.pathname && at.pathname !== `${page.pathname}/`) return null;
  const link = new URLSearchParams(at.hash.slice(1));
  const domain = (link.get("d") ?? "").trim().toLowerCase();
  if (domain === "") return null;
  const version = versionOf(link.get("v") ?? "");
  return {
    domain,
    workspace: link.get("w") ?? "",
    space: link.get("s") ?? "",
    file: link.get("f") ?? "",
    ...(version !== null ? { version } : {}),
  };
}

/* ---------- A Drive file's link, as a note's destination ---------- */

/** A Drive file's link, read strictly: what a note's link to a Drive file
 *  names. `space` "" is Library; `version` null opens the newest. */
export type DriveDestination = { domain: string; workspace: string; space: string; file: string; version: number | null };

/** The addresses a link has before its `#`: as it is sent, and as the page
 *  hands it to the app (link.rs `PAGE`, `SCHEME`). */
const HEADS = [PAGE, "http://doklin.cc/open", "doklin://open"];

/** A host, with a port when it has one (`is_domain`, link.rs). */
function isDomain(s: string): boolean {
  const colon = s.lastIndexOf(":");
  const host = colon < 0 ? s : s.slice(0, colon);
  const port = colon < 0 ? null : s.slice(colon + 1);
  return (
    host !== "" &&
    host.length <= 253 &&
    host.split(".").every((label) => /^[A-Za-z0-9-]{1,63}$/.test(label) && !label.startsWith("-") && !label.endsWith("-")) &&
    (port === null || /^[0-9]{1,5}$/.test(port))
  );
}

const ID_RE = /^[a-z0-9][a-z0-9_-]{2,63}$/;
const SPACE_ID_RE = /^[sp]-[0-9a-f]{8}$/;
const DRIVE_FILE_RE = /^d-[0-9a-f]{12}$/;

/**
 * The Drive file's link `href` is, by one grammar so that every port files
 * it under one key (`drive_link`, engine/src/links/rule.rs ⇄
 * `DocLinks.driveLink`, Links.swift: change all three): trimmed; before its
 * `#`, in any case, one of the addresses a link has, a `/` after it allowed;
 * after it, `&` pairs, the first of each key counting, its value with `+` a
 * space and percent-decoded (a malformed escape: no link). `d` a domain
 * (lower-cased), `w` an id, `f` a Drive file's id, `s` absent or empty
 * (Library) or a space's id, `v` absent or a version's number. Null for
 * anything else.
 */
export function driveDestinationOf(href: string): DriveDestination | null {
  const raw = href.trim();
  const hash = raw.indexOf("#");
  if (hash < 0) return null;
  let head = raw.slice(0, hash).replace(/[A-Z]/g, (c) => c.toLowerCase());
  if (head.endsWith("/")) head = head.slice(0, -1);
  if (!HEADS.includes(head)) return null;
  const said = new Map<string, string>();
  for (const pair of raw.slice(hash + 1).split("&")) {
    if (pair === "") continue;
    const eq = pair.indexOf("=");
    const key = eq < 0 ? pair : pair.slice(0, eq);
    if (!["d", "w", "s", "f", "v"].includes(key) || said.has(key)) continue;
    try {
      said.set(key, decodeURIComponent((eq < 0 ? "" : pair.slice(eq + 1)).replace(/\+/g, " ")));
    } catch {
      return null;
    }
  }
  const domain = (said.get("d") ?? "").replace(/[A-Z]/g, (c) => c.toLowerCase());
  const workspace = said.get("w") ?? "";
  const file = said.get("f") ?? "";
  const space = said.get("s") ?? "";
  const v = said.get("v");
  const version = v === undefined ? null : versionOf(v);
  if (v !== undefined && version === null) return null;
  const wellFormed = isDomain(domain) && ID_RE.test(workspace) && DRIVE_FILE_RE.test(file) && (space === "" || SPACE_ID_RE.test(space));
  return wellFormed ? { domain, workspace, space, file, version } : null;
}

/** A Drive file's link as Copy link writes it, which is also the key its
 *  record in a note's sidecar is filed under (`DriveLink::key`, engine/src/links/rule.rs). */
export function driveDestinationUrl(link: DriveDestination): string {
  return pageLinkUrl({ ...link, version: link.version ?? undefined });
}
