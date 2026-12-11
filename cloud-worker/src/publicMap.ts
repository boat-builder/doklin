// The pages of a section, resolved against its files: the page at `/`, the
// page at an address, and the one question every link on a page asks —
// "where is this document public?"

import type { PublicEntry } from "./manifest";
import type { Workspace } from "./workspace";

export type Page = { slug: string; entry: PublicEntry };

export class PublicMap {
  readonly entries = new Map<string, PublicEntry>();
  /** The entry that serves at `/`, if the section has one. */
  readonly root: Page | null;
  private readonly slugOfFile = new Map<string, string>();

  /** The pages of `ws`, read once. */
  static async of(ws: Workspace): Promise<PublicMap> {
    return new PublicMap(await ws.pages());
  }

  constructor(pages: Readonly<Record<string, PublicEntry>>) {
    let root: Page | null = null;
    for (const slug of Object.keys(pages).sort()) {
      const entry = pages[slug];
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

  /** Where the file `fid` is public: its page's address, or null when it
   *  has none — the link stays text. */
  urlOf(fid: string): string | null {
    const own = this.slugOfFile.get(fid);
    return own ? `/${own}` : null;
  }
}
