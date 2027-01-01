// One old version of the open document, shown where the document is, with
// what putting it back would change marked in it. The live editor stays
// mounted and hidden behind this; what renders here is the same editor in
// read-only mode, so an old version reads exactly like the document it is a
// version of, and has no write path at all.
//
// The three ways out are on the banner: go back to now, copy it out beside
// the original, or restore it. The banner stands above the pane's scroller
// (the host says where: `bannerSlot`), not at the top of what scrolls: that
// is where a table of the old version keeps its header row in view.

import { useCallback, useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { backend, type History } from "./backend";
import { stripComments } from "./criticMarkup";
import { useDismiss } from "./dismiss";
import DocTitle from "./DocTitle";
import Editor from "./Editor";
import { splitFrontmatter } from "./frontmatter";
import { momentLabel, versionName, type Maker } from "./historyWords";
import { HTML_EXT_RE, stemOf } from "./metaFile";
import { noteHeadSlots } from "./noteHead";
import { TagsRow } from "./TagsRow";
import type { TagDef } from "./tags";
import type { Changes } from "./versionChanges";
import type { VersionAt } from "./versions";

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** What a copy is called: the conflict copies' naming from merge.rs — a dot
 *  in the time, because a colon is not a filename on every disk. */
export function copyName(path: string, ms: number, n = 1): string {
  const dot = path.lastIndexOf(".");
  const slash = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
  const hasExt = dot > slash + 1;
  const stem = hasExt ? path.slice(0, dot) : path;
  const ext = hasExt ? path.slice(dot) : "";
  const d = new Date(ms);
  const day = d.toLocaleDateString(undefined, { day: "numeric", month: "short" });
  const time = `${String(d.getHours()).padStart(2, "0")}.${String(d.getMinutes()).padStart(2, "0")}`;
  const suffix = n > 1 ? `version ${day} ${time} ${n}` : `version ${day} ${time}`;
  return `${stem} (${suffix})${ext}`;
}

const basename = (p: string) => p.split(/[\\/]/).pop() || p;
const nameOf = (p: string) => stemOf(basename(p));

/** A version as it is shown: what its row said of it, as far as there was a
 *  row (a deleted file's last content has none). */
export type ShownVersion = VersionAt & { label: string | null };

export default function VersionPreview({
  history,
  docPath,
  root,
  version,
  maker,
  deleted,
  nowToken,
  bannerSlot,
  onBack,
  onRestore,
  onOpenFile,
  onError,
  tagList,
}: {
  history: History;
  docPath: string;
  /** The list this version is of: every ask about a version is keyed by it. */
  root: string;
  version: ShownVersion;
  /** Whoever made it, where that is known. */
  maker: Maker | null;
  /** It is a deleted document's last content: there is no document now to
   *  hold it to, or to go back to. */
  deleted: boolean;
  /** Another value reads the document as it is now again. */
  nowToken: unknown;
  /** Where the banner stands: the pane's place for banners, once it is on
   *  the page. */
  bannerSlot: HTMLElement | null;
  onBack: () => void;
  onRestore: () => void;
  onOpenFile: (path: string) => void;
  onError: (message: string) => void;
  /** The workspace's tags: the version's own show above it, as they were. */
  tagList: TagDef[];
}) {
  const [then, setThen] = useState<string | null>(null);
  const [now, setNow] = useState<string | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [marking, setMarking] = useState(true);
  const [changes, setChanges] = useState<Changes | null>(null);
  const [copying, setCopying] = useState(false);
  const [head] = useState(noteHeadSlots);

  useEffect(() => {
    let live = true;
    setThen(null);
    setFailed(null);
    setChanges(null);
    history.read(root, version).then(
      (text) => live && setThen(text),
      (e) => live && setFailed(errText(e)),
    );
    return () => {
      live = false;
    };
  }, [history, root, version]);
  useEffect(() => {
    if (deleted) return;
    let live = true;
    backend.documents.read(docPath).then(
      ({ text }) => live && setNow(text),
      () => live && setNow(null),
    );
    return () => {
      live = false;
    };
  }, [docPath, deleted, nowToken]);

  // Esc steps back out of the version, once whatever is above it has gone.
  useDismiss(onBack);

  const makeCopy = useCallback(async () => {
    if (then === null || copying) return;
    setCopying(true);
    try {
      let target = copyName(docPath, version.ts);
      for (let n = 2; n < 50; n += 1) {
        if (!(await backend.documents.exists(target))) break;
        target = copyName(docPath, version.ts, n);
      }
      await backend.documents.save(target, { text: then }, null);
      onOpenFile(target);
    } catch (e) {
      onError(`Couldn't make a copy: ${errText(e)}`);
    } finally {
      setCopying(false);
    }
  }, [then, copying, docPath, version.ts, onOpenFile, onError]);

  // An html page is shown as its text: there is no note to mark.
  const page = HTML_EXT_RE.test(docPath);
  const comparable = !page && !deleted && then !== null && now !== null;
  const same = comparable && then === now;
  const was = then === null ? null : splitFrontmatter(then);
  const is = now === null ? null : splitFrontmatter(now);
  // The tags above the note are part of it: they are marked as a block is.
  const headChanged = marking && comparable && was !== null && is !== null && was.head.trim() !== is.head.trim();
  const marked = marking && comparable && !same ? stripComments(is!.body) : null;

  const calledThen = basename(version.path) !== basename(docPath) && !deleted ? basename(version.path) : null;

  const banner = (
    <div className="version-banner" data-testid="version-banner">
      <div className="version-banner-row">
        <span className="version-banner-text">
          {deleted ? "Deleted. Last seen" : `${versionName(version.label, maker)} from`} <strong>{momentLabel(version.ts)}</strong>
          {calledThen && <span className="version-banner-was">, then called {calledThen}</span>}
        </span>
        <span className="version-banner-actions">
          <button className="version-banner-btn" data-testid="back-to-now" onClick={onBack}>
            {deleted ? "Close" : "Back to now"}
          </button>
          <button className="version-banner-btn" data-testid="copy-version" disabled={then === null || copying} onClick={() => void makeCopy()}>
            {copying ? "Copying…" : "Make a copy"}
          </button>
          <button
            className="version-banner-btn is-primary"
            data-testid="restore-version"
            disabled={then === null || same}
            title={same ? "The document says the same now" : undefined}
            onClick={onRestore}
          >
            {deleted ? "Restore" : "Restore this version"}
          </button>
        </span>
      </div>
      {comparable && (
        <div className="version-banner-row version-legend" data-testid="version-legend">
          {same ? (
            <span>The document says the same now.</span>
          ) : (
            <>
              <label className="version-marking">
                <input type="checkbox" data-testid="show-changes" checked={marking} onChange={(e) => setMarking(e.target.checked)} />
                Show changes
              </label>
              {marking && changes === "too-many" && <span>Too much changed since to mark it.</span>}
              {marking && changes === "none" && !headChanged && <span>Only things a note doesn’t show changed, such as its comments.</span>}
              {marking && (changes === "marked" || headChanged) && (
                <>
                  <span className="version-key is-back">comes back if you restore</span>
                  <span className="version-key is-gone">goes away</span>
                </>
              )}
            </>
          )}
        </div>
      )}
    </div>
  );

  return (
    <div className="version-preview" data-testid="version-preview">
      {bannerSlot && createPortal(banner, bannerSlot)}
      {failed && <div className="version-preview-hint">{failed}</div>}
      {!failed && was === null && <div className="version-preview-hint">Opening that version…</div>}
      {was !== null && (
        // The same editor the note is written in, with writing off: under its
        // title, which a restore leaves as it is, and its tags then, and its
        // frontmatter kept out of the editor (src/frontmatter.ts).
        <>
          {!page && createPortal(<DocTitle name={nameOf(docPath)} readOnly />, head.title)}
          {!page &&
            createPortal(
              headChanged ? (
                <>
                  <div className="version-head is-back">
                    <TagsRow head={was.head} list={tagList} readOnly />
                  </div>
                  <div className="version-head is-gone" data-testid="version-head-now">
                    <TagsRow head={is!.head} list={tagList} readOnly />
                  </div>
                </>
              ) : (
                <TagsRow head={was.head} list={tagList} readOnly />
              ),
              head.tags,
            )}
          <Editor
            key={`${version.ts}-${version.hash}`}
            initialMarkdown={stripComments(was.body)}
            readOnly
            commentsVisible={false}
            head={page ? null : head}
            changes={{ now: marked, onShown: setChanges }}
          />
        </>
      )}
    </div>
  );
}
