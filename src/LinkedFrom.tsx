// "Linked from": the notes that link to the document a pane shows, listed
// at its end. A row opens its note as a link to it would: in the pane's own
// tab, or with ⌘ in a new tab beside it.
//
// Under a note the list is part of what scrolls, after the text. An html
// page scrolls inside its own frame, so under one the list is a line along
// the pane's foot (`bar`) that opens when pressed.
//
// Which notes those are is the backend's to say (`Documents.linkers`,
// src/backend.ts). They are asked for when the document is shown, when the
// workspace's documents may have changed (`refreshToken`), and when another
// note saved here may link somewhere else (`Documents.onLinksSaved`).

import { useEffect, useMemo, useRef, useState, type MouseEvent } from "react";
import { backend } from "./backend";
import { documentName, folderWithin, sectionName } from "./docLinks";
import { useHeightVar } from "./heightVar";

// The iPhone lists them the same way (`LinkedFrom`,
// ios/DoklinKit/Sources/DoklinKit/Models/LinkedFrom.swift): by name, the
// first few of many. Change both.

/** How many notes are listed before the rest wait behind *Show all*… */
const SHOWN = 8;
/** …which is not offered for fewer than this many more. */
const SPARE = 3;

const NONE: string[] = [];

type Row = {
  /** Workspace-relative, as `Documents.documents` lists it. */
  path: string;
  name: string;
  /** Its folder, below the top of its section; "" at the top. */
  where: string;
  /** Where it is, when that is not where the document is: "Library",
   *  "My files", a private library, or what somebody shared. */
  place: string;
};

type Props = {
  /** The workspace's folder, and the document's path under it. */
  root: string;
  path: string;
  /** Whether the workspace has sections: a folder that doesn't sync has none. */
  sections: boolean;
  /** Whether the note at a workspace-relative path is in a section: its
   *  first folder is then that section's, a private library's by its name. */
  inSection: (path: string) => boolean;
  /** Changes when the workspace's documents may have: the list is read again. */
  refreshToken: number;
  /** Open a note, by its absolute path: with `newTab`, in a tab beside this one. */
  onOpen: (path: string, newTab: boolean) => void;
  /** Under an html page: one line at the pane's foot, opened by a press. */
  bar?: boolean;
};

export function LinkedFrom({ root, path, sections, inSection, refreshToken, onOpen, bar = false }: Props) {
  // What was last read, and the document it was read for: another
  // document's list is never shown under this one.
  const [found, setFound] = useState<{ of: string; notes: string[] } | null>(null);
  useEffect(() => {
    let live = true;
    let asked = 0;
    const read = () => {
      const mine = (asked += 1);
      backend.documents.linkers(root, path).then(
        (notes) => {
          // Only the last one asked for is taken: an earlier answer may be older.
          if (!live || mine !== asked) return;
          setFound((prev) =>
            prev && prev.of === path && prev.notes.join("\n") === notes.join("\n") ? prev : { of: path, notes },
          );
        },
        // What was listed stays: a list that can't be read just now is not an empty one.
        (e) => console.error("reading the notes that link here failed", e),
      );
    };
    read();
    // A note's own text never changes who links to it.
    const un = backend.documents.onLinksSaved((saved) => {
      if (saved !== path) read();
    });
    return () => {
      live = false;
      un();
    };
  }, [root, path, refreshToken]);

  const notes = found && found.of === path ? found.notes : NONE;
  const rows = useMemo(() => {
    const here = sections ? sectionName(path.slice(root.length + 1)) : "";
    return notes
      .map((note): Row => {
        const place = sections ? sectionName(note) : "";
        return { path: note, name: documentName(note), where: folderWithin(note, inSection(note)), place: place === here ? "" : place };
      })
      .sort(
        (a, b) =>
          a.name.localeCompare(b.name, undefined, { sensitivity: "base", numeric: true }) ||
          (a.path < b.path ? -1 : a.path > b.path ? 1 : 0),
      );
  }, [notes, root, path, sections, inSection]);

  if (rows.length === 0) return null;
  // Keyed by the document: what was opened under one is closed under the next.
  return <List key={path} rows={rows} root={root} bar={bar} onOpen={onOpen} />;
}

function List({ rows, root, bar, onOpen }: { rows: Row[]; root: string; bar: boolean; onOpen: Props["onOpen"] }) {
  const ref = useRef<HTMLElement>(null);
  // A short note is a viewport tall less this, so the list shows without a
  // scroll; an html page's frame ends where the bar begins.
  useHeightVar(ref, "--doc-links-h");
  // A bar: whether it is open. A list: whether all of it was asked for.
  const [open, setOpen] = useState(false);
  const cut = !bar && !open && rows.length >= SHOWN + SPARE;
  const shown = bar && !open ? [] : cut ? rows.slice(0, SHOWN) : rows;
  const count = rows.length === 1 ? "1 note" : `${rows.length.toLocaleString()} notes`;

  // A plain press follows in this tab, ⌘ or Ctrl in a new one, as a link does.
  const follow = (row: Row) => (e: MouseEvent) => onOpen(`${root}/${row.path}`, e.metaKey || e.ctrlKey);

  return (
    <nav
      ref={ref}
      className={`doc-linked-from${bar ? " is-bar" : ""}${open ? " is-open" : ""}`}
      aria-label="Linked from"
      data-testid="linked-from"
    >
      {bar ? (
        <button type="button" className="doc-linked-from-head" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
          <svg className="doc-linked-from-chevron" viewBox="0 0 10 10" width="10" height="10" aria-hidden="true">
            <path d="M3 1.5 6.5 5 3 8.5" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
          Linked from <span className="doc-linked-from-count">{count}</span>
        </button>
      ) : (
        <div className="doc-linked-from-head">
          Linked from <span className="doc-linked-from-count">{count}</span>
        </div>
      )}
      {shown.length > 0 && (
        <ul className="doc-linked-from-list">
          {shown.map((row) => (
            <li key={row.path}>
              <button type="button" className="doc-linked-from-row" title={row.path} onClick={follow(row)}>
                <NoteIcon />
                <span className="name">{row.name}</span>
                {row.where && <span className="where">{row.where}</span>}
                {row.place && <span className="place">{row.place}</span>}
              </button>
            </li>
          ))}
        </ul>
      )}
      {cut && (
        <button type="button" className="doc-linked-from-more" onClick={() => setOpen(true)}>
          Show all {rows.length.toLocaleString()}
        </button>
      )}
    </nav>
  );
}

// A note, as its tab and its row in the tree draw one.
function NoteIcon() {
  return (
    <svg
      className="doc-linked-from-icon"
      width="14"
      height="14"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
      <polyline points="14 2 14 8 20 8" />
      <line x1="9" y1="13" x2="15" y2="13" />
      <line x1="9" y1="17" x2="13" y2="17" />
    </svg>
  );
}
