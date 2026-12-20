// A note's tags, right below its title: a chip per tag, in the list's order,
// and *+ Tag*. A chip's menu sets the value (a date tag's, a day: the
// calendar of DayPicker.tsx; a person tag's, a person of the workspace,
// those who can open the note first), removes the tag or opens the tag's
// editor; *+ Tag* offers the tags the note doesn't have and *New tag…*. A
// date tag's chip says its day as "Dec 20"; a person tag's, whom its record
// names by their name now, grey once they were removed. An automatic tag
// the list shows (Created, Created by, Edited, Edited by) is a chip nobody
// sets, from the note's facts. The rest of the block, when there is any, is
// a closed *Frontmatter* disclosure under the chips, as the file has it.
//
// A Drive file takes the same row (`file`, docs/drive.md, *Tags,
// descriptions and search*): its tags are rows the worker answers, never
// lines of a text, so the row is handed them as they are; whom a person
// tag names is on its row; and the automatic four are the panel's Created
// and Edited, never chips.
//
// Nothing here writes. The host does (App.tsx: through the save path; a
// file's panel, DriveDetails.tsx: through the Drive), and the rules are
// src/tags.ts's.

import { useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { agoOrDay } from "./cloud";
import { DayPicker } from "./DayPicker";
import { CANT_OPEN_FILE_HINT } from "./driveWords";
import { useDismiss } from "./dismiss";
import { todayHere } from "./docDates";
import { foldName, peopleFor, shownPerson, type Person } from "./docPeople";
import { splitFrontmatter } from "./frontmatter";
import type { PersonRecord } from "./metaFile";
import {
  hasOtherFrontmatter,
  isAutoTag,
  noteTags,
  taggedPeople,
  tagShown,
  type DocFacts,
  type NoteTag,
  type TagDef,
} from "./tags";

/** What an automatic tag's chip says: the note's facts, and whom an id
 *  names ("you", a person's or an agent's name, or null). */
export type RowFacts = { facts: DocFacts | null; nameOf: (id: string | null) => string | null };

/** An automatic tag's value for a note, as its chip says it; null when its
 *  facts don't say. */
function autoShown(def: TagDef, auto: RowFacts): string | null {
  const f = auto.facts;
  if (!f) return null;
  switch (def.kind) {
    case "created":
      return f.created === null ? null : agoOrDay(f.created);
    case "edited":
      return f.edited === null ? null : agoOrDay(f.edited);
    case "createdBy":
      return auto.nameOf(f.createdBy);
    case "editedBy":
      return auto.nameOf(f.editedBy);
    default:
      return null;
  }
}

/** A Drive file's tag as its row is answered: a note's, and on a person
 *  tag's the member id it holds (`DriveTag`, cloud-worker/src/wire.ts). */
export type FileTag = NoteTag & { person?: string };

/** Whom the note's person tags can name, and by which records they do. */
export type RowPeople = {
  /** The workspace's people, the removed among them. */
  list: Person[];
  /** Who can open the note (null: everyone). */
  readers: ReadonlySet<string> | null;
  /** The note's person records, which say whom a tag's name means. */
  records: PersonRecord[];
  /** A person picked for a tag: the host files their record and sets the
   *  tag to their name. */
  onPick?: (tag: string, person: Person) => void;
};

/** A person tag's menu: a field to find somebody, then the people it
 *  finds, those who can open the note first, whom the note names checked.
 *  A name two people have says so, and so does somebody who can't open the
 *  note: picking them offers to share it. */
function PersonPicker({
  people,
  current,
  cantOpen,
  onPick,
}: {
  people: RowPeople;
  current: string | null;
  /** What is said of somebody who can't open what is tagged. */
  cantOpen: string;
  onPick: (person: Person) => void;
}) {
  const [query, setQuery] = useState("");
  const offered = useMemo(() => peopleFor(query, people.list, people.readers).slice(0, 30), [query, people]);
  const twice = useMemo(() => {
    const seen = new Map<string, number>();
    for (const p of people.list) if (!p.gone) seen.set(foldName(p.name), (seen.get(foldName(p.name)) ?? 0) + 1);
    return seen;
  }, [people]);
  return (
    <>
      <input
        className="modal-field-input tag-menu-find"
        data-testid="tag-person-find"
        value={query}
        placeholder="Find a person"
        spellCheck={false}
        onChange={(e) => setQuery(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && offered[0]) {
            e.preventDefault();
            onPick(offered[0].person);
          }
        }}
      />
      {offered.length === 0 && <div className="tag-menu-none">Nobody here is called that.</div>}
      {offered.map(({ person, opens }) => (
        <TagMenuItem key={person.id} checked={person.id === current} onClick={() => onPick(person)}>
          {person.name}
          {(twice.get(foldName(person.name)) ?? 0) > 1 ? (
            <span className="tag-menu-hint">two have this name</span>
          ) : (
            !opens && <span className="tag-menu-hint">{cantOpen}</span>
          )}
        </TagMenuItem>
      ))}
    </>
  );
}

type MenuState =
  | { kind: "chip"; tag: NoteTag; x: number; y: number }
  | { kind: "add"; open: string | null; x: number; y: number };

const MENU_W = 220;
/** A menu with a date tag's calendar in it. */
const DAY_MENU_W = 252;

function placeUnder(el: HTMLElement): { x: number; y: number } {
  const r = el.getBoundingClientRect();
  return { x: Math.min(r.left, window.innerWidth - DAY_MENU_W - 8), y: r.bottom + 4 };
}

/** ↑ and ↓ move between a menu's items; a calendar keeps its own keys. */
function menuKeys(e: KeyboardEvent<HTMLDivElement>) {
  if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
  if ((e.target as HTMLElement).closest("[data-own-keys]")) return;
  e.preventDefault();
  const items = [...e.currentTarget.querySelectorAll<HTMLButtonElement>("button:not(:disabled)")];
  const at = items.indexOf(document.activeElement as HTMLButtonElement);
  const next = e.key === "ArrowDown" ? (at + 1) % items.length : (at - 1 + items.length) % items.length;
  items[next]?.focus();
}

export function TagMenu({
  at,
  holder,
  label,
  width = MENU_W,
  onClose,
  children,
}: {
  at: { x: number; y: number };
  width?: number;
  /** What a press inside doesn't close it for: the row with its trigger. */
  holder: React.RefObject<HTMLElement | null>;
  label: string;
  onClose: () => void;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  // Drawn over the page, apart from its row: a note's row stands in its
  // editor (src/noteHead.ts), where the note's look, and a view's layout,
  // would reach a menu. A press in the row is the row's own.
  useDismiss(onClose, ref, true, holder);
  // Opened (each level of *+ Tag*'s is a menu of its own): kept on screen,
  // and its first item focused.
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    if (r.bottom > window.innerHeight - 8) el.style.top = `${Math.max(8, window.innerHeight - r.height - 8)}px`;
    // A date tag's calendar: its field for words first.
    (el.querySelector<HTMLElement>("input") ?? el.querySelector<HTMLElement>("button:not(:disabled)"))?.focus();
  }, []);
  return createPortal(
    <div
      ref={ref}
      className="tree-context-menu tag-menu"
      role="menu"
      aria-label={label}
      style={{ left: at.x, top: at.y, width }}
      onKeyDown={menuKeys}
    >
      {children}
    </div>,
    document.body,
  );
}

function Check({ on }: { on: boolean }) {
  return (
    <span className="tag-menu-check" aria-hidden>
      {on && (
        <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
          <path d="M3.5 8.4l3 3 6-6.8" />
        </svg>
      )}
    </span>
  );
}

export function TagMenuItem({
  children,
  onClick,
  danger,
  disabled,
  checked,
}: {
  children: ReactNode;
  onClick?: () => void;
  danger?: boolean;
  disabled?: boolean;
  checked?: boolean;
}) {
  return (
    <button
      role={checked === undefined ? "menuitem" : "menuitemradio"}
      aria-checked={checked}
      className={`sidebar-menu-item tag-menu-item ${danger ? "is-danger" : ""}`}
      disabled={disabled}
      onClick={onClick}
    >
      {checked !== undefined && <Check on={checked} />}
      <span className="tag-menu-label">{children}</span>
    </button>
  );
}

export function TagsRow({
  head,
  file,
  list,
  readOnly,
  onSet,
  onNewTag,
  onEditTag,
  addToken,
  people,
  auto,
}: {
  /** The note's frontmatter block, both fences included ("" for none, and
   *  for a file). */
  head: string;
  /** A Drive file's tags, in place of a note's block: the listed ones, as
   *  the list spells them. */
  file?: readonly FileTag[];
  list: TagDef[];
  readOnly: boolean;
  /** Give the note `value` for the tag (spelled as the list spells both), or
   *  clear it. */
  onSet?: (name: string, value: string | null) => void;
  onNewTag?: () => void;
  onEditTag?: (name: string) => void;
  /** Bumped to open *+ Tag*'s menu (the Edit menu's *Add Tag…*). Every
   *  pane gets the same token: a read-only row takes a bump in and opens
   *  nothing, so a pane promoted later doesn't read the token it then sees
   *  as a new one. */
  addToken?: number;
  /** Whom person tags name; absent where the note is in no section. */
  people?: RowPeople;
  /** The note's facts, for the automatic tags the list shows; absent where
   *  nothing says them (a version, a folder that doesn't sync). */
  auto?: RowFacts;
}) {
  const tags = useMemo((): NoteTag[] => (file ? file.map(({ name, value, known }) => ({ name, value, known })) : noteTags(head, list)), [head, file, list]);
  // The chips in the list's order: the note's tags, and the automatic ones
  // the list shows that its facts say.
  const chips = list.flatMap((d): ({ tag: NoteTag } | { auto: TagDef; value: string })[] => {
    if (isAutoTag(d)) {
      const value = auto ? autoShown(d, auto) : null;
      return value === null ? [] : [{ auto: d, value }];
    }
    const tag = tags.find((t) => t.name === d.name);
    return tag ? [{ tag }] : [];
  });
  const tagged = useMemo(
    () => (file ? new Map(file.flatMap((t) => (t.person === undefined ? [] : [[t.name, t.person] as const]))) : taggedPeople(head, list, people?.records ?? [])),
    [head, file, list, people],
  );
  // A person tag's chip: whom its record names, by their name now.
  const personOf = (t: NoteTag) => {
    const member = tagged.get(t.name);
    return member === undefined ? null : shownPerson(member, t.value, people?.list ?? null);
  };
  const today = todayHere();
  const defOf = (name: string) => list.find((d) => d.name === name);
  const other = useMemo(() => hasOtherFrontmatter(head, list), [head, list]);
  const [menu, setMenu] = useState<MenuState | null>(null);
  const rowRef = useRef<HTMLDivElement>(null);
  const addRef = useRef<HTMLButtonElement>(null);

  // The Edit menu's *Add Tag…*: the menu opens under *+ Tag*.
  const seenToken = useRef(addToken);
  useLayoutEffect(() => {
    if (addToken === seenToken.current) return;
    seenToken.current = addToken;
    if (!readOnly && addRef.current) setMenu({ kind: "add", open: null, ...placeUnder(addRef.current) });
  }, [addToken, readOnly]);

  const close = () => setMenu(null);
  const set = (name: string, value: string | null) => {
    close();
    onSet?.(name, value);
  };
  const pick = (name: string, person: Person) => {
    close();
    people?.onPick?.(name, person);
  };
  const menuWidth = (def: TagDef | undefined) => (def?.kind === "date" || def?.kind === "person" ? DAY_MENU_W : MENU_W);
  // What a menu offers for a tag: its values, a day, or a person.
  const choices = (def: TagDef, current: NoteTag | null) =>
    def.kind === "date" ? (
      <DayPicker value={current?.known ? current.value : null} today={today} onPick={(day) => set(def.name, day)} />
    ) : def.kind === "person" ? (
      people?.onPick ? (
        <PersonPicker
          people={people}
          current={current ? (tagged.get(def.name) ?? null) : null}
          cantOpen={file ? CANT_OPEN_FILE_HINT : "can't open this note"}
          onPick={(p) => pick(def.name, p)}
        />
      ) : (
        <div className="tag-menu-none">Nobody to pick here: the note is in no section.</div>
      )
    ) : (
      def.values.map((v) => (
        <TagMenuItem key={v} checked={current !== null && current.known && v === current.value} onClick={() => set(def.name, v)}>
          {v}
        </TagMenuItem>
      ))
    );
  // The automatic tags are every note's already: nobody adds one.
  const missing = list.filter((d) => !isAutoTag(d) && !tags.some((t) => t.name === d.name));
  const editable = !readOnly && onSet !== undefined;

  // Read-only with nothing to show, the row still takes its room: the other
  // pane is promoted on a press, and a row appearing then would move the
  // note under the pointer, so the click lands somewhere else (a link in it
  // never followed).
  return (
    <div className={`doc-tags${file ? " is-file" : ""}`} ref={rowRef} data-testid="doc-tags">
      <div className={`doc-tags-row ${chips.length === 0 ? "is-empty" : ""}`}>
        {chips.map((chip) => {
          if ("auto" in chip) {
            return (
              <span
                key={chip.auto.name}
                className="tag-chip is-auto"
                data-testid={`tag-chip-${chip.auto.name}`}
                title={`${chip.auto.name}: every document has it, and nobody sets it.`}
              >
                <span className="tag-chip-name">{chip.auto.name}</span>
                <span className="tag-chip-value">{chip.value}</span>
              </span>
            );
          }
          const t = chip.tag;
          const person = personOf(t);
          return (
          <button
            key={t.name}
            className={`tag-chip ${t.known ? "" : "is-unknown"} ${person?.gone ? "is-gone" : ""}`}
            data-testid={`tag-chip-${t.name}`}
            disabled={!editable}
            aria-haspopup={editable ? "menu" : undefined}
            aria-expanded={editable ? menu?.kind === "chip" && menu.tag.name === t.name : undefined}
            title={t.known ? undefined : defOf(t.name)?.kind === "date" ? `${t.value} isn't a day.` : `${t.value} isn't one of ${t.name}'s values.`}
            onClick={(e) => {
              if (menu?.kind === "chip" && menu.tag.name === t.name) return close();
              setMenu({ kind: "chip", tag: t, ...placeUnder(e.currentTarget) });
            }}
          >
            <span className="tag-chip-name">{t.name}</span>
            <span className="tag-chip-value">{person ? person.name : tagShown(defOf(t.name), t, today)}</span>
          </button>
          );
        })}
        {editable && (
          <button
            ref={addRef}
            className="tag-add"
            data-testid="tag-add"
            aria-haspopup="menu"
            aria-expanded={menu?.kind === "add"}
            onClick={(e) => {
              if (menu?.kind === "add") return close();
              setMenu({ kind: "add", open: null, ...placeUnder(e.currentTarget) });
            }}
          >
            <svg width="11" height="11" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden>
              <path d="M8 3v10M3 8h10" />
            </svg>
            {chips.length === 0 ? "Add tag" : "Tag"}
          </button>
        )}
      </div>
      {other && (
        <details className="doc-frontmatter-more">
          <summary>Frontmatter</summary>
          <pre aria-label="Frontmatter">{splitFrontmatter(head).inner}</pre>
        </details>
      )}
      {menu?.kind === "chip" && (() => {
        const def = list.find((d) => d.name === menu.tag.name)!;
        return (
          <TagMenu key={`chip:${def.name}`} at={menu} holder={rowRef} label={menu.tag.name} width={menuWidth(def)} onClose={close}>
            {!menu.tag.known && (
              <TagMenuItem checked disabled>
                {menu.tag.value} <span className="tag-menu-hint">{def.kind === "date" ? "not a day" : "not one of the values"}</span>
              </TagMenuItem>
            )}
            {choices(def, menu.tag)}
            <div className="tag-menu-rule" role="separator" />
            <TagMenuItem onClick={() => set(def.name, null)}>Remove</TagMenuItem>
            <TagMenuItem
              onClick={() => {
                close();
                onEditTag?.(def.name);
              }}
            >
              Edit {def.name}…
            </TagMenuItem>
          </TagMenu>
        );
      })()}
      {menu?.kind === "add" && (
        <TagMenu
          key={`add:${menu.open ?? ""}`}
          at={menu}
          holder={rowRef}
          label="Add tag"
          width={menu.open !== null ? menuWidth(defOf(menu.open)) : MENU_W}
          onClose={close}
        >
          {menu.open === null ? (
            <>
              {missing.map((d) => (
                <TagMenuItem key={d.name} onClick={() => setMenu({ ...menu, open: d.name })}>
                  {d.name}
                  <span className="tag-menu-more" aria-hidden>›</span>
                </TagMenuItem>
              ))}
              {missing.length > 0 && <div className="tag-menu-rule" role="separator" />}
              <TagMenuItem
                onClick={() => {
                  close();
                  onNewTag?.();
                }}
              >
                New tag…
              </TagMenuItem>
            </>
          ) : (
            <>
              <TagMenuItem onClick={() => setMenu({ ...menu, open: null })}>
                <span className="tag-menu-back" aria-hidden>‹</span>
                {menu.open}
              </TagMenuItem>
              <div className="tag-menu-rule" role="separator" />
              {defOf(menu.open) && choices(defOf(menu.open)!, null)}
            </>
          )}
        </TagMenu>
      )}
    </div>
  );
}
