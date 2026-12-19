// A Drive file as a block of a note (docs/drive.md, *Files in notes*):
// what the editor draws for `![logo.svg](<Copy link>)` alone in its
// paragraph, and how files get into a note from outside it.
//
// - **The block** shows the file by its `view` (the worker's word, rule 8):
//   a picture, the larger preview, a video's player, an audio line, one
//   page of a PDF, or the file card (the kind's tile, the name, "Figma file
//   · 24 MB · v5 · Maya, 2 h ago", Open on a Mac, Download). The small
//   thumbnail shows at once, then the larger, then the file. A click opens
//   the viewer, except on what plays.
// - **The hover bar**: what the block is of ("v5 · Library / Brand", "Maya
//   uploaded version 6", "v1 · A newer version exists."), **Link |
//   Preview** (**Card** where there is no preview), which writes or removes
//   the `!`, Open in viewer, Copy link, Show in Drive.
// - **States**: uploading (the local picture, "Uploading 12 of 48 MB",
//   Pause, Cancel, which removes the block), in Recently deleted (Restore),
//   not there for this reader, offline.
// - **Its corner** resizes a picture, a video and a PDF page; the ratio is
//   the title's (`ratioTitle`, driveEmbedRatio.ts).
// - **The same `!` link inside a sentence** is a chip (`inlineView`), which
//   the chips' card and a link's click take as any chip (driveLinkChip.ts).
// - **Files from another app** dropped on a note or pasted into it are
//   uploaded and written (driveNoteUploads.ts); ⌘⇧U opens the picker.
//
// What is known of a file is driveLinks.ts's; every byte and every platform
// need goes through `backend.drive`. Plain DOM, no React: the iPhone's
// editor draws the same blocks.

import type { Ctx } from "@milkdown/kit/ctx";
import { editorViewOptionsCtx } from "@milkdown/kit/core";
import type { Node as ProseNode, Slice } from "@milkdown/kit/prose/model";
import { Plugin, PluginKey } from "@milkdown/kit/prose/state";
import type { EditorView, NodeView, NodeViewConstructor } from "@milkdown/kit/prose/view";
import { $prose, $view } from "@milkdown/kit/utils";
import { backend } from "./backend";
import { extLabel, thumbSrc, unseen, viewInNote, type DriveAt, type DriveFile, type DriveSource, type DriveUploadJob } from "./drive";
import {
  DRIVE_EMBED,
  driveEmbedInlineSchema,
  driveEmbedRemark,
  driveEmbedSchema,
  embedAsLink,
  fileOf,
  removeFileId,
  watchNote,
} from "./driveEmbed";
import { ratioOf, ratioTitle } from "./driveEmbedRatio";
import { audioRow, button, el, mark, pdfPage, videoPlayer, type EmbedPart } from "./driveEmbedMedia";
import { noteKindIcon } from "./driveIconPaths";
import type { DriveTarget } from "./driveLink";
import { iconUrl, noteUnder } from "./driveLinkChip";
import { driveLinks, type DriveLinked } from "./driveLinks";
import { noteChanged, noteUploads, uploadIntoNote, type NotePlace } from "./driveNoteUploads";
import type { DriveNames } from "./drivePeople";
import {
  CANCEL,
  COPY_LINK,
  DOWNLOAD,
  DRIVE_LOADING,
  EMBED_CARD,
  EMBED_LINK,
  EMBED_PREVIEW,
  EMBED_SHOW_AS,
  LINK_CANT_OPEN,
  NEEDS_ANSWER,
  NOTE_LINK_COPIED,
  NOTE_TAKES_FILES,
  OFFLINE,
  OPEN,
  OPEN_IN_VIEWER,
  PAUSE,
  RESIZE,
  RESTORE,
  RESUME,
  SHOW_IN_DRIVE,
  STALLED_BULK,
  STALLED_OFFLINE,
  UNSEEN_MARK,
  WAITING_TO_UPLOAD,
  cardLine,
  downloadName,
  embedDeleted,
  embedPinnedNewer,
  embedPlaceLine,
  embedUploaded,
  pausedWords,
  pinnedMark,
  uploadingWords,
} from "./driveWords";
import { linkContextCtx } from "./linkMark";

/** What the editor's host does for its blocks. */
export type DriveEmbedHost = {
  /** Open the picker at the selection (the slash menu's entry, ⌘⇧U). */
  pick?: (view: EditorView) => void;
  /** Something that could not be done, as a sentence for the person. */
  notice?: (text: string) => void;
};

const hosts = new WeakMap<EditorView, () => DriveEmbedHost | null>();
const places = new WeakMap<EditorView, () => NotePlace>();

const sentence = (e: unknown): string => (e instanceof Error ? e.message : String(e));
const say = (view: EditorView, e: unknown): void => hosts.get(view)?.()?.notice?.(sentence(e));

/** Where the note shown by `view` is, for an upload into it. */
export const notePlaceOf = (view: EditorView): NotePlace => places.get(view)?.() ?? null;

/* ---------- Who did it ---------- */

let names: DriveNames | null = null;
let namesFor: string | null = null;
const whenNamed = new Set<() => void>();

/** The workspace's names, asked once; `then` is told when they are in. */
function namesNow(then: () => void): DriveNames | null {
  const root = driveLinks.home()?.root ?? null;
  if (namesFor !== root) {
    names = null;
    namesFor = root;
    if (root !== null) {
      void driveLinks.names().then((got) => {
        if (namesFor !== root) return;
        names = got;
        whenNamed.forEach((l) => l());
      });
    }
  }
  if (!names) whenNamed.add(then);
  return names;
}

/* ---------- The block ---------- */

const reduceMotion = (): boolean => window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
const MOVES = new Set(["gif", "webp"]);
const extOf = (name: string): string => (name.includes(".") ? name.slice(name.lastIndexOf(".") + 1).toUpperCase().slice(0, 5) : "");
/** A picture is as wide as the column until it says its own width. */
const SVG_WIDTH = 300;

type Shown = { file: DriveFile; at: DriveAt; pinned: number | null; place: string };

class EmbedView implements NodeView {
  readonly dom = el("div", "drive-embed");
  private readonly bar = el("div", "drive-embed-bar");
  private readonly body = el("div", "drive-embed-body");
  private readonly dot = el("span", "drive-embed-dot");
  private readonly grip = button("drive-embed-grip", RESIZE);
  private part: EmbedPart | null = null;
  private pdf: { page: () => number } | null = null;
  private key = "";
  /** The file this block decided it cannot show, as "id:version". */
  private cant = "";
  private offline = "";
  private busy = false;
  private gone = false;
  private toastTimer = 0;
  /** A picture's own width, and the frame the corner resizes. */
  private own: number | null = null;
  private sized: HTMLElement | null = null;
  private readonly stops: (() => void)[] = [];
  private readonly again = () => this.render();

  constructor(
    private node: ProseNode,
    private readonly view: EditorView,
    private readonly getPos: () => number | undefined,
  ) {
    this.dom.contentEditable = "false";
    this.dom.dataset.driveEmbed = "";
    this.dot.setAttribute("role", "img");
    this.dot.setAttribute("aria-label", UNSEEN_MARK);
    this.bar.setAttribute("role", "toolbar");
    this.dom.append(this.bar, this.body);
    this.body.append(this.dot, this.grip);
    this.stops.push(driveLinks.subscribe(this.again), noteUploads.subscribe(this.again));
    this.grip.addEventListener("pointerdown", (e) => this.resize(e));
    this.render();
  }

  update(node: ProseNode): boolean {
    if (node.type !== this.node.type) return false;
    this.node = node;
    this.render();
    return true;
  }

  selectNode(): void {
    this.dom.classList.add("is-selected");
  }
  deselectNode(): void {
    this.dom.classList.remove("is-selected");
  }

  /** What is pressed in the block's own controls is theirs, never the
   *  editor's caret or its drag. */
  stopEvent(event: Event): boolean {
    const on = event.target as HTMLElement | null;
    return !!on?.closest?.("button, input, video, audio, .drive-embed-bar");
  }
  ignoreMutation(): boolean {
    return true;
  }

  destroy(): void {
    this.gone = true;
    this.stops.forEach((stop) => stop());
    whenNamed.delete(this.again);
    window.clearTimeout(this.toastTimer);
    this.part?.destroy();
  }

  private get target(): DriveTarget | null {
    return driveLinks.ours(this.node.attrs.href as string);
  }
  private get name(): string {
    return (this.node.attrs.name as string) || "";
  }

  /* ---------- What to draw ---------- */

  private render(): void {
    // Not `view.isDestroyed`: a view that is being made says so too.
    if (this.gone) return;
    const target = this.target;
    const job = target ? noteUploads.of(target.file) : null;
    const dom = this.dom;
    // While it uploads its id names nothing yet: the Drive is not asked.
    if (job) return this.draw(`up:${job.id}`, "uploading", () => this.uploading(job), () => this.uploadingNow(job));
    const linked: DriveLinked = !target ? { state: "closed", read: 0 } : driveLinks.want(target);
    this.dot.hidden = true;
    this.grip.hidden = true;
    this.bar.hidden = true;
    if (linked.state === "loading") {
      return this.draw("loading", "loading", () => this.card({ name: this.name, line: DRIVE_LOADING }));
    }
    if (linked.state === "closed") {
      return this.draw("closed", "closed", () => this.card({ name: this.name, line: LINK_CANT_OPEN, said: true }));
    }
    if (linked.state === "failed") {
      return this.draw("failed", "failed", () => this.card({ name: this.name, line: OFFLINE, title: linked.error }));
    }
    const file = linked.file;
    if (linked.state === "deleted") {
      const who = namesNow(this.again);
      return this.draw(`deleted:${file.id}:${who ? 1 : 0}:${this.busy ? 1 : 0}`, "deleted", () =>
        this.card({
          file,
          name: file.name,
          line: who ? embedDeleted(who.name(file.deletedBy ?? ""), file.deletedAt ?? Date.now()) : "",
          acts: [this.act(RESTORE, () => void this.restore(file), this.busy || !this.view.editable)],
        }),
      );
    }
    const pinned = target!.version;
    const version = pinned !== null && pinned <= file.version ? pinned : file.version;
    const at: DriveAt = { space: file.space, file: file.id, version, name: file.name };
    const shown: Shown = { file, at, pinned, place: linked.place };
    const stamp = `${file.id}:${version}`;
    const view = this.cant === stamp ? "none" : this.offline === stamp ? "offline" : viewInNote(file.view);
    dom.dataset.view = view === "svg" || view === "preview" ? "image" : view === "none" || view === "offline" ? "card" : view;
    this.dot.hidden = !(pinned === null && unseen(file));
    this.drawBar(shown, view);
    const who = view === "none" || view === "offline" ? namesNow(this.again) : null;
    this.draw(`found:${stamp}:${view}:${file.name}:${file.version}:${who ? 1 : 0}`, "found", () => {
      if (view === "image" || view === "svg" || view === "preview") return this.picture(shown, view);
      if (view === "video") return this.video(shown);
      if (view === "audio") return this.audio(shown);
      if (view === "pdf") return this.pdfBlock(shown);
      return this.card({
        file,
        name: file.name,
        thumb: file.kind === "video",
        line: view === "offline" ? OFFLINE : who ? cardLine(file.kind, file.type, file.size, file.version, who.name(file.by), file.at) : "",
        acts: view === "offline" ? [] : this.fileActs(shown),
        open: () => this.openViewer(),
      });
    });
    const sizes = this.sized !== null && this.view.editable;
    this.grip.hidden = !sizes;
    this.applyRatio();
  }

  /** Put a body in when what it shows changed; `now` brings one that is
   *  already in up to date. */
  private draw(key: string, state: string, build: () => EmbedPart, now?: () => void): void {
    this.dom.dataset.state = state;
    if (state !== "found") delete this.dom.dataset.view;
    if (key !== this.key) {
      this.key = key;
      this.part?.destroy();
      this.pdf = null;
      this.sized = null;
      this.own = null;
      this.body.style.width = "";
      this.part = build();
      this.body.replaceChildren(this.part.el, this.dot, this.grip);
    }
    now?.();
  }

  private cannot(stamp: string): void {
    this.cant = stamp;
    this.render();
  }

  /* ---------- The hover bar ---------- */

  private drawBar(shown: Shown, view: string): void {
    const { file, pinned } = shown;
    const bar = this.bar;
    bar.hidden = false;
    bar.setAttribute("aria-label", file.name);
    const inner = el("div", "drive-embed-bar-in");
    const meta = el("span", "drive-embed-meta");
    if (pinned === null && unseen(file)) {
      const who = namesNow(this.again);
      const mark = el("span", "drive-embed-meta-dot");
      mark.setAttribute("aria-hidden", "true");
      meta.append(mark, who ? embedUploaded(who.name(file.by), file.version) : embedPlaceLine(file.version, shown.place));
    } else if (pinned !== null && file.version > pinned) meta.textContent = embedPinnedNewer(pinned);
    else meta.textContent = embedPlaceLine(shown.at.version, shown.place);
    inner.appendChild(meta);
    if (this.view.editable) {
      const seg = el("div", "drive-embed-seg");
      seg.setAttribute("role", "group");
      seg.setAttribute("aria-label", EMBED_SHOW_AS);
      const asLink = el("button", "", EMBED_LINK);
      asLink.type = "button";
      asLink.setAttribute("aria-pressed", "false");
      asLink.addEventListener("click", () => {
        const pos = this.getPos();
        if (pos !== undefined) embedAsLink(this.view, pos);
      });
      const asBlock = el("button", "is-on", viewInNote(file.view) === "none" || view === "none" ? EMBED_CARD : EMBED_PREVIEW);
      asBlock.type = "button";
      asBlock.setAttribute("aria-pressed", "true");
      seg.append(asLink, asBlock);
      inner.appendChild(seg);
    }
    const viewer = this.barButton("expand", OPEN_IN_VIEWER, () => this.openViewer());
    const copy = this.barButton("link", COPY_LINK, () => void this.copyLink());
    const show = this.barButton("folder", SHOW_IN_DRIVE, () => this.target && driveLinks.show(this.target, "folder"));
    inner.append(viewer, copy, show);
    // Its toast stays through a redraw.
    const toast = bar.querySelector(".drive-embed-toast");
    bar.replaceChildren(inner, ...(toast ? [toast] : []));
  }

  private barButton(icon: "expand" | "link" | "folder", label: string, run: () => void): HTMLButtonElement {
    const made = el("button", "drive-embed-btn is-ghost");
    made.type = "button";
    made.append(mark(icon), label);
    made.addEventListener("click", run);
    return made;
  }

  private openViewer(): void {
    const target = this.target;
    if (target) driveLinks.show(target, "viewer", this.pdf?.page());
  }

  private async copyLink(): Promise<void> {
    try {
      await navigator.clipboard.writeText(this.node.attrs.href as string);
    } catch (e) {
      return say(this.view, e);
    }
    this.bar.querySelector(".drive-embed-toast")?.remove();
    const toast = el("div", "drive-embed-toast", NOTE_LINK_COPIED);
    toast.setAttribute("role", "status");
    this.bar.appendChild(toast);
    window.clearTimeout(this.toastTimer);
    this.toastTimer = window.setTimeout(() => toast.remove(), 2600);
  }

  private async restore(file: DriveFile): Promise<void> {
    const drive = backend.drive;
    const home = driveLinks.home();
    const target = this.target;
    if (!drive || !home || !target || this.busy) return;
    this.busy = true;
    this.render();
    try {
      await drive.fileRestore(home.root, file.space, file.id);
      await driveLinks.read(target, true);
    } catch (e) {
      say(this.view, e);
    }
    this.busy = false;
    this.render();
  }

  /* ---------- The card ---------- */

  private act(label: string, run: () => void, disabled = false, icon?: "down"): HTMLButtonElement {
    const made = el("button", "drive-embed-btn");
    made.type = "button";
    if (icon) made.appendChild(mark(icon));
    made.append(label);
    made.disabled = disabled;
    made.addEventListener("click", run);
    return made;
  }

  /** Open, where this device has an app to hand the file to, and Download. */
  private fileActs(shown: Shown): HTMLButtonElement[] {
    const drive = backend.drive;
    const root = driveLinks.home()?.root;
    if (!drive || root === undefined) return [];
    const failed = (e: unknown) => say(this.view, e);
    const acts: HTMLButtonElement[] = [];
    const open = drive.openInApp;
    if (open) acts.push(this.act(OPEN, () => void open(root, shown.at).catch(failed)));
    const download = this.act(DOWNLOAD, () => void drive.download(root, shown.at).catch(failed), false, "down");
    download.setAttribute("aria-label", downloadName(shown.file.name));
    acts.push(download);
    return acts;
  }

  private card(of: {
    file?: DriveFile;
    name: string;
    line: string;
    title?: string;
    said?: boolean;
    thumb?: boolean;
    acts?: HTMLElement[];
    open?: () => void;
  }): EmbedPart {
    const { file } = of;
    const card = el("div", `drive-embed-card k-${file?.kind ?? "file"}`);
    const picture = of.thumb && file ? thumbSrc(file.thumb) : null;
    const ext = file ? extLabel(file) : extOf(of.name);
    if (picture) {
      const thumb = el("span", "drive-embed-thumb");
      const img = el("img", "");
      img.src = picture;
      img.alt = "";
      img.draggable = false;
      thumb.append(img, el("span", "drive-embed-ext", ext));
      card.appendChild(thumb);
    } else {
      const tile = el("span", "drive-embed-tile");
      tile.append(mark(noteKindIcon(file?.kind ?? "file"), 18), el("span", "drive-embed-ext", ext));
      card.appendChild(tile);
    }
    const words = el("span", "drive-embed-words");
    if (of.name !== "") words.appendChild(el("span", "drive-embed-name", of.name));
    const line = el("span", `drive-embed-line${of.said ? " is-said" : ""}`, of.line);
    if (of.title) line.title = of.title;
    words.appendChild(line);
    card.appendChild(words);
    card.append(...(of.acts ?? []));
    if (of.open) {
      card.classList.add("is-opens");
      card.addEventListener("click", (e) => !(e.target as HTMLElement).closest("button") && of.open?.());
    }
    return { el: card, destroy: () => {} };
  }

  /* ---------- A picture ---------- */

  /** The small thumbnail at once, then the larger, then the file; `still`
   *  stops at the larger (HEIC, TIFF; a moving picture under Reduce
   *  motion, which moves while the pointer is on it). */
  private picture(shown: Shown, view: "image" | "svg" | "preview"): EmbedPart {
    const drive = backend.drive;
    const root = driveLinks.home()?.root ?? "";
    const { file, at } = shown;
    const frame = el("div", "drive-embed-frame is-picture is-waiting");
    const img = el("img", "drive-embed-img");
    img.alt = file.name;
    img.draggable = false;
    frame.appendChild(img);
    if (view === "preview") frame.appendChild(el("span", "drive-embed-tag is-bl is-hover", EMBED_PREVIEW));
    if (shown.pinned !== null) frame.appendChild(el("span", "drive-embed-tag is-tr", pinnedMark(shown.pinned)));
    frame.addEventListener("click", () => this.openViewer());
    this.sized = frame;
    // What its thumbnail says of its size holds its place until it is in.
    if (file.thumb.state === "made" && file.thumb.w && file.thumb.h) {
      this.own = file.thumb.w;
      frame.style.aspectRatio = `${file.thumb.w} / ${file.thumb.h}`;
    }
    let live = true;
    let stage = 0;
    const put = (url: string, to: number, own: boolean) =>
      new Promise<boolean>((done) => {
        const probe = new Image();
        probe.onload = () => {
          if (live && to > stage) {
            stage = to;
            img.src = url;
            frame.classList.remove("is-waiting");
            frame.classList.toggle("is-thumb", to === 1);
            if (own) {
              this.own = probe.naturalWidth || SVG_WIDTH;
              frame.style.aspectRatio = "";
              this.applyRatio();
            }
          }
          done(true);
        };
        probe.onerror = () => done(false);
        probe.src = url;
      });
    const small = thumbSrc(file.thumb);
    if (small) void put(small, 1, false);
    const still = view === "preview" || (MOVES.has(file.type.toLowerCase()) && reduceMotion());
    const whole = async (): Promise<string | null> => {
      try {
        return drive ? (await drive.show(root, at)).url : null;
      } catch {
        return null;
      }
    };
    void (async () => {
      const larger = file.thumb.state === "made" && drive ? await drive.preview(root, at.space, at.file, at.version).catch(() => null) : null;
      if (larger) await put(larger, 2, view !== "preview" && still);
      if (still && larger) {
        if (view === "preview") return;
        // Still until the pointer is on it.
        let moving: string | null = null;
        frame.addEventListener("mouseenter", () => {
          void (moving !== null ? Promise.resolve(moving) : whole()).then((url) => {
            moving = url;
            if (live && url && frame.matches(":hover")) img.src = url;
          });
        });
        frame.addEventListener("mouseleave", () => (img.src = larger));
        return;
      }
      const url = await whole();
      const drawn = url !== null && (await put(url, 3, true));
      // Offline with nothing kept: the card says so.
      if (!drawn && live && stage === 0) {
        this.offline = `${file.id}:${at.version}`;
        this.render();
      }
    })();
    return { el: frame, destroy: () => (live = false) };
  }

  /* ---------- What plays, and a PDF ---------- */

  private poster(shown: Shown, frame: () => HTMLElement | null): HTMLElement {
    const poster = el("div", "drive-embed-poster");
    const { file, at } = shown;
    const img = el("img", "");
    img.alt = "";
    img.draggable = false;
    img.addEventListener("load", () => {
      const box = frame();
      if (box && img.naturalWidth > 0 && img.naturalHeight > 0) box.style.aspectRatio = `${img.naturalWidth} / ${img.naturalHeight}`;
    });
    const small = thumbSrc(file.thumb);
    if (small) {
      img.src = small;
      poster.appendChild(img);
    }
    const drive = backend.drive;
    const root = driveLinks.home()?.root;
    if (drive && root !== undefined && file.thumb.state === "made") {
      void drive.preview(root, at.space, at.file, at.version).then(
        (url) => {
          if (!url) return;
          img.src = url;
          if (!img.isConnected) poster.appendChild(img);
        },
        () => {},
      );
    }
    return poster;
  }

  private playing(shown: Shown) {
    return {
      root: driveLinks.home()?.root ?? "",
      at: shown.at,
      type: shown.file.type,
      name: shown.file.name,
      onCant: () => this.cannot(`${shown.file.id}:${shown.at.version}`),
    };
  }

  private video(shown: Shown): EmbedPart {
    let box: HTMLElement | null = null;
    const part = videoPlayer({ ...this.playing(shown), poster: this.poster(shown, () => box), onViewer: () => this.openViewer() });
    box = part.el;
    if (shown.pinned !== null) part.el.appendChild(el("span", "drive-embed-tag is-tr", pinnedMark(shown.pinned)));
    this.sized = part.el;
    return part;
  }

  private audio(shown: Shown): EmbedPart {
    return audioRow({ ...this.playing(shown), icon: noteKindIcon(shown.file.kind) });
  }

  private pdfBlock(shown: Shown): EmbedPart {
    const drive = backend.drive;
    const root = driveLinks.home()?.root ?? "";
    const { file, at } = shown;
    const stamp = `${file.id}:${at.version}`;
    const holder = el("div", "drive-embed-pdf-holder");
    if (shown.pinned !== null) holder.appendChild(el("span", "drive-embed-tag is-tr", pinnedMark(shown.pinned)));
    this.sized = holder;
    let live = true;
    let inner: (EmbedPart & { page: () => number }) | null = null;
    const open = (size: number) => {
      if (!live) return;
      inner = pdfPage({ root, at, name: file.name, size, onCant: () => this.cannot(stamp), onOpen: () => this.openViewer() });
      this.pdf = inner;
      holder.prepend(inner.el);
    };
    if (at.version === file.version) open(file.size);
    else {
      // A pinned older version: its size is its row's.
      void drive?.versions(root, file.space, file.id).then(
        (page) => {
          const row = page.versions.find((v) => v.version === at.version);
          if (row) open(row.size);
          else if (live) this.cannot(stamp);
        },
        () => live && this.cannot(stamp),
      );
    }
    return {
      el: holder,
      destroy: () => {
        live = false;
        inner?.destroy();
      },
    };
  }

  /* ---------- Its size ---------- */

  /** The width a block has by itself: a picture's own, never wider than
   *  the column; the column for a video and a PDF page. */
  private applyRatio(): void {
    if (!this.sized) return;
    const ratio = ratioOf(this.node.attrs.title as string);
    const base = this.own !== null ? `min(${this.own}px, 100%)` : "100%";
    this.body.style.width = ratio >= 0.995 ? base : `calc(${base} * ${ratio})`;
  }

  private resize(down: PointerEvent): void {
    const frame = this.body;
    if (!this.sized || !this.view.editable) return;
    down.preventDefault();
    const column = this.dom.clientWidth;
    const base = Math.min(this.own ?? column, column);
    const from = frame.getBoundingClientRect().width;
    let ratio = from / base;
    this.dom.classList.add("is-resizing");
    const move = (e: PointerEvent) => {
      const width = Math.min(base, Math.max(base * 0.2, from + (e.clientX - down.clientX)));
      ratio = width / base;
      frame.style.width = `${width}px`;
    };
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", up);
      this.dom.classList.remove("is-resizing");
      const pos = this.getPos();
      const title = ratioTitle(ratio);
      if (pos === undefined || title === this.node.attrs.title) return this.applyRatio();
      this.view.dispatch(this.view.state.tr.setNodeMarkup(pos, undefined, { ...this.node.attrs, title }));
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", up);
  }

  /* ---------- Uploading ---------- */

  private upWords: HTMLElement | null = null;
  private upFill: HTMLElement | null = null;
  private upPause: HTMLButtonElement | null = null;

  private uploading(job: DriveUploadJob): EmbedPart {
    const drive = backend.drive;
    const root = driveLinks.home()?.root ?? "";
    this.bar.hidden = true;
    this.dot.hidden = true;
    this.grip.hidden = true;
    const words = (this.upWords = el("span", "drive-embed-up-words"));
    const track = el("span", "drive-embed-up-track");
    const fill = (this.upFill = el("i", ""));
    track.appendChild(fill);
    const said = el("span", "drive-embed-up-said");
    said.append(words, track);
    const pause = (this.upPause = el("button", "drive-embed-btn is-ghost", PAUSE));
    pause.type = "button";
    pause.addEventListener("click", () => {
      const now = this.target ? noteUploads.of(this.target.file) : null;
      if (now) void drive?.pause(root, now.id, now.state !== "paused").catch((e) => say(this.view, e));
    });
    const cancel = el("button", "drive-embed-btn is-ghost", CANCEL);
    cancel.type = "button";
    cancel.addEventListener("click", () => {
      const target = this.target;
      const now = target ? noteUploads.of(target.file) : null;
      if (!target) return;
      // The block leaves with its upload.
      void (now ? drive?.cancel(root, now.id) : Promise.resolve())?.catch((e) => say(this.view, e));
      removeFileId(target.file);
    });
    const upbar = el("div", "drive-embed-upbar");
    upbar.append(said, pause, cancel);

    // A file that is no picture this device shows uploads as its card.
    const box = el("div", "drive-embed-up");
    const card = el("div", "drive-embed-card k-file is-uploading");
    const tile = el("span", "drive-embed-tile");
    tile.append(mark("file", 18), el("span", "drive-embed-ext", extOf(job.name)));
    const named = el("span", "drive-embed-words");
    named.append(el("span", "drive-embed-name", job.name), upbar);
    card.append(tile, named);
    box.appendChild(card);
    let live = true;
    void drive?.uploadPicture(root, job.id).then(
      (url) => {
        if (!live || !url) return;
        const frame = el("div", "drive-embed-frame is-picture is-local");
        const img = el("img", "drive-embed-img");
        img.alt = job.name;
        img.draggable = false;
        img.src = url;
        frame.append(img, upbar);
        box.replaceChildren(frame);
      },
      () => {},
    );
    return { el: box, destroy: () => (live = false) };
  }

  private uploadingNow(job: DriveUploadJob): void {
    this.bar.hidden = true;
    this.dot.hidden = true;
    this.grip.hidden = true;
    if (!this.upWords || !this.upFill || !this.upPause) return;
    this.upWords.textContent =
      job.state === "paused"
        ? pausedWords(job.sent, job.size)
        : job.state === "waiting"
          ? WAITING_TO_UPLOAD
          : job.state === "asking"
            ? NEEDS_ANSWER
            : job.state === "failed"
              ? (job.error ?? OFFLINE)
              : job.stalled === "offline"
                ? STALLED_OFFLINE
                : job.stalled === "bulk-waits"
                  ? STALLED_BULK
                  : uploadingWords(job.sent, job.size);
    this.upFill.style.width = `${job.size > 0 ? Math.min(100, (job.sent / job.size) * 100) : 0}%`;
    this.upPause.textContent = job.state === "paused" ? RESUME : PAUSE;
  }
}

const blockView = $view(
  driveEmbedSchema.node,
  (): NodeViewConstructor => (node, view, getPos) => new EmbedView(node, view, getPos),
);

/* ---------- The chip of a `!` link inside a sentence ---------- */

const inlineView = $view(driveEmbedInlineSchema.node, (): NodeViewConstructor => {
  return (initial) => {
    let node = initial;
    const dom = el("span", "drive-chip is-first is-last");
    const anchor = el("a", "");
    anchor.draggable = false;
    dom.appendChild(anchor);
    const draw = () => {
      const href = node.attrs.href as string;
      const target = driveLinks.ours(href);
      const linked = target ? driveLinks.want(target) : null;
      const file = linked ? fileOf(linked) : null;
      anchor.href = href;
      anchor.textContent = (node.attrs.name as string) || file?.name || href;
      dom.classList.toggle("is-gone", !linked || linked.state === "deleted" || linked.state === "closed");
      dom.style.setProperty("--drive-chip-icon", iconUrl(file ? noteKindIcon(file.kind) : "file"));
      if (target && target.version !== null) dom.dataset.version = pinnedMark(target.version);
      else delete dom.dataset.version;
    };
    draw();
    const stop = driveLinks.subscribe(draw);
    return {
      dom,
      update(next) {
        if (next.type !== node.type) return false;
        node = next;
        draw();
        return true;
      },
      ignoreMutation: () => true,
      destroy: stop,
    };
  };
});

/* ---------- Files from another app ---------- */

/** Upload files into the note shown by `view` and write them at `pos`:
 *  what a drop, a paste and the picker's Upload do. A refusal is said. */
export function uploadFilesAt(view: EditorView, pos: number, sources: DriveSource[]): void {
  void uploadIntoNote(view, pos, sources, notePlaceOf(view)).catch((e) => say(view, e));
}

/* Files dragged over the window from another app: over a note they are the
   note's. One listening for every editor on screen. */
let dragUsers = 0;
let stopDrags: (() => void) | null = null;

function watchDrags(): () => void {
  dragUsers += 1;
  if (dragUsers === 1) {
    stopDrags =
      backend?.drive?.onDrag((drag) => {
        if (drag.type === "leave" || !driveLinks.home()) return void noteUnder(0, 0, false);
        const spot = noteUnder(drag.x, drag.y, drag.type === "over");
        if (drag.type !== "drop" || !spot) return;
        if (drag.sources.length === 0) {
          if (drag.folders > 0) say(spot.view, new Error(NOTE_TAKES_FILES));
          return;
        }
        uploadFilesAt(spot.view, spot.pos, drag.sources);
        spot.view.focus();
      }) ?? null;
  }
  return () => {
    dragUsers -= 1;
    if (dragUsers === 0) {
      stopDrags?.();
      stopDrags = null;
    }
  };
}

const carriesFiles = (data: DataTransfer | null): boolean => !!data && [...data.types].includes("Files");

/**
 * A paste of files into a note, a screenshot among them, uploads them; and
 * files dropped on it are left to the window's drag (`watchDrags`), never
 * to the editor's own upload of pictures. The view's own props, asked
 * before any plugin's. A clipboard that holds words too is pasted as words.
 */
export function configureEmbedPaste(ctx: Ctx): void {
  ctx.update(editorViewOptionsCtx, (prev) => ({
    ...prev,
    handlePaste: (view: EditorView, event: ClipboardEvent, slice: Slice) => {
      if (prev.handlePaste?.(view, event, slice)) return true;
      const drive = backend?.drive;
      const data = event.clipboardData;
      const files = [...(data?.files ?? [])];
      if (!drive || !driveLinks.home() || files.length === 0 || !view.editable) return false;
      if (view.state.selection.$from.parent.type.spec.code) return false;
      if ((data?.getData("text/plain") ?? "").trim() !== "" || (data?.getData("text/html") ?? "").trim() !== "") return false;
      const at = view.state.selection.from;
      const root = driveLinks.home()!.root;
      void Promise.all(files.map((file) => drive.held(root, file))).then(
        (sources) => uploadFilesAt(view, at, sources),
        (e) => say(view, e),
      );
      return true;
    },
    handleDrop: (view: EditorView, event: DragEvent, slice: Slice, moved: boolean) => {
      if (prev.handleDrop?.(view, event, slice, moved)) return true;
      return !!backend?.drive && driveLinks.home() !== null && carriesFiles(event.dataTransfer);
    },
  }));
}

/* ---------- In the editor ---------- */

const embedKey = new PluginKey("doklin-drive-embed");

/**
 * Everything a note needs for Drive files in it, after `linkPlugins`
 * (linkMark.ts): the two nodes, their views, and the plugin that hears the
 * window's file drags, keeps an upload's place through what is typed, and
 * opens the picker on ⌘⇧U. `host` is read when it is needed.
 */
export function driveEmbedPlugins(host: () => DriveEmbedHost | null) {
  const plugin = $prose((ctx) => {
    let shown: EditorView | null = null;
    return new Plugin({
      key: embedKey,
      state: {
        init: () => null,
        apply: (tr) => {
          if (tr.docChanged && shown) noteChanged(shown, tr);
          return null;
        },
      },
      props: {
        handleKeyDown: (view, event) => {
          if (!(event.metaKey || event.ctrlKey) || !event.shiftKey || event.altKey || event.key.toLowerCase() !== "u") return false;
          const pick = host()?.pick;
          if (!pick || !view.editable || !driveLinks.home()) return false;
          event.preventDefault();
          pick(view);
          return true;
        },
      },
      view: (view) => {
        shown = view;
        hosts.set(view, host);
        places.set(view, () => ctx.get(linkContextCtx.key).note);
        const unwatch = watchNote(view);
        const undrag = watchDrags();
        return {
          destroy: () => {
            shown = null;
            unwatch();
            undrag();
          },
        };
      },
    });
  });
  return [driveEmbedRemark, driveEmbedSchema, driveEmbedInlineSchema, blockView, inlineView, plugin].flat();
}

export { DRIVE_EMBED };
