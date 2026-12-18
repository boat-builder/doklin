// The viewer's stage for a PDF (docs/drive-plan.md, *The viewer*): pages
// down the stage, drawn by the app onto canvases, a rail of page thumbnails
// that can be hidden, "Page 3 of 24", ↑ and ↓ a page, zoom and Fit, and
// find (⌘F). Never the web view's own PDF viewer in a frame: no Drive bytes
// are ever framed (*Downloads*, the trap).
//
// pdf.js is a chunk of its own (DriveViewerPdfjs.ts), asked for when the
// first PDF is opened. It reads the file by ranges through
// `backend.drive.read`, so a long PDF shows its first page before the rest
// has been read. Only the pages near the window are drawn, at the screen's
// own pixels; a page keeps its last drawing, stretched, until the one at
// the new zoom is ready, so zooming never blanks it.

import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { PDFPageProxy } from "pdfjs-dist";
import type { TextContent } from "pdfjs-dist/types/src/display/api";
import { backend } from "./backend";
import {
  FIND,
  FIND_CLOSE,
  FIND_IN_PDF,
  FIND_NEXT,
  FIND_NONE,
  FIND_PREVIOUS,
  FIT,
  NEXT_PAGE,
  PAGES,
  PAGES_AND_ZOOM,
  PREVIOUS_PAGE,
  TOGGLE_PAGES,
  ZOOM_IN,
  ZOOM_OUT,
  couldntShow,
  findCount,
  pageLabel,
  pageOf,
  zoomWords,
} from "./driveWords";
import { Arriving, Ic, StageSays, keep, kept, sentence, useSize, type StageProps } from "./DriveViewerParts";

type Pdfjs = typeof import("./DriveViewerPdfjs");
type Open = import("./DriveViewerPdfjs").OpenPdf;

/** A page's size in points, as it is turned. */
type Sheet = { w: number; h: number };
type Zoom = { fit: true } | { fit: false; z: number };
/** A page's words: what its text layer is made from, and the same as one
 *  string, in small letters, with where each piece of it starts. */
type PageText = { content: TextContent; strs: string[]; starts: number[]; text: string };
/** A place the words were found: a page, and from where to where in its text. */
type Hit = { page: number; a: number; b: number };

// A point is 1/72 inch and a CSS pixel 1/96: at 100% a page is its real size.
const ACTUAL = 96 / 72;
const GAP = 16;
const PAD = { top: 24, side: 24, bottom: 80 };
const RAIL_W = 92;
const THUMB_W = 64;
const STOPS = [0.25, 0.33, 0.5, 0.67, 0.75, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3, 4, 5];
const MIN_Z = 0.25;
const MAX_Z = 5;
// A fitted page is as wide as the stage, but not past this.
const FIT_MAX = 1.5;
// The most pixels one page's canvas is given, whatever the zoom.
const MAX_PIXELS = 24e6;
// How long the zoom rests before the pages are drawn again at it.
const REDRAW_MS = 140;

const clampZ = (z: number): number => Math.min(MAX_Z, Math.max(MIN_Z, z));

export default function DriveViewerPdf({
  root,
  file,
  at,
  size,
  keys,
  onShown,
  onCant,
  onInset,
  startPage,
}: StageProps & {
  /** The page to open at; the first when none is said. */
  startPage?: number;
  /** How much of the stage's left the page rail takes. */
  onInset: (px: number) => void;
}) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const findRef = useRef<HTMLInputElement>(null);
  const view = useSize(scrollRef);
  const [lib, setLib] = useState<Pdfjs | null>(null);
  const [pdf, setPdf] = useState<Open | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  // Every page is taken to be the first one's size until it says its own.
  const [first, setFirst] = useState<Sheet | null>(null);
  const [own, setOwn] = useState<Map<number, Sheet>>(new Map());
  const [zoom, setZoom] = useState<Zoom>({ fit: true });
  const [drawn, setDrawn] = useState<number | null>(null);
  const [scroll, setScroll] = useState(0);
  const [rail, setRail] = useState(() => kept("pdf-rail") !== "0");
  const [finding, setFinding] = useState(false);
  const [query, setQuery] = useState("");
  const [hits, setHits] = useState<Hit[]>([]);
  const [searching, setSearching] = useState(false);
  const [cur, setCur] = useState(-1);
  // Counts each time the match in front is asked to be brought into view.
  const [jump, setJump] = useState(0);

  /* ---------- Opening ---------- */

  useEffect(() => {
    const drive = backend.drive;
    if (!drive) return;
    let live = true;
    let opened: Open | null = null;
    // A range's failure is the backend's sentence; the reader's own are not.
    let readFailed: unknown = null;
    setError(null);
    setPdf(null);
    setFirst(null);
    setOwn(new Map());
    const failed = (e: unknown) => {
      readFailed = e;
      if (live) setError(sentence(e));
    };
    void (async () => {
      try {
        const pdfjs = await import("./DriveViewerPdfjs");
        if (!live) return;
        opened = await pdfjs.openPdf(size, (start, end) => drive.read(root, at, start, end), failed);
        if (!live) return opened.close();
        const page = await opened.doc.getPage(1);
        if (!live) return;
        const sheet = page.getViewport({ scale: 1 });
        setLib(pdfjs);
        setFirst({ w: sheet.width, h: sheet.height });
        setPdf(opened);
        onShown();
      } catch (e) {
        if (!live) return;
        const why = (await import("./DriveViewerPdfjs")).whyNot(e);
        if (why && !readFailed) onCant(why);
        else setError(readFailed ? sentence(readFailed) : couldntShow(file.name));
      }
    })();
    return () => {
      live = false;
      opened?.close();
    };
    // `at` is named by its parts: the same version read again is the same.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [root, at.space, at.file, at.version, size, attempt]);

  const count = pdf?.doc.numPages ?? 0;

  /* ---------- Where each page lies ---------- */

  const fitZ = first && view.w > 0 ? clampZ(Math.min(FIT_MAX, (view.w - PAD.side * 2) / (first.w * ACTUAL))) : 1;
  const z = zoom.fit ? fitZ : zoom.z;
  const scale = z * ACTUAL;

  const layout = useMemo(() => {
    const tops: number[] = [];
    const sheets: { w: number; h: number }[] = [];
    let y = PAD.top;
    let widest = 0;
    for (let n = 1; n <= count; n++) {
      const sheet = own.get(n) ?? first ?? { w: 612, h: 792 };
      const w = Math.round(sheet.w * scale);
      const h = Math.round(sheet.h * scale);
      tops.push(y);
      sheets.push({ w, h });
      widest = Math.max(widest, w);
      y += h + GAP;
    }
    return { tops, sheets, height: y - GAP + PAD.bottom, width: Math.max(view.w, widest + PAD.side * 2) };
  }, [count, own, first, scale, view.w]);

  // What of a page is at a height of the window: kept across a change of
  // zoom or of a page's size, so what was looked at stays where it was.
  type Anchor = { page: number; fy: number; ay: number; fx: number; ax: number };
  const anchorAt = useCallback(
    (ax: number, ay: number): Anchor | null => {
      const el = scrollRef.current;
      if (!el || layout.tops.length === 0) return null;
      const y = el.scrollTop + ay;
      let i = layout.tops.length - 1;
      while (i > 0 && layout.tops[i] > y) i--;
      const sheet = layout.sheets[i];
      const left = (layout.width - sheet.w) / 2;
      return { page: i, fy: (y - layout.tops[i]) / sheet.h, ay, fx: (el.scrollLeft + ax - left) / sheet.w, ax };
    },
    [layout],
  );
  const pending = useRef<Anchor | null>(null);
  const resting = useRef<Anchor | null>(null);
  const laidOut = useRef(layout);
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el || laidOut.current === layout) return;
    laidOut.current = layout;
    const a = pending.current ?? resting.current;
    pending.current = null;
    if (!a || a.page >= layout.tops.length) return;
    const sheet = layout.sheets[a.page];
    el.scrollTop = layout.tops[a.page] + a.fy * sheet.h - a.ay;
    el.scrollLeft = (layout.width - sheet.w) / 2 + a.fx * sheet.w - a.ax;
    setScroll(el.scrollTop);
  }, [layout]);

  const onScroll = () => {
    const el = scrollRef.current;
    if (!el) return;
    resting.current = anchorAt(0, 0);
    setScroll(el.scrollTop);
  };

  // The pages near the window, and the one being read: the first of which
  // half is in view, or the last when the end is reached.
  const near = useMemo(() => {
    const { tops, sheets } = layout;
    if (tops.length === 0) return { from: 0, to: -1, page: 1 };
    const margin = view.h * 0.75;
    let from = 0;
    while (from < tops.length - 1 && tops[from] + sheets[from].h < scroll - margin) from++;
    let to = from;
    while (to < tops.length - 1 && tops[to + 1] < scroll + view.h + margin) to++;
    let page = from;
    while (page < tops.length - 1 && tops[page] + sheets[page].h - scroll < Math.min(sheets[page].h, view.h) / 2) page++;
    if (scroll + view.h >= layout.height - 2 && scroll > 0) page = tops.length - 1;
    return { from, to, page: page + 1 };
  }, [layout, scroll, view.h]);

  const goTo = useCallback(
    (page: number) => {
      const el = scrollRef.current;
      if (!el || count === 0) return;
      const n = Math.min(count, Math.max(1, page));
      el.scrollTop = layout.tops[n - 1] - 12;
    },
    [layout, count],
  );

  // Opened at a page: gone to once, when the pages are laid out.
  const started = useRef(false);
  useEffect(() => {
    if (started.current || count === 0 || view.h === 0) return;
    started.current = true;
    if (startPage !== undefined && startPage > 1) goTo(startPage);
  }, [count, view.h, startPage, goTo]);

  /* ---------- Zoom ---------- */

  const zoomTo = useCallback(
    (next: number, ax?: number, ay?: number) => {
      const el = scrollRef.current;
      if (!el) return;
      pending.current = anchorAt(ax ?? el.clientWidth / 2, ay ?? el.clientHeight / 2);
      setZoom({ fit: false, z: clampZ(next) });
    },
    [anchorAt],
  );
  const fit = useCallback(() => {
    pending.current = anchorAt(0, 0);
    setZoom({ fit: true });
  }, [anchorAt]);
  const step = useCallback(
    (by: 1 | -1) => {
      const stops = [...STOPS, fitZ].sort((a, b) => a - b);
      const next = by > 0 ? stops.find((s) => s > z * 1.01) : [...stops].reverse().find((s) => s < z * 0.99);
      if (next !== undefined) zoomTo(next);
    },
    [fitZ, z, zoomTo],
  );

  // The pages are drawn again once the zoom rests: until then each keeps
  // its last drawing, stretched.
  useEffect(() => {
    // Not before the stage has a width: the fitted zoom is not known yet.
    if (!pdf || view.w === 0) return;
    if (drawn === null) {
      setDrawn(scale);
      return;
    }
    if (drawn === scale) return;
    const timer = window.setTimeout(() => setDrawn(scale), REDRAW_MS);
    return () => window.clearTimeout(timer);
  }, [scale, drawn, pdf, view.w]);

  // A pinch (a wheel with Ctrl held, or Safari's own gesture) and ⌘-scroll
  // zoom at the pointer.
  const live = useRef({ z, zoomTo });
  useLayoutEffect(() => {
    live.current = { z, zoomTo };
  });
  useEffect(() => {
    const el = scrollRef.current;
    if (!el || !pdf) return;
    const point = (e: { clientX: number; clientY: number }) => {
      const box = el.getBoundingClientRect();
      return { x: e.clientX - box.left, y: e.clientY - box.top };
    };
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      const p = point(e);
      const by = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaY;
      live.current.zoomTo(live.current.z * Math.exp(-by * (e.ctrlKey ? 0.01 : 0.004)), p.x, p.y);
    };
    let from = 1;
    const onGestureStart = (e: Event) => {
      e.preventDefault();
      from = live.current.z;
    };
    const onGestureChange = (e: Event) => {
      e.preventDefault();
      const g = e as Event & { scale: number; clientX: number; clientY: number };
      const p = point(g);
      live.current.zoomTo(from * g.scale, p.x, p.y);
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    el.addEventListener("gesturestart", onGestureStart);
    el.addEventListener("gesturechange", onGestureChange);
    return () => {
      el.removeEventListener("wheel", onWheel);
      el.removeEventListener("gesturestart", onGestureStart);
      el.removeEventListener("gesturechange", onGestureChange);
    };
  }, [pdf]);

  /* ---------- Find ---------- */

  // A page's words are read once, for its text layer and for find alike.
  const texts = useRef(new Map<number, Promise<PageText>>());
  useEffect(() => {
    texts.current = new Map();
  }, [pdf]);
  const textOf = useCallback(
    (n: number): Promise<PageText> => {
      let held = texts.current.get(n);
      if (!held && pdf) {
        held = pdf.doc
          .getPage(n)
          .then((page) => page.getTextContent())
          .then((content) => {
            const strs: string[] = [];
            const starts: number[] = [];
            let text = "";
            for (const item of content.items) {
              if (!("str" in item)) continue;
              starts.push(text.length);
              strs.push(item.str);
              // The end of a line parts two words as a space does.
              text += item.hasEOL ? `${item.str} ` : item.str;
            }
            return { content, strs, starts, text: text.toLowerCase() };
          });
        held.catch(() => texts.current.delete(n));
        texts.current.set(n, held);
      }
      return held ?? Promise.reject(new Error("closed"));
    },
    [pdf],
  );

  const pageNow = useRef(1);
  pageNow.current = near.page;
  useEffect(() => {
    const words = query.trim().toLowerCase();
    setHits([]);
    setCur(-1);
    if (!pdf || !finding || !words) {
      setSearching(false);
      return;
    }
    let on = true;
    setSearching(true);
    // After the typing rests, page by page; what is found shows as it is found.
    const timer = window.setTimeout(async () => {
      const found: Hit[] = [];
      let told = 0;
      let chosen = false;
      for (let n = 1; n <= pdf.doc.numPages && on; n++) {
        try {
          const { text } = await textOf(n);
          for (let a = text.indexOf(words); a >= 0; a = text.indexOf(words, a + words.length)) {
            found.push({ page: n, a, b: a + words.length });
          }
        } catch {
          // A page that cannot be read has no words to find.
        }
        if (!on) return;
        if (found.length > told && (n % 8 === 0 || n === pdf.doc.numPages || !chosen)) {
          told = found.length;
          setHits([...found]);
          // The first match on the page being read, or after it.
          if (!chosen && (found[found.length - 1].page >= pageNow.current || n === pdf.doc.numPages)) {
            chosen = true;
            const at = found.findIndex((h) => h.page >= pageNow.current);
            setCur(at < 0 ? 0 : at);
            setJump((j) => j + 1);
          }
        }
      }
      if (on) setSearching(false);
    }, 160);
    return () => {
      on = false;
      window.clearTimeout(timer);
    };
  }, [pdf, finding, query, textOf]);

  const stepHit = useCallback(
    (by: 1 | -1) => {
      if (hits.length === 0) return;
      setCur((was) => (was + by + hits.length) % hits.length);
      setJump((j) => j + 1);
    },
    [hits.length],
  );
  // The match in front is on a page that may not be drawn yet: go to the
  // page, and the page brings the match itself into view once it has it.
  useEffect(() => {
    const hit = hits[cur];
    if (!hit) return;
    if (hit.page - 1 < near.from || hit.page - 1 > near.to) goTo(hit.page);
    // Only when a match is asked for, not as the pages scroll.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [jump]);

  const hitsByPage = useMemo(() => {
    const by = new Map<number, { ranges: Hit[]; first: number }>();
    hits.forEach((hit, i) => {
      const held = by.get(hit.page);
      if (held) held.ranges.push(hit);
      else by.set(hit.page, { ranges: [hit], first: i });
    });
    return by;
  }, [hits]);

  const openFind = useCallback(() => {
    setFinding(true);
    // Shown by then: the field is in the page once this render has landed.
    requestAnimationFrame(() => {
      findRef.current?.focus();
      findRef.current?.select();
    });
  }, []);
  const closeFind = useCallback(() => {
    setFinding(false);
    scrollRef.current?.focus();
  }, []);

  /* ---------- The rail, the keys ---------- */

  const toggleRail = useCallback(() => {
    pending.current = anchorAt(0, 0);
    setRail((was) => {
      keep("pdf-rail", was ? "0" : "1");
      return !was;
    });
  }, [anchorAt]);

  const railShown = rail && pdf !== null && count > 1;
  useEffect(() => {
    onInset(railShown ? RAIL_W : 0);
    return () => onInset(0);
  }, [railShown, onInset]);

  useEffect(() => {
    keys.current = (e) => {
      if (e.altKey) return false;
      const mod = e.metaKey || e.ctrlKey;
      const el = scrollRef.current;
      if (mod && e.key.toLowerCase() === "f") openFind();
      else if (e.key === "+" || e.key === "=") step(1);
      else if (e.key === "-" || e.key === "_") step(-1);
      else if (e.key === "0") fit();
      else if (mod) return false;
      else if (e.key === "1") zoomTo(1);
      else if (e.key === "ArrowDown") goTo(near.page + 1);
      else if (e.key === "ArrowUp") goTo(near.page - 1);
      else if (e.key === "PageDown" || (e.key === " " && !e.shiftKey)) el?.scrollBy({ top: el.clientHeight * 0.9 });
      else if (e.key === "PageUp" || e.key === " ") el?.scrollBy({ top: -el.clientHeight * 0.9 });
      else if (e.key === "Home") goTo(1);
      else if (e.key === "End") goTo(count);
      else return false;
      return true;
    };
    return () => {
      keys.current = null;
    };
  }, [keys, openFind, step, fit, zoomTo, goTo, near.page, count]);

  const onSheet = useCallback((n: number, sheet: Sheet) => {
    setOwn((was) => {
      const held = was.get(n);
      if (held && held.w === sheet.w && held.h === sheet.h) return was;
      return new Map(was).set(n, sheet);
    });
  }, []);

  /* ---------- Drawn ---------- */

  if (error) {
    return (
      <div className="dv-fill">
        <StageSays text={error} onRetry={() => setAttempt((n) => n + 1)} />
      </div>
    );
  }

  const pages: React.ReactNode[] = [];
  if (pdf && lib && drawn !== null) {
    for (let i = near.from; i <= near.to; i++) {
      const sheet = layout.sheets[i];
      const found = hitsByPage.get(i + 1);
      pages.push(
        <PdfPage
          key={i}
          pdf={pdf}
          lib={lib}
          n={i + 1}
          w={sheet.w}
          h={sheet.h}
          top={layout.tops[i]}
          left={Math.round((layout.width - sheet.w) / 2)}
          scale={scale}
          drawn={drawn}
          textOf={textOf}
          found={found?.ranges ?? null}
          current={found && cur >= found.first && cur < found.first + found.ranges.length ? cur - found.first : -1}
          jump={jump}
          onSheet={onSheet}
        />,
      );
    }
  }

  return (
    <div className="dv-fill dv-pdf">
      {railShown && pdf && lib && first && (
        <PdfRail pdf={pdf} lib={lib} count={count} first={first} own={own} page={near.page} onGo={goTo} />
      )}
      <div className="dv-pdf-main">
        <div ref={scrollRef} className="dv-pdf-scroll" tabIndex={-1} onScroll={onScroll}>
          <div className="dv-pdf-pages" style={{ height: layout.height, width: layout.width }}>
            {pages}
          </div>
        </div>

        {!pdf && <Arriving arriving={null} />}

        {finding && (
          <div className="dv-find" role="search">
            <Ic name="find" />
            <input
              ref={findRef}
              type="text"
              value={query}
              placeholder={FIND}
              aria-label={FIND_IN_PDF}
              spellCheck={false}
              autoComplete="off"
              onChange={(e) => setQuery(e.currentTarget.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  stepHit(e.shiftKey ? -1 : 1);
                } else if (e.key === "Escape") {
                  e.preventDefault();
                  e.stopPropagation();
                  closeFind();
                }
              }}
            />
            <span className="dv-find-count" aria-live="polite">
              {query.trim() === "" ? "" : hits.length > 0 ? findCount(cur + 1, hits.length) : searching ? "" : FIND_NONE}
            </span>
            <button type="button" className="dv-btn is-ghost is-icon" aria-label={FIND_PREVIOUS} disabled={hits.length === 0} onClick={() => stepHit(-1)}>
              <Ic name="up" />
            </button>
            <button type="button" className="dv-btn is-ghost is-icon" aria-label={FIND_NEXT} disabled={hits.length === 0} onClick={() => stepHit(1)}>
              <Ic name="down" />
            </button>
            <button type="button" className="dv-btn is-ghost is-icon" aria-label={FIND_CLOSE} onClick={closeFind}>
              <Ic name="x" />
            </button>
          </div>
        )}

        {pdf && (
          <div className="dv-pillbar" role="toolbar" aria-label={PAGES_AND_ZOOM}>
            {count > 1 && (
              <>
                <button type="button" className="dv-btn is-ghost is-icon" aria-label={TOGGLE_PAGES} aria-pressed={rail} onClick={toggleRail}>
                  <Ic name="rail" />
                </button>
                <span className="dv-sep" />
              </>
            )}
            <button type="button" className="dv-btn is-ghost is-icon" aria-label={PREVIOUS_PAGE} disabled={near.page <= 1} onClick={() => goTo(near.page - 1)}>
              <Ic name="up" />
            </button>
            <span className="dv-pill-page" aria-live="polite">
              {pageOf(near.page, count)}
            </span>
            <button type="button" className="dv-btn is-ghost is-icon" aria-label={NEXT_PAGE} disabled={near.page >= count} onClick={() => goTo(near.page + 1)}>
              <Ic name="down" />
            </button>
            <span className="dv-sep" />
            <button type="button" className="dv-btn is-ghost is-icon" aria-label={ZOOM_OUT} disabled={z <= MIN_Z} onClick={() => step(-1)}>
              <Ic name="minus" />
            </button>
            <span className="dv-pill-num">{zoomWords(z)}</span>
            <button type="button" className="dv-btn is-ghost is-icon" aria-label={ZOOM_IN} disabled={z >= MAX_Z} onClick={() => step(1)}>
              <Ic name="plus" />
            </button>
            <button type="button" className="dv-btn is-ghost" aria-pressed={zoom.fit} onClick={fit}>
              {FIT}
            </button>
            <span className="dv-sep" />
            <button type="button" className="dv-btn is-ghost is-icon" aria-label={FIND_IN_PDF} aria-pressed={finding} onClick={() => (finding ? closeFind() : openFind())}>
              <Ic name="find" />
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

/* ---------- One page ---------- */

/** The most a canvas is drawn past CSS pixels: the screen's own, less for a
 *  page too large to afford it. */
const sharp = (w: number, h: number): number => Math.min(window.devicePixelRatio || 1, Math.sqrt(MAX_PIXELS / Math.max(1, w * h)));

const PdfPage = memo(function PdfPage({
  pdf,
  lib,
  n,
  w,
  h,
  top,
  left,
  scale,
  drawn,
  textOf,
  found,
  current,
  jump,
  onSheet,
}: {
  pdf: Open;
  lib: Pdfjs;
  n: number;
  w: number;
  h: number;
  top: number;
  left: number;
  /** CSS pixels a point, now; and the scale the canvas is drawn at, which
   *  follows it once the zoom rests. */
  scale: number;
  drawn: number;
  textOf: (n: number) => Promise<PageText>;
  /** Where find's words are on this page, and which of them is in front. */
  found: Hit[] | null;
  current: number;
  jump: number;
  onSheet: (n: number, sheet: Sheet) => void;
}) {
  const canvasRef = useRef<HTMLDivElement>(null);
  const textRef = useRef<HTMLDivElement>(null);
  const [page, setPage] = useState<PDFPageProxy | null>(null);
  const [words, setWords] = useState<{ divs: HTMLElement[]; text: PageText } | null>(null);

  useEffect(() => {
    let live = true;
    void pdf.doc.getPage(n).then(
      (p) => {
        if (!live) return;
        const sheet = p.getViewport({ scale: 1 });
        onSheet(n, { w: sheet.width, h: sheet.height });
        setPage(p);
      },
      () => {},
    );
    return () => {
      live = false;
    };
  }, [pdf, n, onSheet]);

  // The drawing. A new canvas each time, put in once it is whole.
  useEffect(() => {
    const holder = canvasRef.current;
    if (!page || !holder) return;
    const viewport = page.getViewport({ scale: drawn });
    const out = sharp(viewport.width, viewport.height);
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.floor(viewport.width * out));
    canvas.height = Math.max(1, Math.floor(viewport.height * out));
    const task = page.render({ canvas, viewport, transform: out === 1 ? undefined : [out, 0, 0, out, 0, 0] });
    task.promise.then(
      () => holder.replaceChildren(canvas),
      () => {
        // Cancelled, or a page the reader could not draw: it stays blank.
      },
    );
    return () => task.cancel();
  }, [page, drawn]);

  useEffect(
    () => () => {
      // What the page held is the reader's to free once nothing draws it.
      page?.cleanup();
    },
    [page],
  );

  // The words over the drawing, where they are drawn: what a selection
  // takes, and what find marks. They follow the zoom by a variable alone.
  useEffect(() => {
    const holder = textRef.current;
    if (!page || !holder) return;
    let live = true;
    let layer: InstanceType<Pdfjs["TextLayer"]> | null = null;
    void textOf(n).then(
      (text) => {
        if (!live) return;
        layer = new lib.TextLayer({ textContentSource: text.content, container: holder, viewport: page.getViewport({ scale: 1 }) });
        const made = layer;
        made.render().then(
          () => live && setWords({ divs: made.textDivs, text }),
          () => {},
        );
      },
      () => {},
    );
    return () => {
      live = false;
      layer?.cancel();
      holder.replaceChildren();
      setWords(null);
    };
  }, [page, lib, n, textOf]);

  // Find's marks: each piece of text a match runs through is cut at the
  // match's ends, and put back whole when the match is gone.
  useLayoutEffect(() => {
    if (!words || !found || found.length === 0) return;
    const { divs, text } = words;
    const cuts = new Map<number, { from: number; to: number; front: boolean }[]>();
    found.forEach((hit, k) => {
      let i = text.starts.length - 1;
      while (i > 0 && text.starts[i] > hit.a) i--;
      for (; i < text.starts.length && text.starts[i] < hit.b; i++) {
        const from = Math.max(0, hit.a - text.starts[i]);
        const to = Math.min(text.strs[i].length, hit.b - text.starts[i]);
        if (to <= from) continue;
        const held = cuts.get(i) ?? [];
        held.push({ from, to, front: k === current });
        cuts.set(i, held);
      }
    });
    let front: HTMLElement | null = null;
    for (const [i, marks] of cuts) {
      const div = divs[i];
      const str = text.strs[i];
      if (!div) continue;
      const parts: Node[] = [];
      let at = 0;
      for (const mark of marks) {
        if (mark.from > at) parts.push(document.createTextNode(str.slice(at, mark.from)));
        const span = document.createElement("span");
        span.className = `dv-pdf-hit${mark.front ? " is-front" : ""}`;
        span.textContent = str.slice(mark.from, mark.to);
        if (mark.front) front ??= span;
        parts.push(span);
        at = mark.to;
      }
      if (at < str.length) parts.push(document.createTextNode(str.slice(at)));
      div.replaceChildren(...parts);
    }
    (front as HTMLElement | null)?.scrollIntoView({ block: "center", inline: "nearest" });
    return () => {
      for (const i of cuts.keys()) if (divs[i]) divs[i].textContent = text.strs[i];
    };
    // `jump` brings the match in front into view again when it is asked for.
  }, [words, found, current, jump]);

  return (
    <div
      className="dv-pdf-page"
      data-page={n}
      style={{ top, left, width: w, height: h, ["--total-scale-factor" as string]: scale }}
      aria-label={pageLabel(n)}
      role="img"
    >
      <div ref={canvasRef} className="dv-pdf-canvas" />
      <div ref={textRef} className="dv-pdf-text" />
    </div>
  );
});

/* ---------- The rail ---------- */

function PdfRail({
  pdf,
  lib,
  count,
  first,
  own,
  page,
  onGo,
}: {
  pdf: Open;
  lib: Pdfjs;
  count: number;
  first: Sheet;
  own: Map<number, Sheet>;
  page: number;
  onGo: (page: number) => void;
}) {
  const railRef = useRef<HTMLElement>(null);
  // One thumbnail is drawn at a time, so they never hold up the pages.
  const line = useRef<Promise<unknown>>(Promise.resolve());
  const queue = useCallback((draw: () => Promise<unknown>) => {
    line.current = line.current.then(draw, draw);
  }, []);

  // The page being read stays in view in the rail.
  useEffect(() => {
    railRef.current?.querySelector(`[data-thumb="${page}"]`)?.scrollIntoView({ block: "nearest" });
  }, [page]);

  const thumbs: React.ReactNode[] = [];
  for (let n = 1; n <= count; n++) {
    const sheet = own.get(n) ?? first;
    thumbs.push(
      <PdfThumb key={n} pdf={pdf} lib={lib} n={n} h={Math.round((THUMB_W * sheet.h) / sheet.w)} on={n === page} railRef={railRef} queue={queue} onGo={onGo} />,
    );
  }
  return (
    <nav ref={railRef} className="dv-pdf-rail" aria-label={PAGES}>
      {thumbs}
    </nav>
  );
}

const PdfThumb = memo(function PdfThumb({
  pdf,
  lib,
  n,
  h,
  on,
  railRef,
  queue,
  onGo,
}: {
  pdf: Open;
  lib: Pdfjs;
  n: number;
  h: number;
  on: boolean;
  railRef: React.RefObject<HTMLElement | null>;
  queue: (draw: () => Promise<unknown>) => void;
  onGo: (page: number) => void;
}) {
  const ref = useRef<HTMLButtonElement>(null);
  const holder = useRef<HTMLElement>(null);
  const [near, setNear] = useState(false);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const seen = new IntersectionObserver((entries) => setNear(entries[entries.length - 1].isIntersecting), {
      root: railRef.current,
      rootMargin: "600px 0px",
    });
    seen.observe(el);
    return () => seen.disconnect();
  }, [railRef]);

  // Drawn while it is near the rail's window, and let go once it is far.
  useEffect(() => {
    const el = holder.current;
    if (!near || !el) return;
    let live = true;
    let cancel: (() => void) | null = null;
    queue(async () => {
      if (!live) return;
      try {
        const page = await pdf.doc.getPage(n);
        if (!live) return;
        const sheet = page.getViewport({ scale: 1 });
        const out = window.devicePixelRatio || 1;
        const viewport = page.getViewport({ scale: (THUMB_W / sheet.width) * out });
        const canvas = document.createElement("canvas");
        canvas.width = Math.max(1, Math.floor(viewport.width));
        canvas.height = Math.max(1, Math.floor(viewport.height));
        const task = page.render({ canvas, viewport });
        cancel = () => task.cancel();
        await task.promise;
        if (live) el.replaceChildren(canvas);
      } catch (e) {
        if (!lib.cancelled(e)) el.replaceChildren();
      }
    });
    return () => {
      live = false;
      cancel?.();
      el.replaceChildren();
    };
  }, [near, pdf, lib, n, queue]);

  return (
    <button
      ref={ref}
      type="button"
      className={`dv-pdf-thumb${on ? " is-on" : ""}`}
      data-thumb={n}
      aria-label={pageLabel(n)}
      aria-current={on ? "page" : undefined}
      onClick={() => onGo(n)}
    >
      <i ref={holder} style={{ height: h }} />
      {n}
    </button>
  );
});
