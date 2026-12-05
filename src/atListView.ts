// The list an `@` opens, on screen: the rows `atRows` offers (src/atList.ts)
// under their groups, the one chosen marked, and a line for when there is
// nothing to offer. One list for every place an `@` is typed: a note's text
// (src/mentionMenu.ts) and a comment's box (src/CommentsRail.tsx). Whoever
// opens it says where it goes and hears what was picked; choosing a row
// with the keyboard is theirs, the pointer's is here.
//
// The iPhone's note draws its list with this code, in the editor's page.
// Its comment fields are the app's own, and draw theirs in SwiftUI (`AtRows`,
// ios/Doklin/CommentsView.swift) from a port of what a row says (`show`,
// `folderWithin`: `AtList.words`,
// ios/DoklinKit/Sources/DoklinKit/Markdown/AtList.swift): change both.

import { AT_GROUP, type AtRow } from "./atList";
import { documentName, sectionName, whoCanOpen, type ShareNamed } from "./docLinks";

/** Where the list goes: beside a place on screen (below it, or above when
 *  there is no room below), or above an on-screen keyboard (the iPhone). */
export type AtAnchor = { left: number; top: number; bottom: number } | "keyboard";

/** What a document's row says of where it is, for the document the `@` was
 *  typed in: its own section, the workspace's name, and what is shared, by
 *  its section's id. Null where that document has no place in a workspace. */
export type AtAmong = { section: string | null; workspace: string; shares?: ReadonlyMap<string, ShareNamed> } | null;

export type AtHost = {
  /** Where the list goes now; null when there is nowhere. */
  anchor: () => AtAnchor | null;
  /** A row was clicked or tapped. */
  pick: (row: AtRow) => void;
  /** The pointer moved onto the row at `index`. */
  point: (index: number) => void;
  /** A comment's box's list, which the note's own is told from. */
  forComment?: boolean;
};

/** A document's folder below the one at the top of the workspace: "GTM" for
 *  `Library/GTM/launch-plan.md`, "Finance" for
 *  `Shared with me/Finance/budget.md`. */
function folderWithin(path: string): string {
  const parts = path.split("/").slice(0, -1);
  const skip = ["Library", "My files", "Shared with me"].includes(parts[0]) ? 1 : 0;
  return parts.slice(skip).join("/");
}

export class AtListView {
  private readonly el: HTMLDivElement;
  /** Where the pointer last was over the list. The pointer chooses a row
   *  only by moving: a list that opens, or is drawn again, under a pointer
   *  at rest leaves the choice with the keyboard. */
  private pointer: { x: number; y: number } | null = null;
  private readonly reposition = () => this.place();

  constructor(private readonly host: AtHost) {
    this.el = document.createElement("div");
    this.el.className = host.forComment ? "doc-mention-menu for-comment" : "doc-mention-menu";
    this.el.setAttribute("role", "listbox");
    this.el.hidden = true;
    // A press on a row must not take the caret out of what is being typed.
    this.el.addEventListener("mousedown", (e) => e.preventDefault());
    document.body.appendChild(this.el);
    document.addEventListener("scroll", this.reposition, true);
    window.visualViewport?.addEventListener("resize", this.reposition);
    window.visualViewport?.addEventListener("scroll", this.reposition);
  }

  /** Show `rows`, the one at `selected` chosen; with no rows, `none`. */
  show(rows: AtRow[], selected: number, none: string | null, among: AtAmong) {
    const parts: HTMLElement[] = [];
    const drawn = rows.map((found, i) => {
      const before = rows[i - 1];
      if (before?.kind !== found.kind) {
        const group = document.createElement("div");
        group.className = "group";
        group.textContent = AT_GROUP[found.kind];
        parts.push(group);
      } else if (found.kind === "person" && before.kind === "person" && before.opens && !found.opens) {
        // Above the line, the people who can open the document.
        const rule = document.createElement("div");
        rule.className = "rule";
        rule.setAttribute("role", "separator");
        parts.push(rule);
      }
      const row = document.createElement("div");
      row.className = i === selected ? "row selected" : "row";
      row.dataset.kind = found.kind;
      row.setAttribute("role", "option");
      row.setAttribute("aria-selected", String(i === selected));
      const line = row.appendChild(document.createElement("div"));
      line.className = "line";
      const name = line.appendChild(document.createElement("span"));
      name.className = "name";
      const where = line.appendChild(document.createElement("span"));
      where.className = "where";
      if (found.kind === "date") {
        name.textContent = found.offer.label;
        where.textContent = found.offer.hint === found.offer.label ? "" : found.offer.hint;
      } else if (found.kind === "person") {
        name.textContent = found.person.name;
        if (!found.opens) where.textContent = "can't open this";
      } else {
        const doc = found.doc;
        name.textContent = documentName(doc.path);
        where.textContent = folderWithin(doc.path);
        if (among && doc.section !== among.section) {
          const section = line.appendChild(document.createElement("span"));
          section.className = "section";
          section.textContent = sectionName(doc.path);
          if (doc.section !== null) {
            const who = row.appendChild(document.createElement("div"));
            who.className = "who";
            who.textContent = whoCanOpen(doc, among.workspace, among.shares?.get(doc.section) ?? null);
          }
        }
      }
      row.addEventListener("mousemove", (e) => {
        const was = this.pointer;
        this.pointer = { x: e.clientX, y: e.clientY };
        // The first the list hears of the pointer, or the list moving
        // under it: a browser says so with the pointer where it was.
        if (!was || (was.x === e.clientX && was.y === e.clientY)) return;
        this.host.point(i);
      });
      row.addEventListener("click", () => this.host.pick(found));
      parts.push(row);
      return row;
    });
    if (drawn.length === 0 && none !== null) {
      const said = document.createElement("div");
      said.className = "none";
      said.textContent = none;
      parts.push(said);
    }
    this.el.replaceChildren(...parts);
    this.el.hidden = false;
    // The chosen row in view, without scrolling anything but the list.
    const row = drawn[selected];
    if (row && this.el.scrollHeight > this.el.clientHeight) {
      const top = selected === 0 ? 0 : row.offsetTop;
      if (top < this.el.scrollTop) this.el.scrollTop = top;
      else if (row.offsetTop + row.offsetHeight > this.el.scrollTop + this.el.clientHeight) {
        this.el.scrollTop = row.offsetTop + row.offsetHeight - this.el.clientHeight;
      }
    }
    this.place();
  }

  private place() {
    if (this.el.hidden) return;
    const at = this.host.anchor();
    if (at === null) return;
    if (at === "keyboard") {
      // Above the keyboard: the bottom of what is left of the screen.
      const vv = window.visualViewport;
      const bottom = vv ? vv.offsetTop + vv.height : window.innerHeight;
      this.el.style.left = "8px";
      this.el.style.right = "8px";
      this.el.style.top = `${Math.max(8, bottom - this.el.offsetHeight - 8)}px`;
      return;
    }
    const height = this.el.offsetHeight;
    const below = at.bottom + 4;
    const top = below + height > window.innerHeight - 8 ? Math.max(8, at.top - height - 4) : below;
    this.el.style.top = `${top}px`;
    this.el.style.left = `${Math.max(8, Math.min(at.left, window.innerWidth - this.el.offsetWidth - 8))}px`;
  }

  hide() {
    if (this.el.hidden) return;
    this.el.hidden = true;
    this.el.replaceChildren();
    this.pointer = null;
  }

  destroy() {
    document.removeEventListener("scroll", this.reposition, true);
    window.visualViewport?.removeEventListener("resize", this.reposition);
    window.visualViewport?.removeEventListener("scroll", this.reposition);
    this.el.remove();
  }
}
