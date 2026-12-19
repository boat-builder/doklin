// The filter bar under a folder's header (docs/drive-plan.md, *What the apps
// show*): a box "Filter Brand" — words, and the search's typed tokens
// (`status:Final`, `due:<friday`, `owner:me`) — and four chips, Type, Tag,
// Person (who edited it last) and Edited (when). A filter looks in the
// folder and everything beneath it, as one flat grid or list with each
// file's place; a switch widens it to the whole Drive.
//
// Nothing is kept: the folder beside it (DriveView.tsx) clears the filter
// when its folder changes. What is found is the worker's to say
// (`Drive.search`, one page of it); nothing here matches a file itself.
// The chips' menus are the tags' own (TagsRow.tsx), so a tag is picked here
// as it is on a note.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { backend } from "./backend";
import { isoDay, plus, todayHere } from "./docDates";
import { whereOf, type DriveFile, type DriveFound, type DriveKind, type DriveSearch } from "./drive";
import { DriveIcon } from "./DriveIcons";
import type { DriveNames } from "./drivePeople";
import {
  ANYONE,
  ANY_DAY,
  ANY_TAGS,
  ANY_TIME,
  ANY_TYPE,
  ANY_VALUE,
  CLEAR_FILTERS,
  DAY_NEXT_7,
  DAY_TODAY_OR_BEFORE,
  EDITED_SPANS,
  FILTER_AGENTS,
  FILTER_EDITED,
  FILTER_LABEL,
  FILTER_ME,
  FILTER_PERSON,
  FILTER_TAG,
  FILTER_TYPE,
  KIND_NAMES,
  LAST_EDITED,
  LAST_EDITED_BY,
  SCOPE_LABEL,
  TAGS,
  WHOLE_DRIVE,
  clearFilter,
  editedChip,
  filterHint,
  foundCount,
  personChip,
  scopeHere,
  tagChip,
  typeChip,
} from "./driveWords";
import { TagMenu, TagMenuItem } from "./TagsRow";
import { AUTO_NAMES, isAutoTag, searchQuery, type TagDef } from "./tags";

/** When a file was last edited, as the Edited chip offers it: today, or in
 *  the days up to it. */
export type EditedSpan = keyof typeof EDITED_SPANS;
const SPAN_DAYS: Record<EditedSpan, number> = { today: 0, week: 7, month: 30 };

/** What the bar asks for. `tag`: the tag picked, what its chip says of the
 *  value (null: any), and the filters that ask for it. `by`: who edited the
 *  file last, by member id ("me" for whoever asks). `whole`: the whole
 *  Drive, where the folder and what is beneath it found too little. */
export type DriveFilter = {
  q: string;
  kind: DriveKind | null;
  tag: { name: string; shown: string | null; where: string[] } | null;
  by: { id: string; name: string } | null;
  when: EditedSpan | null;
  whole: boolean;
};

export const NO_FILTER: DriveFilter = { q: "", kind: null, tag: null, by: null, when: null, whole: false };

/** Whether the bar asks for anything: then the folder shows what was found. */
export const filtering = (f: DriveFilter): boolean => f.q.trim() !== "" || f.kind !== null || f.tag !== null || f.by !== null || f.when !== null;

/** The search a filter is, in the folder `here` (or the whole Drive). The
 *  box's tokens are read as the workspace's search reads them. */
export function askOf(filter: DriveFilter, here: { space: string; folder: string }, list: TagDef[]): DriveSearch {
  const today = todayHere();
  const typed = searchQuery(filter.q, list, today);
  const where = [
    ...typed.tags.map(whereOf),
    ...(filter.tag?.where ?? []),
    // Held to the member id, which says who whatever they are called.
    ...(filter.by ? [whereOf({ name: AUTO_NAMES.editedBy, value: filter.by.id })] : []),
    ...(filter.when ? [whereOf({ name: AUTO_NAMES.edited, value: isoDay(plus(today, -SPAN_DAYS[filter.when])), op: ">=" })] : []),
  ];
  return {
    q: typed.text || undefined,
    where: where.length > 0 ? where : undefined,
    kind: filter.kind ?? undefined,
    within: filter.whole ? undefined : here,
  };
}

const SEARCH_DEBOUNCE_MS = 250;
const errText = (e: unknown): string => (e instanceof Error ? e.message : String(e));

export type DriveFiltered = {
  filter: DriveFilter;
  active: boolean;
  /** What was found for the filter as it is now; null while it is asked. */
  found: DriveFound[] | null;
  /** How many matched past what is listed. */
  more: number;
  error: string | null;
  set: (patch: Partial<DriveFilter>) => void;
  clear: () => void;
  /** Ask again: something found was deleted, moved or tagged here. */
  again: () => void;
  /** A found file's row as it is now. */
  changed: (file: DriveFile) => void;
};

/** A folder's filter and what it finds. `here` is the folder shown (null
 *  where there is none to filter: Shared with me, Recently deleted);
 *  leaving it clears the filter. */
export function useDriveFilter(root: string, here: { space: string; folder: string } | null, list: TagDef[]): DriveFiltered {
  const drive = backend.drive;
  const [filter, setFilter] = useState<DriveFilter>(NO_FILTER);
  const [result, setResult] = useState<{ key: string; found: DriveFound[]; more: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [turn, setTurn] = useState(0);
  const at = here ? `${here.space}|${here.folder}` : null;

  // Another folder: nothing of the last one's filter stays.
  useEffect(() => {
    setFilter(NO_FILTER);
    setResult(null);
    setError(null);
  }, [at]);

  const active = here !== null && filtering(filter);
  const ask = useMemo(() => (active && here ? askOf(filter, here, list) : null), [active, filter, here?.space, here?.folder, list]); // eslint-disable-line react-hooks/exhaustive-deps
  const key = ask ? JSON.stringify(ask) : null;

  useEffect(() => {
    if (!drive || !ask || key === null) {
      // Cleared: what it found is not the next filter's.
      setResult(null);
      setError(null);
      return;
    }
    let live = true;
    const handle = window.setTimeout(() => {
      void drive.search(root, ask).then(
        (answer) => {
          if (!live) return;
          setResult({ key, found: answer.files, more: answer.more });
          setError(null);
        },
        (e) => live && setError(errText(e)),
      );
    }, SEARCH_DEBOUNCE_MS);
    return () => {
      live = false;
      window.clearTimeout(handle);
    };
    // `key` says the ask.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [drive, root, key, turn]);

  const set = useCallback((patch: Partial<DriveFilter>) => setFilter((prev) => ({ ...prev, ...patch })), []);
  const clear = useCallback(() => setFilter(NO_FILTER), []);
  const again = useCallback(() => setTurn((n) => n + 1), []);
  const changed = useCallback(
    (file: DriveFile) =>
      setResult((prev) => (prev ? { ...prev, found: prev.found.map((f) => (f.id === file.id ? { ...f, ...file } : f)) } : prev)),
    [],
  );

  // What the last ask found stays up while the next is asked, so the grid
  // does not blink between two letters.
  const found = active && result ? result.found : null;
  return { filter, active, found, more: active && result ? result.more : 0, error: active ? error : null, set, clear, again, changed };
}

/* ---------- The bar ---------- */

type MenuState = { chip: "kind" | "tag" | "by" | "when"; tag: string | null; x: number; y: number };

const MENU_W = 228;

export default function DriveFilterBar({
  filtered,
  hereName,
  top,
  list,
  names,
}: {
  filtered: DriveFiltered;
  /** The folder shown, in words: "Brand". */
  hereName: string;
  /** It is its section's top: "All of Library". */
  top: boolean;
  list: TagDef[];
  names: DriveNames;
}) {
  const { filter, set } = filtered;
  const [menu, setMenu] = useState<MenuState | null>(null);
  const chipsRef = useRef<HTMLDivElement>(null);
  const close = () => setMenu(null);
  const pick = (patch: Partial<DriveFilter>) => {
    close();
    set(patch);
  };
  const toggle = (chip: MenuState["chip"]) => (e: React.MouseEvent<HTMLButtonElement>) => {
    if (menu?.chip === chip) return close();
    const r = e.currentTarget.getBoundingClientRect();
    setMenu({ chip, tag: null, x: Math.min(r.left, window.innerWidth - MENU_W - 8), y: r.bottom + 4 });
  };

  // The tags a file can hold: the list's, without the automatic four.
  const tags = useMemo(() => list.filter((d) => !isAutoTag(d)), [list]);
  const kinds = Object.keys(KIND_NAMES) as DriveKind[];
  const people = names.people.filter((p) => p.id !== names.me);
  const today = todayHere();

  const chips: { chip: MenuState["chip"]; name: string; on: string | null; clear: Partial<DriveFilter> }[] = [
    { chip: "kind", name: FILTER_TYPE, on: filter.kind ? typeChip(KIND_NAMES[filter.kind]) : null, clear: { kind: null } },
    { chip: "tag", name: FILTER_TAG, on: filter.tag ? tagChip(filter.tag.name, filter.tag.shown) : null, clear: { tag: null } },
    { chip: "by", name: FILTER_PERSON, on: filter.by ? personChip(filter.by.name) : null, clear: { by: null } },
    { chip: "when", name: FILTER_EDITED, on: filter.when ? editedChip(EDITED_SPANS[filter.when]) : null, clear: { when: null } },
  ];

  /** A tag's own menu: any value, then its values, a date's spans, or people. */
  const tagChoices = (def: TagDef) => {
    const now = filter.tag?.name === def.name ? filter.tag : null;
    const item = (shown: string | null, label: string, where: string[]) => (
      <TagMenuItem key={label} checked={now !== null && now.shown === shown} onClick={() => pick({ tag: { name: def.name, shown, where } })}>
        {label}
      </TagMenuItem>
    );
    const any = (label: string) => item(null, label, [whereOf({ name: def.name, value: null })]);
    if (def.kind === "date") {
      const day = isoDay(today);
      return [
        any(ANY_DAY),
        item(DAY_TODAY_OR_BEFORE, DAY_TODAY_OR_BEFORE, [whereOf({ name: def.name, value: day, op: "<=" })]),
        item(DAY_NEXT_7, DAY_NEXT_7, [
          whereOf({ name: def.name, value: day, op: ">=" }),
          whereOf({ name: def.name, value: isoDay(plus(today, 7)), op: "<=" }),
        ]),
      ];
    }
    if (def.kind === "person") {
      return [
        any(ANYONE),
        item(FILTER_ME, FILTER_ME, [whereOf({ name: def.name, value: "me" })]),
        ...people.map((p) => item(p.name, p.name, [whereOf({ name: def.name, value: p.name })])),
      ];
    }
    return [any(ANY_VALUE), ...def.values.map((v) => item(v, v, [whereOf({ name: def.name, value: v })]))];
  };

  const menuTag = menu?.chip === "tag" && menu.tag !== null ? tags.find((d) => d.name === menu.tag) : undefined;

  return (
    <div className="drive-filter" role="search" aria-label={FILTER_LABEL} data-testid="drive-filter">
      <label className="drive-filter-box">
        <DriveIcon name="search" className="drive-muted" />
        <input
          type="text"
          value={filter.q}
          placeholder={filterHint(hereName)}
          aria-label={filterHint(hereName)}
          spellCheck={false}
          autoComplete="off"
          data-testid="drive-filter-box"
          onChange={(e) => set({ q: e.target.value })}
          onKeyDown={(e) => {
            // The box's own: Esc empties it, and the folder's keys stay the folder's.
            if (e.key === "Escape" && filter.q !== "") {
              e.preventDefault();
              e.stopPropagation();
              set({ q: "" });
            }
          }}
        />
      </label>
      <div className="drive-filter-chips" ref={chipsRef}>
        {chips.map((c) => (
          <span key={c.chip} className={`drive-fchip${c.on ? " is-on" : ""}`}>
            <button
              type="button"
              aria-haspopup="menu"
              aria-expanded={menu?.chip === c.chip}
              data-testid={`drive-filter-${c.chip}`}
              onClick={toggle(c.chip)}
            >
              {c.on ?? c.name}
              {!c.on && <DriveIcon name="caret" size={12} />}
            </button>
            {c.on && (
              <button type="button" className="drive-fchip-x" aria-label={clearFilter(c.name)} title={clearFilter(c.name)} onClick={() => pick(c.clear)}>
                <DriveIcon name="x" size={12} />
              </button>
            )}
          </span>
        ))}
        {menu?.chip === "kind" && (
          <TagMenu at={menu} holder={chipsRef} label={FILTER_TYPE} width={MENU_W} onClose={close}>
            <TagMenuItem checked={filter.kind === null} onClick={() => pick({ kind: null })}>
              {ANY_TYPE}
            </TagMenuItem>
            <div className="tag-menu-rule" role="separator" />
            {kinds.map((kind) => (
              <TagMenuItem key={kind} checked={filter.kind === kind} onClick={() => pick({ kind })}>
                {KIND_NAMES[kind]}
              </TagMenuItem>
            ))}
          </TagMenu>
        )}
        {menu?.chip === "tag" && !menuTag && (
          <TagMenu key="tags" at={menu} holder={chipsRef} label={TAGS} width={MENU_W} onClose={close}>
            <TagMenuItem checked={filter.tag === null} onClick={() => pick({ tag: null })}>
              {ANY_TAGS}
            </TagMenuItem>
            {tags.length > 0 && <div className="tag-menu-rule" role="separator" />}
            {tags.map((d) => (
              <TagMenuItem key={d.name} checked={filter.tag?.name === d.name} onClick={() => setMenu({ ...menu, tag: d.name })}>
                {d.name}
                <span className="tag-menu-more" aria-hidden>
                  ›
                </span>
              </TagMenuItem>
            ))}
          </TagMenu>
        )}
        {menu?.chip === "tag" && menuTag && (
          <TagMenu key={`tag:${menuTag.name}`} at={menu} holder={chipsRef} label={menuTag.name} width={MENU_W} onClose={close}>
            <TagMenuItem onClick={() => setMenu({ ...menu, tag: null })}>
              <span className="tag-menu-back" aria-hidden>
                ‹
              </span>
              {menuTag.name}
            </TagMenuItem>
            <div className="tag-menu-rule" role="separator" />
            {tagChoices(menuTag)}
          </TagMenu>
        )}
        {menu?.chip === "by" && (
          <TagMenu at={menu} holder={chipsRef} label={LAST_EDITED_BY} width={MENU_W} onClose={close}>
            <div className="tag-menu-head">{LAST_EDITED_BY}</div>
            <TagMenuItem checked={filter.by === null} onClick={() => pick({ by: null })}>
              {ANYONE}
            </TagMenuItem>
            <TagMenuItem checked={filter.by?.id === "me"} onClick={() => pick({ by: { id: "me", name: FILTER_ME } })}>
              {FILTER_ME}
            </TagMenuItem>
            {people.map((p) => (
              <TagMenuItem key={p.id} checked={filter.by?.id === p.id} onClick={() => pick({ by: { id: p.id, name: p.name } })}>
                {p.name}
              </TagMenuItem>
            ))}
            {names.agents.length > 0 && <div className="tag-menu-head">{FILTER_AGENTS}</div>}
            {names.agents.map((a) => (
              <TagMenuItem key={a.id} checked={filter.by?.id === a.id} onClick={() => pick({ by: { id: a.id, name: names.plain(a.id) } })}>
                {names.plain(a.id)}
              </TagMenuItem>
            ))}
          </TagMenu>
        )}
        {menu?.chip === "when" && (
          <TagMenu at={menu} holder={chipsRef} label={LAST_EDITED} width={MENU_W} onClose={close}>
            <div className="tag-menu-head">{LAST_EDITED}</div>
            <TagMenuItem checked={filter.when === null} onClick={() => pick({ when: null })}>
              {ANY_TIME}
            </TagMenuItem>
            {(Object.keys(EDITED_SPANS) as EditedSpan[]).map((span) => (
              <TagMenuItem key={span} checked={filter.when === span} onClick={() => pick({ when: span })}>
                {EDITED_SPANS[span]}
              </TagMenuItem>
            ))}
          </TagMenu>
        )}
      </div>
      {filtered.active && (
        <div className="drive-filter-said" data-testid="drive-filter-said">
          <strong aria-live="polite" data-testid="drive-filter-count">
            {filtered.found === null ? "" : foundCount(filtered.found.length, filtered.more)}
          </strong>
          <div className="drive-seg" role="group" aria-label={SCOPE_LABEL}>
            <button type="button" className={filter.whole ? "" : "is-on"} aria-pressed={!filter.whole} data-testid="drive-filter-here" onClick={() => set({ whole: false })}>
              {scopeHere(hereName, top)}
            </button>
            <button type="button" className={filter.whole ? "is-on" : ""} aria-pressed={filter.whole} data-testid="drive-filter-whole" onClick={() => set({ whole: true })}>
              {WHOLE_DRIVE}
            </button>
          </div>
          <span className="drive-filter-gap" />
          <button type="button" className="drive-btn is-ghost" data-testid="drive-filter-clear" onClick={filtered.clear}>
            {CLEAR_FILTERS}
          </button>
        </div>
      )}
    </div>
  );
}
