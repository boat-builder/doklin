// What plays and turns in a note's block of a Drive file (docs/drive-plan.md,
// *Files in notes*): a video's player in place, an audio file's one line,
// and one page of a PDF with ‹ › to turn pages.
//
// Plain DOM, as the block is (driveEmbedView.ts). Bytes come through
// `backend.drive` alone: `show` for a `<video>` and an `<audio>`, `read` for
// the PDF, which the app draws onto a canvas itself (DriveViewerPdfjs.ts,
// loaded when a PDF is first shown): no Drive bytes are ever framed.
// Nothing here plays by itself, and one plays at a time (driveMedia.ts).

import { backend } from "./backend";
import type { DriveAt } from "./drive";
import { DRIVE_ICON_PATHS, type DriveIconName } from "./driveIconPaths";
import { nextSpeed, oneAtATime, saysCantPlay } from "./driveMedia";
import {
  FULL_SCREEN,
  MUTE,
  NEXT_PAGE,
  OPEN_IN_VIEWER,
  POSITION,
  PREVIOUS_PAGE,
  SPEED,
  UNMUTE,
  clockWords,
  loadingWords,
  pageOf,
  pageOfName,
  playName,
  playOrPauseName,
  speedWords,
} from "./driveWords";

/** A part of a block: its element, and what ends it. */
export type EmbedPart = { el: HTMLElement; destroy: () => void };

const SVG = "http://www.w3.org/2000/svg";

/** One of the Drive's marks, in its line; `filled` for a play mark. */
export function mark(name: DriveIconName | "playFill" | "pauseFill", size = 16): SVGSVGElement {
  const svg = document.createElementNS(SVG, "svg");
  const filled = name === "playFill" || name === "pauseFill";
  svg.setAttribute("class", `drive-embed-ic${filled ? " is-filled" : ""}`);
  svg.setAttribute("width", String(size));
  svg.setAttribute("height", String(size));
  svg.setAttribute("viewBox", "0 0 16 16");
  svg.setAttribute("aria-hidden", "true");
  const path = document.createElementNS(SVG, "path");
  path.setAttribute("d", name === "playFill" ? "M5 3l8 5-8 5z" : name === "pauseFill" ? "M4 3h3v10H4z M9 3h3v10H9z" : DRIVE_ICON_PATHS[name]);
  svg.appendChild(path);
  return svg;
}

export function el<K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text?: string): HTMLElementTagNameMap[K] {
  const made = document.createElement(tag);
  made.className = className;
  if (text !== undefined) made.textContent = text;
  return made;
}

export function button(className: string, label: string, child?: Node | string): HTMLButtonElement {
  const made = el("button", className);
  made.type = "button";
  made.setAttribute("aria-label", label);
  if (child !== undefined) made.append(child);
  return made;
}

const sentence = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/** A position's range input, filled as far as it has got. */
function scrubber(media: HTMLMediaElement): HTMLInputElement {
  const range = el("input", "drive-embed-range");
  range.type = "range";
  range.min = "0";
  range.max = "0";
  range.step = "0.05";
  range.value = "0";
  range.setAttribute("aria-label", POSITION);
  const fill = () => {
    const max = Number(range.max) || 0;
    range.style.setProperty("--part", max > 0 ? `${(Number(range.value) / max) * 100}%` : "0%");
  };
  let held = false;
  // The knob follows the hand while it is held, not the file.
  range.addEventListener("pointerdown", () => (held = true));
  for (const let_go of ["pointerup", "pointercancel", "change", "blur"]) range.addEventListener(let_go, () => (held = false));
  range.addEventListener("input", () => {
    if (Number.isFinite(media.duration)) media.currentTime = Number(range.value);
    fill();
  });
  media.addEventListener("durationchange", () => {
    range.max = Number.isFinite(media.duration) ? String(media.duration) : "0";
    fill();
  });
  media.addEventListener("timeupdate", () => {
    if (held) return;
    range.value = String(media.currentTime);
    fill();
  });
  return range;
}

type Playing = {
  root: string;
  at: DriveAt;
  type: string;
  /** This device cannot play it: the block shows the file's card. */
  onCant: () => void;
};

/** Start a player from nothing: the file is asked for when Play is first
 *  pressed, never before. `said` is told what is arriving, and what failed. */
function starter(media: HTMLMediaElement, ask: Playing, said: (text: string | null) => void): { toggle: () => void; stop: () => void } {
  let asked = false;
  let live = true;
  let unLoading: (() => void) | null = null;
  const play = () => void media.play().catch(() => {});
  return {
    toggle() {
      const drive = backend.drive;
      if (!drive) return;
      if (asked) {
        if (!media.src) return;
        if (media.paused || media.ended) {
          if (media.ended) media.currentTime = 0;
          play();
        } else media.pause();
        return;
      }
      asked = true;
      said(loadingWords(0, null));
      unLoading = drive.onLoading((e) => {
        if (e.root === ask.root && e.file === ask.at.file && e.version === ask.at.version) said(loadingWords(e.done, e.total));
      });
      drive.show(ask.root, ask.at).then(
        (shown) => {
          unLoading?.();
          if (!live) return;
          said(null);
          media.src = shown.url;
          play();
        },
        (e) => {
          unLoading?.();
          asked = false;
          if (live) said(sentence(e));
        },
      );
    },
    stop() {
      live = false;
      unLoading?.();
      media.pause();
      media.removeAttribute("src");
      media.load();
    },
  };
}

/* ---------- Video ---------- */

type FullScreenEl = HTMLElement & { webkitRequestFullscreen?: () => void };
type FullScreenVideo = HTMLVideoElement & { webkitEnterFullscreen?: () => void };
type FullScreenDoc = Document & { webkitFullscreenElement?: Element | null; webkitExitFullscreen?: () => void };

/**
 * A video in place: its preview as the poster with a play mark and, once
 * known, its length; then play, the time, the position, mute, speed, full
 * screen and ⤢ into the viewer.
 */
export function videoPlayer(ask: Playing & { name: string; poster: HTMLElement; onViewer: () => void }): EmbedPart {
  const box = el("div", "drive-embed-frame is-video");
  if (saysCantPlay("video", ask.type)) queueMicrotask(ask.onCant);
  const video = el("video", "drive-embed-video");
  video.playsInline = true;
  video.preload = "metadata";
  const release = oneAtATime(video);
  const says = el("div", "drive-embed-says");
  says.setAttribute("role", "status");
  says.hidden = true;
  const start = starter(video, ask, (text) => {
    says.hidden = text === null;
    says.textContent = text ?? "";
  });

  const big = button("drive-embed-play", playName(ask.name), mark("playFill", 26));
  const length = el("span", "drive-embed-tag is-br");
  length.hidden = true;

  const bar = el("div", "drive-embed-vbar");
  bar.hidden = true;
  const toggle = button("drive-embed-vbtn", playOrPauseName(ask.name), mark("playFill"));
  const time = el("span", "drive-embed-time", "0:00");
  const range = scrubber(video);
  const mute = button("drive-embed-vbtn", MUTE, mark("sound"));
  const speed = button("drive-embed-vbtn", SPEED, speedWords(1));
  const full = button("drive-embed-vbtn", FULL_SCREEN, mark("full"));
  const viewer = button("drive-embed-vbtn", OPEN_IN_VIEWER, mark("expand"));
  bar.append(toggle, time, range, mute, speed, full, viewer);

  const press = () => {
    ask.poster.hidden = true;
    big.hidden = true;
    length.hidden = true;
    bar.hidden = false;
    start.toggle();
  };
  big.addEventListener("click", press);
  toggle.addEventListener("click", press);
  video.addEventListener("click", press);
  const drawn = () => {
    toggle.replaceChildren(mark(video.paused || video.ended ? "playFill" : "pauseFill"));
    box.classList.toggle("is-playing", !video.paused && !video.ended);
  };
  video.addEventListener("play", drawn);
  video.addEventListener("pause", drawn);
  video.addEventListener("ended", drawn);
  const clock = () => {
    const whole = Number.isFinite(video.duration) ? ` / ${clockWords(video.duration)}` : "";
    time.textContent = `${clockWords(video.currentTime)}${whole}`;
  };
  video.addEventListener("timeupdate", clock);
  video.addEventListener("loadedmetadata", () => {
    clock();
    if (video.videoWidth > 0 && video.videoHeight > 0) box.style.aspectRatio = `${video.videoWidth} / ${video.videoHeight}`;
  });
  // A file the player refuses: the card. One that only failed to arrive
  // has said so already.
  video.addEventListener("error", () => video.src && ask.onCant());
  mute.addEventListener("click", () => {
    video.muted = !video.muted;
    mute.setAttribute("aria-label", video.muted ? UNMUTE : MUTE);
    mute.replaceChildren(mark(video.muted ? "muted" : "sound"));
  });
  speed.addEventListener("click", () => {
    video.playbackRate = nextSpeed(video.playbackRate);
    speed.textContent = speedWords(video.playbackRate);
  });
  full.addEventListener("click", () => {
    const doc = document as FullScreenDoc;
    if (doc.fullscreenElement ?? doc.webkitFullscreenElement) {
      if (doc.exitFullscreen) void doc.exitFullscreen().catch(() => {});
      else doc.webkitExitFullscreen?.();
      return;
    }
    const whole = box as FullScreenEl;
    // The box, so these controls come along; where a web view lets only a
    // video fill the screen, the video with the system's.
    if (whole.requestFullscreen) void whole.requestFullscreen().catch(() => (video as FullScreenVideo).webkitEnterFullscreen?.());
    else if (whole.webkitRequestFullscreen) whole.webkitRequestFullscreen();
    else (video as FullScreenVideo).webkitEnterFullscreen?.();
  });
  viewer.addEventListener("click", () => {
    video.pause();
    ask.onViewer();
  });

  box.append(video, ask.poster, big, length, says, bar);
  return {
    el: box,
    destroy() {
      release();
      start.stop();
    },
  };
}

/* ---------- Audio ---------- */

/** An audio file in one line: play, its mark and name, the position, the
 *  time, the speed. */
export function audioRow(ask: Playing & { name: string; icon: DriveIconName }): EmbedPart {
  const row = el("div", "drive-embed-audio");
  if (saysCantPlay("audio", ask.type)) queueMicrotask(ask.onCant);
  const audio = el("audio", "");
  audio.preload = "metadata";
  const release = oneAtATime(audio);
  const play = button("drive-embed-aplay", playOrPauseName(ask.name), mark("playFill"));
  const name = el("span", "drive-embed-aname", ask.name);
  const range = scrubber(audio);
  const time = el("span", "drive-embed-time", "0:00");
  const speed = button("drive-embed-btn is-ghost drive-embed-speed", SPEED, speedWords(1));
  const start = starter(audio, ask, (text) => {
    // What is arriving, or what failed, in the name's place.
    name.textContent = text ?? ask.name;
    name.classList.toggle("is-said", text !== null);
  });
  play.addEventListener("click", () => start.toggle());
  const drawn = () => play.replaceChildren(mark(audio.paused || audio.ended ? "playFill" : "pauseFill"));
  audio.addEventListener("play", drawn);
  audio.addEventListener("pause", drawn);
  audio.addEventListener("ended", drawn);
  const clock = () => {
    const whole = Number.isFinite(audio.duration) ? ` / ${clockWords(audio.duration)}` : "";
    time.textContent = `${clockWords(audio.currentTime)}${whole}`;
  };
  audio.addEventListener("timeupdate", clock);
  audio.addEventListener("loadedmetadata", clock);
  audio.addEventListener("error", () => audio.src && ask.onCant());
  speed.addEventListener("click", () => {
    audio.playbackRate = nextSpeed(audio.playbackRate);
    speed.textContent = speedWords(audio.playbackRate);
  });
  const kind = el("span", "drive-embed-akind");
  kind.appendChild(mark(ask.icon));
  row.append(audio, play, kind, name, range, time, speed);
  return {
    el: row,
    destroy() {
      release();
      start.stop();
    },
  };
}

/* ---------- PDF ---------- */

/** The most a page's canvas is drawn past CSS pixels. */
const MOST_DENSE = 2;
/** A page's sides until the first one says its own: A4 on its side is
 *  rare, upright is the guess. */
const GUESS = 1 / 1.414;

/**
 * One page of a PDF at the block's width, "Page 1 of 24" and ‹ › to turn
 * pages in place. `page()` says which is shown, for the viewer to open at.
 */
export function pdfPage(ask: {
  root: string;
  at: DriveAt;
  name: string;
  size: number;
  /** Locked or damaged: the block shows the file's card. */
  onCant: () => void;
  onOpen: () => void;
}): EmbedPart & { page: () => number } {
  const box = el("div", "drive-embed-pdf");
  const sheet = button("drive-embed-sheet", pageOfName(1, ask.name));
  sheet.style.aspectRatio = String(GUESS);
  const foot = el("div", "drive-embed-pages");
  const prev = button("drive-embed-btn is-ghost is-icon", PREVIOUS_PAGE, mark("back"));
  const words = el("span", "drive-embed-pageof", loadingWords(0, null));
  const next = button("drive-embed-btn is-ghost is-icon", NEXT_PAGE, mark("chev"));
  foot.append(prev, words, next);
  box.append(sheet, foot);
  prev.disabled = next.disabled = true;

  let live = true;
  let page = 1;
  let opened: import("./DriveViewerPdfjs").OpenPdf | null = null;
  let turn = 0;
  let drawnAt = 0;

  const draw = async () => {
    const pdf = opened;
    if (!pdf || !live) return;
    const mine = ++turn;
    words.textContent = pageOf(page, pdf.doc.numPages);
    sheet.setAttribute("aria-label", pageOfName(page, ask.name));
    prev.disabled = page <= 1;
    next.disabled = page >= pdf.doc.numPages;
    try {
      const leaf = await pdf.doc.getPage(page);
      if (mine !== turn || !live) return;
      const own = leaf.getViewport({ scale: 1 });
      sheet.style.aspectRatio = `${own.width} / ${own.height}`;
      const width = sheet.clientWidth || 680;
      drawnAt = width;
      const out = Math.min(MOST_DENSE, window.devicePixelRatio || 1);
      const viewport = leaf.getViewport({ scale: width / own.width });
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.floor(viewport.width * out));
      canvas.height = Math.max(1, Math.floor(viewport.height * out));
      await leaf.render({ canvas, viewport, transform: out === 1 ? undefined : [out, 0, 0, out, 0, 0] }).promise;
      // A new canvas each time, put in once it is whole.
      if (mine === turn && live) sheet.replaceChildren(canvas);
    } catch {
      // A page that could not be drawn keeps the one before.
    }
  };

  // The column changed its width: the page is drawn again at it.
  let settle = 0;
  const sized = new ResizeObserver(() => {
    if (!opened || Math.abs(sheet.clientWidth - drawnAt) < 2) return;
    window.clearTimeout(settle);
    settle = window.setTimeout(() => void draw(), 160);
  });
  sized.observe(sheet);

  const go = (to: number) => {
    if (!opened) return;
    page = Math.min(opened.doc.numPages, Math.max(1, to));
    void draw();
  };
  prev.addEventListener("click", () => go(page - 1));
  next.addEventListener("click", () => go(page + 1));
  sheet.addEventListener("click", ask.onOpen);

  void (async () => {
    const drive = backend.drive;
    if (!drive) return;
    let failed: unknown = null;
    try {
      const pdfjs = await import("./DriveViewerPdfjs");
      try {
        const got = await pdfjs.openPdf(
          ask.size,
          (start, end) => drive.read(ask.root, ask.at, start, end),
          (e) => (failed = e),
        );
        if (!live) return got.close();
        opened = got;
        await draw();
      } catch (e) {
        if (!live) return;
        if (pdfjs.whyNot(e) !== null) ask.onCant();
        else words.textContent = sentence(failed ?? e);
      }
    } catch (e) {
      if (live) words.textContent = sentence(e);
    }
  })();

  return {
    el: box,
    page: () => page,
    destroy() {
      live = false;
      turn += 1;
      window.clearTimeout(settle);
      sized.disconnect();
      opened?.close();
    },
  };
}
