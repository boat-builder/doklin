// The workspace's search, in the sidebar's place: one box, and what it
// finds in two groups, Documents and Drive, each with its count, the group
// of the side it was opened from first (docs/drive.md, *What the apps
// show*). A document is found by its name, its text and its tags, on this
// device where it holds them; a Drive file by its name, its description and
// its tags, by the worker (`Drive.search`, or the one call that answers both
// in a browser), so on a Mac with no connection the Drive group says it
// can't be searched. A Drive row opens the file in the viewer.

import { useEffect, useMemo, useRef, useState } from "react";
import { backend, type FileMatches } from "./backend";
import { agoOrDay } from "./cloud";
import { todayHere } from "./docDates";
import type { Person } from "./docPeople";
import { whereOf, type DriveFound } from "./drive";
import { DriveIcon, DriveThumb } from "./DriveIcons";
import { driveStore, trailTo, useDriveStore } from "./driveStore";
import {
  SEARCH_ALL,
  SEARCH_DOCUMENTS,
  SEARCH_DRIVE,
  SEARCH_DRIVE_NOTE,
  SEARCH_HINT,
  SEARCH_WHAT,
  SHARED_WITH_ME,
  foundEdited,
  foundMore,
  foundPlace,
  searchSummary,
} from "./driveWords";
import "./styles/drive.css";
import { localSpan, personFilters, searchQuery, withSpans, type DocFacts, type TagDef, type TagFilter } from "./tags";

type Props = {
  root: string;
  query: string;
  onQueryChange: (q: string) => void;
  caseSensitive: boolean;
  onToggleCase: () => void;
  // Open a result: load the file in a tab and seed the in-file find with the
  // query so the matching text is highlighted (WYSIWYG has no line to jump to).
  // A null query opens a document found by its name alone, as the tree would.
  onOpenResult: (path: string, query: string | null) => void;
  onBackToFiles: () => void;
  // Bumped on ⌘⇧F (or the Search toggle) to focus the input.
  focusToken: number;
  // The workspace's tags: a `status:Doing` in the query is a tag token
  // when Status is one of them (src/tags.ts).
  tagList: TagDef[];
  // Whom a person tag's token can name, `me` the person searching: the
  // token then asks for that person, whatever name a note's line says.
  // Created by's and Edited by's can name an agent or an integration too.
  people: Person[];
  bots: Person[];
  me: Person | null;
  // The workspace has a Drive: its files are searched too, `drive.side` the
  // side the search was opened from, whose group comes first, and
  // `drive.workspace` the workspace's name. A Drive result is opened by `onOpen`.
  drive?: { side: "documents" | "drive"; workspace: string; onOpen: (file: DriveFound) => void };
};

/** What is listed: everything found, or one of its two groups. */
type Only = "all" | "docs" | "drive";

const SEARCH_DEBOUNCE_MS = 250;

/** How the results are listed: as the search found them, or by when each
 *  document was last edited or made. */
type Order = "found" | "edited-new" | "edited-old" | "created-new" | "created-old";

const ORDERS: { order: Order; label: string }[] = [
  { order: "found", label: "Best match" },
  { order: "edited-new", label: "Newest edit" },
  { order: "edited-old", label: "Oldest edit" },
  { order: "created-new", label: "Newest created" },
  { order: "created-old", label: "Oldest created" },
];

/** A document's time for an order; none sorts last. */
const timeFor = (facts: DocFacts | null | undefined, order: Order): number | null =>
  order.startsWith("created") ? (facts?.created ?? null) : (facts?.edited ?? null);
const basename = (p: string) => p.split(/[\\/]/).pop() || p;

export default function WorkspaceSearch({
  root,
  query,
  onQueryChange,
  caseSensitive,
  onToggleCase,
  onOpenResult,
  onBackToFiles,
  focusToken,
  tagList,
  people,
  bots,
  me,
  drive,
}: Props) {
  const hasDrive = drive !== undefined && backend.drive !== undefined;
  const held = useDriveStore();
  const [only, setOnly] = useState<Only>("all");
  // The Drive's files the same words and filters found, and how many more
  // matched; why they could not be asked for, in a sentence.
  const [driveFound, setDriveFound] = useState<{ files: DriveFound[]; more: number }>({ files: [], more: 0 });
  const [driveError, setDriveError] = useState<string | null>(null);
  const [results, setResults] = useState<FileMatches[]>([]);
  const [order, setOrder] = useState<Order>("found");
  // Documents that matched beyond the ones listed.
  const [more, setMore] = useState(0);
  // Where a search cannot be told to match case, it is not offered.
  const byCase = backend.documents.searchByCase;
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set());
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    inputRef.current?.focus();
    inputRef.current?.select();
  }, [focusToken]);

  // The words the search looks for, and its tag tokens, kept apart: the
  // backends never read the tag list.
  const split = useMemo(() => searchQuery(query, tagList, todayHere()), [query, tagList]);
  const words = split.text;
  // A day of Created or Edited is the whole of it on this device's clock.
  const tagKey = JSON.stringify(withSpans(personFilters(split.tags, tagList, people, me, bots), localSpan));
  // The Drive is asked the tokens as they were typed: the worker finds whom
  // a name means, and what a day is where this device is.
  const whereKey = JSON.stringify(split.tags.map(whereOf));

  // Debounced search whenever the query, case-sensitivity, or workspace changes.
  useEffect(() => {
    const tags = JSON.parse(tagKey) as TagFilter[];
    if (!words && tags.length === 0) {
      setResults([]);
      setMore(0);
      setError(null);
      setLoading(false);
      setDriveFound({ files: [], more: 0 });
      setDriveError(null);
      return;
    }
    setLoading(true);
    let cancelled = false;
    const handle = window.setTimeout(async () => {
      // The Drive's files, where the documents' search does not answer them
      // itself: asked beside it, and failing on its own.
      const aside = hasDrive && !backend.documents.searchesDrive ? backend.drive : undefined;
      if (aside) {
        void aside.search(root, { q: words || undefined, where: JSON.parse(whereKey) as string[] }).then(
          (found) => {
            if (cancelled) return;
            setDriveFound({ files: found.files, more: found.more });
            setDriveError(null);
          },
          (e) => {
            if (cancelled) return;
            setDriveFound({ files: [], more: 0 });
            setDriveError(e instanceof Error ? e.message : String(e));
          },
        );
      }
      try {
        const res = await backend.documents.search(root, words, byCase && caseSensitive, tags, { drive: hasDrive });
        if (cancelled) return;
        setResults(res.files);
        setMore(res.more);
        setError(null);
        if (!aside) {
          setDriveFound({ files: res.drive ?? [], more: res.driveMore ?? 0 });
          setDriveError(null);
        }
      } catch (e) {
        if (cancelled) return;
        setResults([]);
        setMore(0);
        setError(e instanceof Error ? e.message : String(e));
      } finally {
        if (!cancelled) setLoading(false);
      }
    }, SEARCH_DEBOUNCE_MS);
    return () => {
      cancelled = true;
      window.clearTimeout(handle);
    };
  }, [root, words, tagKey, whereKey, caseSensitive, byCase, hasDrive]);

  // Where a found file is, in words, is read from the Drive's places: read
  // for this workspace once something is found, when the Drive has not
  // been shown in this window yet.
  const anyFound = driveFound.files.length > 0;
  const workspace = drive?.workspace;
  useEffect(() => {
    if (anyFound && workspace !== undefined && driveStore.get().root !== root) void driveStore.open(root, workspace);
  }, [anyFound, root, workspace]);
  const placeOfFound = (file: DriveFound): string =>
    held.root === root && held.places
      ? trailTo(held, file.space, file.trail, SHARED_WITH_ME)
          .map((step) => step.name)
          .join(" / ")
      : file.trail.map((step) => step.name).join(" / ");

  // The Drive's files in the order asked for, as the documents are.
  const foundListed = useMemo(() => {
    if (order === "found") return driveFound.files;
    const newest = order.endsWith("new");
    const time = (f: DriveFound) => (order.startsWith("created") ? f.createdAt : f.at);
    return [...driveFound.files].sort((a, b) => (newest ? time(b) - time(a) : time(a) - time(b)));
  }, [driveFound.files, order]);

  // The results in the order asked for: by a time, newest or oldest first,
  // one that has none last; each run as the search found it (a stable sort).
  const listed = useMemo(() => {
    if (order === "found") return results;
    const newest = order.endsWith("new");
    return [...results].sort((a, b) => {
      const [x, y] = [timeFor(a.facts, order), timeFor(b.facts, order)];
      if (x === null || y === null) return x === y ? 0 : x === null ? 1 : -1;
      return newest ? y - x : x - y;
    });
  }, [results, order]);
  // Whom a document's facts name, by id: the person searching is "you".
  const nameOf = useMemo(() => {
    const names = new Map([...people, ...bots].map((p) => [p.id, p.name]));
    return (id: string | null): string | null => (id === null ? null : id === me?.id ? "you" : (names.get(id) ?? null));
  }, [people, bots, me]);
  const sortable = results.some((f) => f.facts) || driveFound.files.length > 0;
  const showDocs = only !== "drive" && results.length > 0;
  const showDrive = hasDrive && only !== "docs" && (driveFound.files.length > 0 || driveError !== null);
  const anything = results.length > 0 || (hasDrive && (driveFound.files.length > 0 || driveError !== null));

  // A name that holds the query is a result of its own, beside its lines,
  // and so is a note found by its tags alone.
  const totals = useMemo(() => {
    const files = results.length;
    const matches = results.reduce(
      (n, f) => n + f.matches.length + (f.named || f.matches.length === 0 ? 1 : 0),
      0,
    );
    return { files, matches };
  }, [results]);

  const toggleCollapsed = (path: string) => {
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
  };

  return (
    <aside className="sidebar ws-search" aria-label="Search workspace">
      <div className="sidebar-header ws-search-header">
        <button
          className="sidebar-header-button"
          onClick={onBackToFiles}
          title="Back to files"
        >
          <BackIcon />
          <span className="sidebar-header-name">Search</span>
        </button>
      </div>

      {hasDrive && (
        <label className="ws-search-hint" htmlFor="ws-search-input">
          {SEARCH_HINT}
        </label>
      )}
      <div className="ws-search-input-row">
        <input
          ref={inputRef}
          id="ws-search-input"
          className="ws-search-input"
          type="text"
          placeholder={hasDrive && drive ? `Search in ${drive.workspace}` : "Search in folder"}
          value={query}
          spellCheck={false}
          autoComplete="off"
          onChange={(e) => onQueryChange(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              e.preventDefault();
              onBackToFiles();
            }
          }}
        />
        {byCase && (
          <button
            className={`ws-search-case ${caseSensitive ? "is-active" : ""}`}
            onClick={onToggleCase}
            title="Match case"
            aria-pressed={caseSensitive}
          >
            Aa
          </button>
        )}
      </div>

      {hasDrive && (
        <div className="drive-seg ws-search-only" role="group" aria-label={SEARCH_WHAT}>
          {(
            [
              ["all", SEARCH_ALL, results.length + driveFound.files.length],
              ["docs", SEARCH_DOCUMENTS, results.length],
              ["drive", SEARCH_DRIVE, driveFound.files.length],
            ] as const
          ).map(([which, label, n]) => (
            <button
              key={which}
              type="button"
              className={only === which ? "is-on" : ""}
              aria-pressed={only === which}
              data-testid={`ws-search-only-${which}`}
              onClick={() => setOnly(which)}
            >
              {label}
              {query.trim() !== "" && !loading && <span className="ws-search-only-count">{n}</span>}
            </button>
          ))}
        </div>
      )}

      <div className="sidebar-body ws-search-body">
        {error && <div className="sidebar-message sidebar-message-error">{error}</div>}
        {!error && loading && (
          <div className="sidebar-message">Searching…</div>
        )}
        {!error && !loading && query.trim() && (!anything || (!showDocs && !showDrive)) && (
          <div className="sidebar-message">No results</div>
        )}
        {!error && !loading && anything && (showDocs || showDrive) && (
          <>
            <div className="ws-search-summary">
              <span>
                {hasDrive ? (
                  <span data-testid="ws-search-both">{searchSummary(results.length, driveFound.files.length)}</span>
                ) : (
                  <>
                    {totals.matches} {totals.matches === 1 ? "result" : "results"} in{" "}
                    {totals.files} {totals.files === 1 ? "file" : "files"}
                  </>
                )}
                {more > 0 && (
                  <span data-testid="ws-search-more">
                    {" "}
                    — {more.toLocaleString()} more {more === 1 ? "document matches" : "documents match"}; a longer
                    search narrows it
                  </span>
                )}
              </span>
              {sortable && (
                <select
                  className="ws-search-order"
                  aria-label="Order results"
                  value={order}
                  onChange={(e) => setOrder(e.target.value as Order)}
                >
                  {ORDERS.map((o) => (
                    <option key={o.order} value={o.order}>
                      {o.label}
                    </option>
                  ))}
                </select>
              )}
            </div>
            <div className="ws-groups">
            {showDocs && (
            <section className="ws-group" style={{ order: drive?.side === "drive" ? 2 : 1 }} aria-label={SEARCH_DOCUMENTS} data-testid="ws-group-docs">
            {hasDrive && (
              <h3 className="ws-group-head">
                <DriveIcon name="doc" />
                {SEARCH_DOCUMENTS}
                <span>{results.length}</span>
              </h3>
            )}
            <ul className="ws-result-list">
              {listed.map((file) => {
                const isCollapsed = collapsed.has(file.path);
                const name = stripDocExt(file.name);
                // Found by its name alone: no lines to unfold, so the row opens it.
                const nameOnly = file.matches.length === 0;
                return (
                  <li key={file.path} className="ws-result-file">
                    <button
                      className="ws-result-file-header"
                      onClick={() =>
                        nameOnly ? onOpenResult(file.path, null) : toggleCollapsed(file.path)
                      }
                      title={file.path}
                    >
                      <span
                        className={`tree-chevron ${isCollapsed ? "is-collapsed" : ""}`}
                      >
                        {!nameOnly && <ChevronRightIcon />}
                      </span>
                      <span className="ws-result-file-name">
                        {file.named ? highlight(name, words, byCase && caseSensitive) : name}
                      </span>
                      {!nameOnly && (
                        <span className="ws-result-file-count">{file.matches.length}</span>
                      )}
                    </button>
                    {file.facts && <FactsLine facts={file.facts} created={order.startsWith("created")} nameOf={nameOf} />}
                    {!isCollapsed && (
                      <ul className="ws-result-matches">
                        {file.matches.map((m, i) => (
                          <li key={`${file.path}:${m.line}:${i}`}>
                            <button
                              className="ws-result-row"
                              onClick={() => onOpenResult(file.path, words)}
                              title={m.line == null ? basename(file.path) : `${basename(file.path)}:${m.line}`}
                            >
                              <span className="ws-result-line">{m.line}</span>
                              <span className="ws-result-preview">
                                {highlight(m.preview, words, byCase && caseSensitive)}
                              </span>
                            </button>
                          </li>
                        ))}
                      </ul>
                    )}
                  </li>
                );
              })}
            </ul>
            </section>
            )}
            {showDrive && drive && (
              <section className="ws-group" style={{ order: drive.side === "drive" ? 1 : 2 }} aria-label={SEARCH_DRIVE} data-testid="ws-group-drive">
                <h3 className="ws-group-head">
                  <DriveIcon name="drive" />
                  {SEARCH_DRIVE}
                  <span>{driveFound.files.length}</span>
                </h3>
                {driveError && (
                  <div className="sidebar-message" data-testid="ws-drive-error">
                    {driveError}
                  </div>
                )}
                <ul className="ws-result-list">
                  {foundListed.map((file) => (
                    <li key={file.id}>
                      <button className="ws-found" data-testid="ws-found" title={file.name} onClick={() => drive.onOpen(file)}>
                        <DriveThumb root={root} file={file} small />
                        <span className="ws-found-words">
                          <span className="ws-found-name">{file.inName ? highlight(file.name, words, false) : file.name}</span>
                          {file.line !== undefined && <span className="ws-found-line">{highlight(file.line, words, false)}</span>}
                          <span className="ws-found-fact">{foundPlace(placeOfFound(file), file.version, file.size)}</span>
                          <span className="ws-found-fact" title={new Date(file.at).toLocaleString()}>
                            {foundEdited(agoOrDay(file.at), nameOf(file.by) ?? file.by)}
                          </span>
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
                {driveFound.more > 0 && (
                  <div className="ws-result-facts" data-testid="ws-found-more">
                    {foundMore(driveFound.more)}
                  </div>
                )}
              </section>
            )}
            </div>
            {hasDrive && <p className="ws-search-note">{SEARCH_DRIVE_NOTE}</p>}
          </>
        )}
      </div>
    </aside>
  );
}

/** When a result was last edited, and by whom — or made, when the list is
 *  in that order: "Edited 3 h ago by Maya". */
function FactsLine({ facts, created, nameOf }: { facts: DocFacts; created: boolean; nameOf: (id: string | null) => string | null }) {
  const at = created ? facts.created : facts.edited;
  if (at === null) return null;
  const who = nameOf(created ? facts.createdBy : facts.editedBy);
  return (
    <div className="ws-result-facts" title={new Date(at).toLocaleString()}>
      {created ? "Created" : "Edited"} {agoOrDay(at)}
      {who && ` by ${who}`}
    </div>
  );
}

function stripDocExt(name: string): string {
  return name.replace(/\.(md|markdown|mdown|mkd|html)$/i, "");
}

// Wrap occurrences of `query` in <mark> for the preview line. Case-insensitive
// match by default; the matched substring keeps its original casing.
function highlight(text: string, query: string, caseSensitive: boolean) {
  if (!query) return text;
  const hay = caseSensitive ? text : text.toLowerCase();
  const needle = caseSensitive ? query : query.toLowerCase();
  const parts: Array<string | { m: string }> = [];
  let i = 0;
  let idx = hay.indexOf(needle);
  while (idx !== -1) {
    if (idx > i) parts.push(text.slice(i, idx));
    parts.push({ m: text.slice(idx, idx + needle.length) });
    i = idx + needle.length;
    idx = hay.indexOf(needle, i);
  }
  if (i < text.length) parts.push(text.slice(i));
  return parts.map((p, k) =>
    typeof p === "string" ? (
      <span key={k}>{p}</span>
    ) : (
      <mark key={k} className="ws-result-hit">
        {p.m}
      </mark>
    ),
  );
}

function BackIcon() {
  return (
    <svg
      width="13"
      height="13"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      <polyline points="15 18 9 12 15 6" />
    </svg>
  );
}

function ChevronRightIcon() {
  return (
    <svg
      width="10"
      height="10"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      <polyline points="9 6 15 12 9 18" />
    </svg>
  );
}
