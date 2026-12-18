import { useEffect, useMemo, useRef, useState } from "react";
import { backend, type FileMatches } from "./backend";
import { agoOrDay } from "./cloud";
import { todayHere } from "./docDates";
import type { Person } from "./docPeople";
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
  // Created by's and Edited by's can name an agent too.
  people: Person[];
  agents: Person[];
  me: Person | null;
};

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
  agents,
  me,
}: Props) {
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
  const tagKey = JSON.stringify(withSpans(personFilters(split.tags, tagList, people, me, agents), localSpan));

  // Debounced search whenever the query, case-sensitivity, or workspace changes.
  useEffect(() => {
    const tags = JSON.parse(tagKey) as TagFilter[];
    if (!words && tags.length === 0) {
      setResults([]);
      setMore(0);
      setError(null);
      setLoading(false);
      return;
    }
    setLoading(true);
    let cancelled = false;
    const handle = window.setTimeout(async () => {
      try {
        const res = await backend.documents.search(root, words, byCase && caseSensitive, tags);
        if (cancelled) return;
        setResults(res.files);
        setMore(res.more);
        setError(null);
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
  }, [root, words, tagKey, caseSensitive, byCase]);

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
    const names = new Map([...people, ...agents].map((p) => [p.id, p.name]));
    return (id: string | null): string | null => (id === null ? null : id === me?.id ? "you" : (names.get(id) ?? null));
  }, [people, agents, me]);
  const sortable = results.some((f) => f.facts);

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

      <div className="ws-search-input-row">
        <input
          ref={inputRef}
          className="ws-search-input"
          type="text"
          placeholder="Search in folder"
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

      <div className="sidebar-body ws-search-body">
        {error && <div className="sidebar-message sidebar-message-error">{error}</div>}
        {!error && loading && (
          <div className="sidebar-message">Searching…</div>
        )}
        {!error && !loading && query.trim() && results.length === 0 && (
          <div className="sidebar-message">No results</div>
        )}
        {!error && !loading && results.length > 0 && (
          <>
            <div className="ws-search-summary">
              <span>
                {totals.matches} {totals.matches === 1 ? "result" : "results"} in{" "}
                {totals.files} {totals.files === 1 ? "file" : "files"}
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
