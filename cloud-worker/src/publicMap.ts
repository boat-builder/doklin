// The public map, resolved against the synced tree: the page at `/`, the
// page at an address, and the one question every link on a page asks —
// "where is this document public?"

import type { PublicEntry } from "./manifest";
import type { Workspace } from "./workspace";

export type Page = { slug: string; entry: PublicEntry };

export class PublicMap {
  readonly entries = new Map<string, PublicEntry>();
  /** The entry that serves at `/`, if the map names one. */
  readonly root: Page | null;
  private readonly slugOfFile = new Map<string, string>();

  constructor(private readonly ws: Workspace) {
    let root: Page | null = null;
    for (const slug of Object.keys(ws.manifest.public ?? {}).sort()) {
      const entry = ws.manifest.public![slug];
      this.entries.set(slug, entry);
      if (entry.root && !root) root = { slug, entry };
      if (!this.slugOfFile.has(entry.file)) this.slugOfFile.set(entry.file, slug);
    }
    this.root = root;
  }

  page(slug: string): Page | null {
    const entry = this.entries.get(slug);
    return entry ? { slug, entry } : null;
  }

  /** Where a synced file is public: its page's address, or null when it has
   *  none — the link stays text. */
  urlFor(path: string): string | null {
    const fid = this.ws.fileAt(path)?.fid ?? null;
    const own = fid ? this.slugOfFile.get(fid) : undefined;
    return own ? `/${own}` : null;
  }
}
