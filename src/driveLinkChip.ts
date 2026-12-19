// A Drive link in a note (docs/drive.md, *What the apps show*, *Links*).
//
// In the note's text it is a named link whose destination is the file's
// Copy link, `[logo.svg](https://doklin.cc/open#…&f=d-…)`: nothing else is
// stored, and the link's mark is Crepe's. Here is what the editor makes of
// one that is of this window's workspace:
//
// - **The chip.** The link's words drawn as a chip with the icon of the
//   file's kind (the worker's word for it, rule 8) and, for a link pinned to
//   a version, "v1" after the name. Decorations only: the document holds
//   the link as it was written.
// - **The card.** Hovering shows the file's thumbnail, its name, "Version 5
//   · Library / Brand" and **Show in Drive**; a pinned link whose file has
//   moved on adds "A newer version exists." A file in Recently deleted says
//   who deleted it, with **Restore**; one that cannot be opened says the one
//   sentence there is for that. Crepe's own link tooltip stays away from a
//   chip.
// - **A paste** of a Copy link makes a named link, its words the file's
//   name (read when it is not known yet); on an empty line the file's
//   block (*Files in notes*; the writing is driveEmbed.ts's).
// - **A file dragged from the Drive** into the note writes the same
//   (`noteUnder`, `dropFileLink`; the drag is DriveView.tsx's).
// - **A link alone on its line** has "Link | Preview" on its card: the
//   switch to the file's block (driveEmbedView.ts has the same, back).
//
// What is known of a link's file is driveLinks.ts's, read when the note
// shows the link and when its card opens. A click on a chip is a link's
// click (src/linkOpen.ts): the app opens the file in the Drive's viewer.
// The link's record in the note's sidecar is src/linkMark.ts's to write.

import type { Mark, Node as ProseNode } from "@milkdown/kit/prose/model";
import { Plugin, PluginKey } from "@milkdown/kit/prose/state";
import { Decoration, DecorationSet, type EditorView } from "@milkdown/kit/prose/view";
import { $prose } from "@milkdown/kit/utils";
import { backend } from "./backend";
import { thumbSrc, viewInNote, type DriveFile } from "./drive";
import { fileOf, insertDriveFile, insertDriveLink, linkAsEmbed, loneDriveLink, wouldEmbed } from "./driveEmbed";
import { DRIVE_ICON_PATHS, noteKindIcon, type DriveIconName } from "./driveIconPaths";
import type { DriveTarget } from "./driveLink";
import { driveLinks } from "./driveLinks";
import {
  DRIVE_LOADING,
  EMBED_CARD,
  EMBED_LINK,
  EMBED_PREVIEW,
  EMBED_SHOW_AS,
  LINK_CANT_OPEN,
  NEWER_EXISTS,
  RESTORE,
  SHOW_IN_DRIVE,
  linkCardLine,
  linkDeletedBody,
  linkDeletedTitle,
  pinnedMark,
} from "./driveWords";

/* ---------- The chip ---------- */

const chipKey = new PluginKey<DecorationSet>("doklin-drive-chip");

/** A mark of the Drive as a picture a chip's `mask` takes: the paths
 *  DriveIcons.tsx draws, in its line. */
const iconUrls = new Map<DriveIconName, string>();
export function iconUrl(name: DriveIconName): string {
  let url = iconUrls.get(name);
  if (!url) {
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16" fill="none" stroke="#000" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="${DRIVE_ICON_PATHS[name]}"/></svg>`;
    url = `url("data:image/svg+xml,${encodeURIComponent(svg)}")`;
    iconUrls.set(name, url);
  }
  return url;
}

/** Each Drive link of this workspace in the document: its pieces of text
 *  (one, unless part of its words is bold or the like), first to last. */
function driveRuns(doc: ProseNode): { href: string; target: DriveTarget; parts: { from: number; to: number }[] }[] {
  const runs: { href: string; target: DriveTarget; mark: Mark; parts: { from: number; to: number }[] }[] = [];
  doc.descendants((node, pos) => {
    if (!node.isText) return;
    const mark = node.marks.find((m) => m.type.name === "link");
    if (!mark) return;
    const last = runs[runs.length - 1];
    const lastPart = last?.parts[last.parts.length - 1];
    if (last && lastPart && lastPart.to === pos && last.mark.attrs.href === mark.attrs.href) {
      last.parts.push({ from: pos, to: pos + node.nodeSize });
      return;
    }
    const href = mark.attrs.href as string;
    const target = driveLinks.ours(href);
    if (target) runs.push({ href, target, mark, parts: [{ from: pos, to: pos + node.nodeSize }] });
  });
  return runs;
}

function chips(doc: ProseNode): DecorationSet {
  if (!driveLinks.home()) return DecorationSet.empty;
  const decos: Decoration[] = [];
  for (const run of driveRuns(doc)) {
    // Read when the note shows the link (rule 9).
    const linked = driveLinks.want(run.target);
    const file = fileOf(linked);
    const gone = linked.state === "deleted" || linked.state === "closed";
    run.parts.forEach((part, i) => {
      const first = i === 0;
      const last = i === run.parts.length - 1;
      decos.push(
        Decoration.inline(part.from, part.to, {
          class: `drive-chip${first ? " is-first" : ""}${last ? " is-last" : ""}${gone ? " is-gone" : ""}`,
          ...(first ? { style: `--drive-chip-icon:${iconUrl(file ? noteKindIcon(file.kind) : "file")}` } : {}),
          ...(last && run.target.version !== null ? { "data-version": pinnedMark(run.target.version) } : {}),
        }),
      );
    });
  }
  return decos.length === 0 ? DecorationSet.empty : DecorationSet.create(doc, decos);
}

/** The chip a pointer is on, and the link it is of. */
function chipAt(view: EditorView, node: EventTarget | null): { el: HTMLElement; href: string; target: DriveTarget } | null {
  const el = (node as HTMLElement | null)?.closest?.<HTMLElement>(".drive-chip");
  if (!el || !view.dom.contains(el)) return null;
  const anchor = el.closest("a[href]") ?? el.querySelector("a[href]");
  const href = anchor?.getAttribute("href") ?? "";
  const target = driveLinks.ours(href);
  return target ? { el, href, target } : null;
}

/* ---------- The card ---------- */

/** How long the pointer rests on a chip before its card shows, and how long
 *  after it has left both before the card goes. */
const CARD_SHOW_MS = 320;
const CARD_HIDE_MS = 220;

export const make = <K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text?: string): HTMLElementTagNameMap[K] => {
  const el = document.createElement(tag);
  el.className = className;
  if (text !== undefined) el.textContent = text;
  return el;
};

export function iconEl(name: DriveIconName, size: number): SVGSVGElement {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("class", "drive-ic");
  svg.setAttribute("width", String(size));
  svg.setAttribute("height", String(size));
  svg.setAttribute("viewBox", "0 0 16 16");
  svg.setAttribute("aria-hidden", "true");
  const path = document.createElementNS(ns, "path");
  path.setAttribute("d", DRIVE_ICON_PATHS[name]);
  svg.appendChild(path);
  return svg;
}

class LinkCard {
  private readonly el = make("div", "drive-link-card");
  private shown: { anchor: HTMLElement; target: DriveTarget; words: string } | null = null;
  private showTimer = 0;
  private hideTimer = 0;
  private busy = false;
  private error: string | null = null;
  private who: { file: string; name: string } | null = null;
  private readonly unsubscribe: () => void;

  constructor(private readonly view: EditorView) {
    this.el.hidden = true;
    this.el.setAttribute("role", "dialog");
    this.el.addEventListener("mouseenter", () => window.clearTimeout(this.hideTimer));
    this.el.addEventListener("mouseleave", () => this.leave());
    // A press in the card is the card's: never the editor's caret.
    this.el.addEventListener("mousedown", (e) => e.preventDefault());
    this.unsubscribe = driveLinks.subscribe(() => this.shown && this.render());
    window.addEventListener("scroll", this.onScroll, true);
  }

  private readonly onScroll = (e: Event) => {
    // The page moved under it: it would point at nothing.
    if (this.shown && !this.el.contains(e.target as Node)) this.hide();
  };

  /** The pointer is on a chip: its card shows after a moment. */
  enter(anchor: HTMLElement, target: DriveTarget, words: string): void {
    window.clearTimeout(this.hideTimer);
    if (this.shown?.anchor === anchor) return;
    window.clearTimeout(this.showTimer);
    this.showTimer = window.setTimeout(() => {
      if (!anchor.isConnected) return;
      this.shown = { anchor, target, words };
      this.error = null;
      this.busy = false;
      // What a card says is of now: read again unless it just was.
      void driveLinks.read(target);
      if (!this.el.isConnected) document.body.appendChild(this.el);
      this.render();
    }, CARD_SHOW_MS);
  }

  /** The pointer left the chip, or the card. */
  leave(): void {
    window.clearTimeout(this.showTimer);
    window.clearTimeout(this.hideTimer);
    this.hideTimer = window.setTimeout(() => this.hide(), CARD_HIDE_MS);
  }

  hide(): void {
    window.clearTimeout(this.showTimer);
    window.clearTimeout(this.hideTimer);
    this.shown = null;
    this.el.hidden = true;
  }

  destroy(): void {
    this.hide();
    this.unsubscribe();
    window.removeEventListener("scroll", this.onScroll, true);
    this.el.remove();
  }

  private render(): void {
    const shown = this.shown;
    if (!shown) return;
    if (!shown.anchor.isConnected) return this.hide();
    const linked = driveLinks.get(shown.target.file) ?? { state: "loading" as const };
    const file = fileOf(linked);
    const el = this.el;
    el.replaceChildren();
    el.dataset.state = linked.state;

    const head = make("div", "drive-link-card-head");
    const thumb = make("div", "drive-link-card-thumb");
    const picture = file ? thumbSrc(file.thumb) : null;
    if (picture) {
      const img = make("img", "");
      img.src = picture;
      img.alt = "";
      img.draggable = false;
      thumb.appendChild(img);
      thumb.classList.add("has-picture");
    } else thumb.appendChild(iconEl(file ? noteKindIcon(file.kind) : "file", 22));
    head.appendChild(thumb);

    const words = make("div", "drive-link-card-words");
    const name = file?.name ?? shown.words;
    const pinned = shown.target.version;
    if (linked.state === "found") {
      words.appendChild(make("div", "drive-link-card-name", name));
      words.appendChild(make("div", "drive-link-card-line", linkCardLine(pinned !== null && pinned <= linked.file.version ? pinned : linked.file.version, linked.place)));
      if (pinned !== null && linked.file.version > pinned) words.appendChild(make("div", "drive-link-card-newer", NEWER_EXISTS));
    } else if (linked.state === "deleted") {
      words.appendChild(make("div", "drive-link-card-name", linkDeletedTitle(name)));
      const by = linked.file.deletedBy ?? "";
      const who = this.who && this.who.file === linked.file.id ? this.who.name : null;
      if (who === null && by !== "") {
        const id = linked.file.id;
        void driveLinks.names().then((names) => {
          this.who = { file: id, name: names.name(by) };
          if (this.shown?.target.file === id) this.render();
        });
      }
      if (who !== null) words.appendChild(make("div", "drive-link-card-line", linkDeletedBody(who, linked.file.deletedAt ?? Date.now())));
    } else if (linked.state === "loading") {
      words.appendChild(make("div", "drive-link-card-name", name));
      words.appendChild(make("div", "drive-link-card-line", DRIVE_LOADING));
    } else {
      words.appendChild(make("div", "drive-link-card-line is-said", linked.state === "closed" ? LINK_CANT_OPEN : linked.error));
    }
    if (this.error) words.appendChild(make("div", "drive-link-card-line is-error", this.error));
    head.appendChild(words);
    el.appendChild(head);

    if (linked.state === "found" || linked.state === "deleted") {
      const acts = make("div", "drive-link-card-acts");
      const button = make("button", "drive-link-card-btn", linked.state === "found" ? SHOW_IN_DRIVE : RESTORE);
      button.type = "button";
      button.disabled = this.busy;
      button.addEventListener("click", () => (linked.state === "found" ? this.showInDrive(shown.target) : void this.restore(shown.target, linked.file)));
      acts.appendChild(button);
      // A link alone on its line may be the file's block (*Files in
      // notes*): the switch writes the `!`.
      const at = linked.state === "found" ? this.loneAt(shown.anchor) : null;
      if (at !== null) {
        const seg = make("div", "drive-embed-seg");
        seg.setAttribute("role", "group");
        seg.setAttribute("aria-label", EMBED_SHOW_AS);
        const asLink = make("button", "is-on", EMBED_LINK);
        asLink.type = "button";
        asLink.setAttribute("aria-pressed", "true");
        const asBlock = make("button", "", viewInNote(linked.file.view) === "none" ? EMBED_CARD : EMBED_PREVIEW);
        asBlock.type = "button";
        asBlock.setAttribute("aria-pressed", "false");
        asBlock.addEventListener("click", () => {
          const pos = this.loneAt(shown.anchor);
          this.hide();
          if (pos !== null) linkAsEmbed(this.view, pos);
        });
        seg.append(asLink, asBlock);
        acts.prepend(seg);
      }
      el.appendChild(acts);
    }
    el.hidden = false;
    this.place(shown.anchor);
  }

  /** Where the chip's link is, when it is alone on its line in a note
   *  that can be edited. */
  private loneAt(anchor: HTMLElement): number | null {
    const view = this.view;
    if (view.isDestroyed || !view.editable || !view.dom.contains(anchor)) return null;
    try {
      const pos = view.posAtDOM(anchor, 0);
      return loneDriveLink(view.state.doc, pos) ? pos : null;
    } catch {
      return null;
    }
  }

  /** Under the chip, or over it when there is no room; inside the window. */
  private place(anchor: HTMLElement): void {
    const at = anchor.getClientRects()[0] ?? anchor.getBoundingClientRect();
    const el = this.el;
    const gap = 6;
    const edge = 8;
    const w = el.offsetWidth;
    const h = el.offsetHeight;
    const below = at.bottom + gap + h <= window.innerHeight - edge;
    el.style.top = `${Math.max(edge, below ? at.bottom + gap : at.top - gap - h)}px`;
    el.style.left = `${Math.max(edge, Math.min(at.left, window.innerWidth - edge - w))}px`;
  }

  private showInDrive(target: DriveTarget): void {
    this.hide();
    driveLinks.show(target, "folder");
  }

  private async restore(target: DriveTarget, file: DriveFile): Promise<void> {
    const drive = backend?.drive;
    const home = driveLinks.home();
    if (!drive || !home || this.busy) return;
    this.busy = true;
    this.error = null;
    this.render();
    try {
      await drive.fileRestore(home.root, file.space, file.id);
      await driveLinks.read(target, true);
    } catch (e) {
      this.error = e instanceof Error ? e.message : String(e);
    }
    this.busy = false;
    this.render();
  }
}

/* ---------- In the editor ---------- */

/** The editors on screen, by their own element: where a file dragged from
 *  the Drive finds the note under it. */
const views = new WeakMap<Element, EditorView>();

export const driveChipPlugin = $prose(
  () =>
    new Plugin<DecorationSet>({
      key: chipKey,
      state: {
        init: (_, state) => chips(state.doc),
        apply: (tr, old) => (tr.docChanged || tr.getMeta(chipKey) ? chips(tr.doc) : old),
      },
      props: { decorations: (state) => chipKey.getState(state) },
      view: (view) => {
        views.set(view.dom, view);
        const card = new LinkCard(view);
        // What is known of a file changed, or the window's workspace did:
        // the chips are drawn again.
        const unsubscribe = driveLinks.subscribe(() => {
          if (!view.isDestroyed) view.dispatch(view.state.tr.setMeta(chipKey, true).setMeta("addToHistory", false));
        });
        const over = (e: MouseEvent) => {
          const chip = chipAt(view, e.target);
          if (chip) card.enter(chip.el, chip.target, chip.el.textContent ?? "");
        };
        const out = (e: MouseEvent) => {
          if (chipAt(view, e.target) && !chipAt(view, e.relatedTarget)) card.leave();
        };
        // Crepe's own tooltip for a link (its address, edit, remove) stays
        // away from a chip, whose card is ours: the editor never hears of
        // the pointer moving on one, and is told the pointer left when it
        // comes onto one from a link whose tooltip may be up.
        let onChip = false;
        const move = (e: MouseEvent) => {
          const now = chipAt(view, e.target) !== null;
          if (now) e.stopPropagation();
          if (now && !onChip) view.dom.dispatchEvent(new MouseEvent("mouseleave"));
          onChip = now;
        };
        const down = () => card.hide();
        view.dom.addEventListener("mouseover", over);
        view.dom.addEventListener("mouseout", out);
        view.dom.addEventListener("mousemove", move, true);
        view.dom.addEventListener("mousedown", down, true);
        view.dom.addEventListener("keydown", down, true);
        return {
          destroy: () => {
            views.delete(view.dom);
            unsubscribe();
            card.destroy();
            view.dom.removeEventListener("mouseover", over);
            view.dom.removeEventListener("mouseout", out);
            view.dom.removeEventListener("mousemove", move, true);
            view.dom.removeEventListener("mousedown", down, true);
            view.dom.removeEventListener("keydown", down, true);
          },
        };
      },
    }),
);

/* ---------- Writing a link ---------- */

/**
 * A paste of a Drive file's Copy link, and nothing else, into a note: a
 * named link to the file. False for any other paste, which is the editor's.
 */
export function pasteDriveLink(view: EditorView, event: ClipboardEvent): boolean {
  const text = event.clipboardData?.getData("text/plain").trim() ?? "";
  if (text === "" || /\s/.test(text) || driveLinks.ours(text) === null) return false;
  const { from, to, empty } = view.state.selection;
  // On an empty line the file is a block, in two steps of the history:
  // undoing right after leaves its chip.
  if (empty && wouldEmbed(view, from)) insertDriveFile(view, from, { url: text }, "auto", true);
  else insertDriveLink(view, from, to, text);
  return true;
}

/* ---------- A file dragged from the Drive ---------- */

/** A place in a note a file can be written at; `empty` when the line is
 *  empty, where it would be a block. */
export type NoteSpot = { view: EditorView; pos: number; empty: boolean };

let caret: HTMLDivElement | null = null;

function markSpot(spot: NoteSpot | null): void {
  if (!spot) {
    caret?.remove();
    caret = null;
    return;
  }
  const at = spot.view.coordsAtPos(spot.pos);
  if (!caret) {
    caret = make("div", "drive-link-caret");
    caret.setAttribute("aria-hidden", "true");
    document.body.appendChild(caret);
  }
  caret.style.left = `${at.left - 1}px`;
  caret.style.top = `${at.top}px`;
  caret.style.height = `${Math.max(12, at.bottom - at.top)}px`;
}

/**
 * The place in a note under the pointer, where a file dragged from the
 * Drive would be linked: null over anything else, a note that cannot be
 * edited and code. `mark` shows the place while the file is carried over
 * it; without it whatever was marked is cleared.
 */
export function noteUnder(x: number, y: number, mark: boolean): NoteSpot | null {
  let spot: NoteSpot | null = null;
  const el = document.elementFromPoint(x, y)?.closest(".ProseMirror") ?? null;
  const view = el ? views.get(el) : undefined;
  if (view && !view.isDestroyed && view.editable) {
    const at = view.posAtCoords({ left: x, top: y });
    if (at) {
      const $pos = view.state.doc.resolve(at.pos);
      if ($pos.parent.isTextblock && !$pos.parent.type.spec.code) spot = { view, pos: at.pos, empty: wouldEmbed(view, at.pos) };
    }
  }
  markSpot(mark ? spot : null);
  return spot;
}

/** Write a file dropped at `spot`: a block on an empty line, else a named
 *  link, its words the file's name; and the note takes the keys. */
export function dropFileLink(spot: NoteSpot, name: string, url: string): void {
  const { view } = spot;
  if (view.isDestroyed || !view.editable) return;
  insertDriveFile(view, spot.pos, { url, name });
  view.focus();
}
