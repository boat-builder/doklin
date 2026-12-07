// In-file search for the Milkdown (ProseMirror) editor.
//
// Milkdown is a WYSIWYG editor with no line numbers, so "find in note" is
// implemented as a ProseMirror plugin that highlights every match via inline
// decorations and tracks a "current" match. The React layer drives it through
// transaction meta (set query / next / prev / clear) and reads back the match
// count + current index to render the find bar. Scrolling the current match
// into view is a view concern handled in Editor.tsx (kept out of here so we
// never touch the editor selection and steal focus from the find input).
//
// A find looks through what is on screen: the note, or, while one of its
// tables is shown as a sheet, that table alone (tableSheet.ts).

import { $prose } from "@milkdown/kit/utils";
import { Plugin, PluginKey } from "@milkdown/kit/prose/state";
import type { EditorState } from "@milkdown/kit/prose/state";
import { Decoration, DecorationSet } from "@milkdown/kit/prose/view";
import type { Node as ProseNode } from "@milkdown/kit/prose/model";
import { sheetOf, sheetShown } from "./tableSheet";

export type SearchMatch = { from: number; to: number };
export type SearchInfo = { count: number; current: number };

type SearchState = {
  query: string;
  caseSensitive: boolean;
  /** What the matches were looked for in (`Scope.key`). */
  scope: string;
  matches: SearchMatch[];
  current: number;
  /** The matches as the editor draws them. */
  decorations: DecorationSet;
};

/** What a find looks through, as a stretch of the document, and a name for
 *  it that outlives a change to the note. */
type Scope = { key: string; from: number; to: number };

const NOTE = "note";

// The sheet's plugin is in front of every other (`enableSheets`), so by the
// time this one's state is made for a transaction, the sheet's says what
// that transaction left on screen.
function scopeOf(state: EditorState): Scope {
  if (!sheetShown(state)) return { key: NOTE, from: 0, to: state.doc.content.size };
  const sheet = sheetOf(state);
  // A sheet whose table is gone shows nothing of the note.
  return sheet ? { key: `sheet:${sheet.id}`, from: sheet.pos, to: sheet.pos + sheet.table.nodeSize } : { key: "sheet", from: 0, to: 0 };
}

export type SearchMeta =
  | { kind: "set"; query: string; caseSensitive: boolean }
  | { kind: "next" }
  | { kind: "prev" }
  | { kind: "clear" };

export const searchKey = new PluginKey<SearchState>("doklin-search");

// Hard cap so a 1-character query in a huge doc can't lock up the main thread.
const MAX_MATCHES = 5000;

// Find matches within each text node. Matches that span across marks/nodes
// (e.g. half-bold words) are not found — a deliberate v1 simplicity tradeoff;
// the common case (plain text within a paragraph) works.
function findMatches(
  doc: ProseNode,
  query: string,
  caseSensitive: boolean,
  scope: Scope,
): SearchMatch[] {
  const matches: SearchMatch[] = [];
  if (!query || scope.to <= scope.from) return matches;
  const needle = caseSensitive ? query : query.toLowerCase();
  const len = needle.length;
  doc.nodesBetween(scope.from, scope.to, (node, pos) => {
    if (matches.length >= MAX_MATCHES) return false;
    if (!node.isText || !node.text) return undefined;
    const haystack = caseSensitive ? node.text : node.text.toLowerCase();
    let idx = haystack.indexOf(needle);
    while (idx !== -1) {
      const from = pos + idx;
      matches.push({ from, to: from + len });
      if (matches.length >= MAX_MATCHES) break;
      idx = haystack.indexOf(needle, idx + len);
    }
    return undefined;
  });
  return matches;
}

function buildDecorations(
  doc: ProseNode,
  matches: SearchMatch[],
  current: number,
): DecorationSet {
  if (matches.length === 0) return DecorationSet.empty;
  const decos = matches.map((m, i) =>
    Decoration.inline(m.from, m.to, {
      class: i === current ? "search-match search-match-current" : "search-match",
    }),
  );
  return DecorationSet.create(doc, decos);
}

const EMPTY: SearchState = {
  query: "",
  caseSensitive: false,
  scope: NOTE,
  matches: [],
  current: 0,
  decorations: DecorationSet.empty,
};

/** A find's state: `query` looked for in `scope`, at match `current` (or
 *  the last one, where there are fewer). */
function found(doc: ProseNode, query: string, caseSensitive: boolean, scope: Scope, current: number): SearchState {
  const matches = findMatches(doc, query, caseSensitive, scope);
  const at = matches.length === 0 ? 0 : Math.min(current, matches.length - 1);
  return { query, caseSensitive, scope: scope.key, matches, current: at, decorations: buildDecorations(doc, matches, at) };
}

export function getSearchState(state: EditorState): SearchState | undefined {
  return searchKey.getState(state);
}

export const searchPlugin = $prose(
  () =>
    new Plugin<SearchState>({
      key: searchKey,
      state: {
        init: () => EMPTY,
        apply(tr, value, _oldState, newState) {
          const meta = tr.getMeta(searchKey) as SearchMeta | undefined;
          if (meta?.kind === "clear") return EMPTY;
          if (meta?.kind !== "set" && !value.query) return value;
          const scope = scopeOf(newState);
          if (meta?.kind === "set") return found(newState.doc, meta.query, meta.caseSensitive, scope, 0);
          // Another view of the note is on screen: the find starts again in it.
          if (scope.key !== value.scope) return found(newState.doc, value.query, value.caseSensitive, scope, 0);
          // The doc changed under us (user typed) — re-find so the highlights and
          // count stay accurate, keeping the current index in range.
          if (tr.docChanged) return found(newState.doc, value.query, value.caseSensitive, scope, value.current);
          if (meta && value.matches.length > 0) {
            const count = value.matches.length;
            const current = (value.current + (meta.kind === "next" ? 1 : count - 1)) % count;
            return { ...value, current, decorations: buildDecorations(newState.doc, value.matches, current) };
          }
          return value;
        },
      },
      props: {
        decorations: (state) => searchKey.getState(state)?.decorations ?? null,
      },
    }),
);
