// The viewer's stage for a picture (`view` image, svg, preview): what shows
// first is the small thumbnail, then the larger preview, then the file
// (docs/drive-plan.md, *The viewer*). It fits the stage; +, −, a pinch and
// ⌘-scroll zoom at the pointer, a drag pans, 0 fits and 1 is actual size.
//
// Zooming resizes the picture's layout box and only ever translates it:
// WKWebView draws a scaled layer once and stretches that, which blurs
// (FigureZoom.tsx has the long form). Drive bytes are an `<img>`'s and
// nothing else's: never a frame (*Downloads*, the trap).

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { backend } from "./backend";
import { seeThrough, thumbSrc } from "./drive";
import {
  ACTUAL_SIZE,
  BACKDROPS,
  FIT,
  ZOOM,
  ZOOM_IN,
  ZOOM_OUT,
  backdropWords,
  couldntShow,
  pixelsWords,
  zoomWords,
} from "./driveWords";
import { Arriving, Ic, StageSays, keep, kept, sentence, useArriving, useSize, type StageProps } from "./DriveViewerParts";

/** Where the picture is: fitted, or at a scale with its corner at x, y. */
type Place = { fit: true } | { fit: false; scale: number; x: number; y: number };

type Backdrop = keyof typeof BACKDROPS;
const BACKDROP_ORDER: Backdrop[] = ["checks", "light", "dark"];

// The room a fitted picture keeps from the stage's edges: the round buttons
// beside it, the bar under it. A zoomed one can be dragged until any part of
// it is inside that room.
const PAD = { top: 56, side: 64, bottom: 72 };
const STOPS = [0.05, 0.1, 0.25, 0.33, 0.5, 0.67, 0.75, 1, 1.25, 1.5, 2, 3, 4, 6, 8, 12, 16, 32];
const MIN_SCALE = 0.05;

export default function DriveViewerImage({
  root,
  file,
  at,
  thumb,
  keys,
  onShown,
  onCant,
  previewOnly = false,
}: StageProps & {
  /** A type shown by its larger thumbnail alone (`view` preview). */
  previewOnly?: boolean;
}) {
  const stageRef = useRef<HTMLDivElement>(null);
  const stage = useSize(stageRef);
  const small = thumbSrc(thumb);
  const [large, setLarge] = useState<string | null>(null);
  const [largeReady, setLargeReady] = useState(false);
  const [full, setFull] = useState<string | null>(null);
  const [fullReady, setFullReady] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const arriving = useArriving(root, at);
  // The picture's own size in pixels: the worker's word for it, until the
  // picture itself says. `sure` once one of them has.
  const [nat, setNat] = useState<{ w: number; h: number; sure: boolean } | null>(
    thumb.w && thumb.h ? { w: thumb.w, h: thumb.h, sure: true } : null,
  );
  // How many of the picture's pixels there are to show: a preview has fewer.
  const [pixels, setPixels] = useState<number | null>(null);
  const [place, setPlace] = useState<Place>({ fit: true });
  const [easing, setEasing] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [backdrop, setBackdrop] = useState<Backdrop>(() => {
    const was = kept("backdrop") as Backdrop | null;
    return was && BACKDROP_ORDER.includes(was) ? was : "checks";
  });
  const alpha = seeThrough(file);
  const vector = file.view === "svg";

  /* ---------- What arrives ---------- */

  useEffect(() => {
    const drive = backend.drive;
    if (!drive) return;
    let live = true;
    setError(null);
    if (thumb.state === "made") {
      drive.preview(root, at.space, at.file, at.version).then(
        (url) => {
          if (!live) return;
          if (url) setLarge(url);
          else if (previewOnly) onCant("preview");
        },
        (e) => {
          if (!live) return;
          // The file itself is still on its way: the preview was only ahead of it.
          if (previewOnly) setError(sentence(e));
        },
      );
    } else if (previewOnly) {
      onCant("preview");
    }
    if (!previewOnly) {
      drive.show(root, at).then(
        (shown) => live && setFull(shown.url),
        (e) => live && setError(sentence(e)),
      );
    }
    return () => {
      live = false;
    };
    // `at` is named by its parts: the same version read again is the same.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [root, at.space, at.file, at.version, previewOnly, thumb.state, attempt]);

  // A layer is shown once it is decoded, so no half-drawn picture flashes.
  const ready = (img: HTMLImageElement, then: () => void) => {
    const done = () => {
      if (img.isConnected) then();
    };
    if (typeof img.decode === "function") void img.decode().then(done, done);
    else done();
  };

  const onLayer = (which: "small" | "large" | "full") => (e: React.SyntheticEvent<HTMLImageElement>) => {
    const img = e.currentTarget;
    const w = img.naturalWidth;
    const h = img.naturalHeight;
    if (which === "full") {
      ready(img, () => {
        if (w && h) setNat({ w, h, sure: true });
        setPixels(w);
        setFullReady(true);
        onShown();
      });
      return;
    }
    // A thumbnail says the picture's shape, never its size.
    if (w && h) setNat((was) => was ?? { w, h, sure: false });
    if (which === "large") {
      ready(img, () => {
        setLargeReady(true);
        if (previewOnly) {
          setPixels(w);
          onShown();
        }
      });
    }
  };

  /* ---------- Where it sits ---------- */

  const room = {
    w: Math.max(1, stage.w - PAD.side * 2),
    h: Math.max(1, stage.h - PAD.top - PAD.bottom),
  };
  // A picture is never blown up to fit, but a drawing may be: it stays crisp.
  // One whose size is not yet known fills the room, by its shape.
  const fitScale = nat ? Math.min(room.w / nat.w, room.h / nat.h, nat.sure && !vector ? 1 : Infinity) : 1;
  // A preview is not zoomed past twice its own pixels.
  const maxScale = nat ? Math.max(fitScale, previewOnly && pixels ? (pixels / nat.w) * 2 : vector ? 64 : 32) : 1;
  const minScale = Math.min(fitScale, MIN_SCALE);

  /** Keep the picture where it can be seen: in the middle on an axis it is
   *  smaller than the room on, else with its edges outside the room. */
  const held = useCallback(
    (scale: number, x: number, y: number): { x: number; y: number } => {
      if (!nat) return { x, y };
      const w = nat.w * scale;
      const h = nat.h * scale;
      return {
        x: w <= room.w ? PAD.side + (room.w - w) / 2 : Math.min(PAD.side, Math.max(stage.w - PAD.side - w, x)),
        y: h <= room.h ? PAD.top + (room.h - h) / 2 : Math.min(PAD.top, Math.max(stage.h - PAD.bottom - h, y)),
      };
    },
    [nat, room.w, room.h, stage.w, stage.h],
  );

  const scale = place.fit ? fitScale : place.scale;
  const at0 = held(scale, place.fit ? 0 : place.x, place.fit ? 0 : place.y);
  // Read by the handlers below, which outlive a render.
  const now = useRef({ scale, x: at0.x, y: at0.y, fitScale, maxScale, minScale, held, stage });
  useLayoutEffect(() => {
    now.current = { scale, x: at0.x, y: at0.y, fitScale, maxScale, minScale, held, stage };
  });

  /** Zoom to `next`, keeping the point of the picture under px, py (the
   *  stage's own pixels) where it is. */
  const zoomTo = useCallback((next: number, px?: number, py?: number, ease = false) => {
    const n = now.current;
    const to = Math.min(n.maxScale, Math.max(n.minScale, next));
    const cx = px ?? n.stage.w / 2;
    const cy = py ?? n.stage.h / 2;
    const k = to / n.scale;
    const spot = n.held(to, cx - (cx - n.x) * k, cy - (cy - n.y) * k);
    setEasing(ease);
    setPlace({ fit: false, scale: to, ...spot });
  }, []);

  const fit = useCallback((ease = true) => {
    setEasing(ease);
    setPlace({ fit: true });
  }, []);

  const step = useCallback(
    (by: 1 | -1) => {
      const n = now.current;
      // The next stop that way, the fitted size being one of them.
      const stops = [...STOPS, n.fitScale].sort((a, b) => a - b);
      const next = by > 0 ? stops.find((s) => s > n.scale * 1.01) : [...stops].reverse().find((s) => s < n.scale * 0.99);
      if (next !== undefined) zoomTo(next, undefined, undefined, true);
    },
    [zoomTo],
  );

  // The wheel: a pinch on a trackpad arrives as a wheel with Ctrl held, and
  // ⌘-scroll zooms too; any other scroll moves a zoomed picture. Safari and
  // the Mac app's web view say a pinch as a gesture of their own.
  useEffect(() => {
    const el = stageRef.current;
    if (!el) return;
    const point = (e: { clientX: number; clientY: number }) => {
      const box = el.getBoundingClientRect();
      return { x: e.clientX - box.left, y: e.clientY - box.top };
    };
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const n = now.current;
      if (e.ctrlKey || e.metaKey) {
        const p = point(e);
        // A mouse's wheel turns in steps a trackpad's pinch does not.
        const by = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaY;
        zoomTo(n.scale * Math.exp(-by * (e.ctrlKey ? 0.01 : 0.004)), p.x, p.y);
        return;
      }
      if (n.scale <= n.fitScale) return;
      const spot = n.held(n.scale, n.x - e.deltaX, n.y - e.deltaY);
      setEasing(false);
      setPlace({ fit: false, scale: n.scale, ...spot });
    };
    let from = 1;
    const onGestureStart = (e: Event) => {
      e.preventDefault();
      from = now.current.scale;
    };
    const onGestureChange = (e: Event) => {
      e.preventDefault();
      const g = e as Event & { scale: number; clientX: number; clientY: number };
      const p = point(g);
      zoomTo(from * g.scale, p.x, p.y);
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    el.addEventListener("gesturestart", onGestureStart);
    el.addEventListener("gesturechange", onGestureChange);
    return () => {
      el.removeEventListener("wheel", onWheel);
      el.removeEventListener("gesturestart", onGestureStart);
      el.removeEventListener("gesturechange", onGestureChange);
    };
  }, [zoomTo]);

  // A drag pans.
  const drag = useRef<{ id: number; px: number; py: number; x: number; y: number } | null>(null);
  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || (e.target as HTMLElement).closest("button")) return;
    const n = now.current;
    if (n.scale <= n.fitScale) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = { id: e.pointerId, px: e.clientX, py: e.clientY, x: n.x, y: n.y };
    setDragging(true);
  };
  const onPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d || d.id !== e.pointerId) return;
    const n = now.current;
    const spot = n.held(n.scale, d.x + e.clientX - d.px, d.y + e.clientY - d.py);
    setEasing(false);
    setPlace({ fit: false, scale: n.scale, ...spot });
  };
  const onPointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (drag.current?.id !== e.pointerId) return;
    drag.current = null;
    setDragging(false);
  };
  // A double click goes between fitted and actual size, at the pointer.
  const onDoubleClick = (e: React.MouseEvent<HTMLDivElement>) => {
    if ((e.target as HTMLElement).closest("button")) return;
    const n = now.current;
    const box = e.currentTarget.getBoundingClientRect();
    if (Math.abs(n.scale - n.fitScale) < 0.001 && n.fitScale < 1) zoomTo(1, e.clientX - box.left, e.clientY - box.top, true);
    else fit();
  };

  const nextBackdrop = useCallback(() => {
    setBackdrop((was) => {
      const next = BACKDROP_ORDER[(BACKDROP_ORDER.indexOf(was) + 1) % BACKDROP_ORDER.length];
      keep("backdrop", next);
      return next;
    });
  }, []);

  useEffect(() => {
    keys.current = (e) => {
      if (e.altKey) return false;
      const mod = e.metaKey || e.ctrlKey;
      if (e.key === "+" || e.key === "=") step(1);
      else if (e.key === "-" || e.key === "_") step(-1);
      else if (e.key === "0") fit();
      else if (e.key === "1" && !mod && !previewOnly) zoomTo(1, undefined, undefined, true);
      else return false;
      return true;
    };
    return () => {
      keys.current = null;
    };
  }, [keys, step, fit, zoomTo, previewOnly]);

  /* ---------- Drawn ---------- */

  if (error && !fullReady) {
    return (
      <div className="dv-fill" ref={stageRef}>
        <StageSays text={error} onRetry={() => setAttempt((n) => n + 1)} />
      </div>
    );
  }

  const w = nat ? Math.max(1, Math.round(nat.w * scale)) : 0;
  const h = nat ? Math.max(1, Math.round(nat.h * scale)) : 0;
  const shown = previewOnly ? largeReady : fullReady;
  const canPan = scale > fitScale + 0.0001;
  // Each layer goes once the one over it is drawn: a see-through picture
  // would show a still of itself underneath.
  const top = fullReady ? "full" : largeReady ? "large" : "small";
  const sized = nat !== null && stage.w > 0;

  return (
    <div
      ref={stageRef}
      className={`dv-fill dv-image${canPan ? " can-pan" : ""}${dragging ? " is-dragging" : ""}`}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerUp}
      onDoubleClick={onDoubleClick}
    >
      <div
        className={`dv-pic${easing ? " is-easing" : ""}${alpha && shown ? ` on-${backdrop}` : ""}${
          !vector && scale >= 6 ? " is-pixels" : ""
        }`}
        style={{
          width: w,
          height: h,
          transform: `translate3d(${Math.round(at0.x)}px, ${Math.round(at0.y)}px, 0)`,
          visibility: sized ? "visible" : "hidden",
        }}
      >
        {small && top === "small" && <img className="dv-layer is-small" src={small} alt="" draggable={false} onLoad={onLayer("small")} />}
        {large && top !== "full" && (
          <img
            className={`dv-layer${largeReady ? "" : " is-waiting"}`}
            src={large}
            alt={previewOnly ? file.name : ""}
            draggable={false}
            onLoad={onLayer("large")}
            onError={() => previewOnly && onCant("preview")}
          />
        )}
        {full && (
          <img
            className={`dv-layer${fullReady ? "" : " is-waiting"}`}
            src={full}
            alt={file.name}
            draggable={false}
            onLoad={onLayer("full")}
            onError={() => setError(couldntShow(file.name))}
          />
        )}
      </div>

      {!shown && <Arriving arriving={arriving} over={sized && (small !== null || largeReady)} />}

      {sized && (
        <div className="dv-pillbar" role="toolbar" aria-label={ZOOM}>
          <button type="button" className="dv-btn is-ghost is-icon" aria-label={ZOOM_OUT} onClick={() => step(-1)} disabled={scale <= minScale}>
            <Ic name="minus" />
          </button>
          <span className="dv-pill-num" aria-live="polite">
            {zoomWords(scale)}
          </span>
          <button type="button" className="dv-btn is-ghost is-icon" aria-label={ZOOM_IN} onClick={() => step(1)} disabled={scale >= maxScale}>
            <Ic name="plus" />
          </button>
          <span className="dv-sep" />
          <button type="button" className="dv-btn is-ghost" onClick={() => fit()} aria-pressed={place.fit}>
            {FIT}
          </button>
          {!previewOnly && (
            <button type="button" className="dv-btn is-ghost" onClick={() => zoomTo(1, undefined, undefined, true)}>
              {ACTUAL_SIZE}
            </button>
          )}
          {alpha && (
            <>
              <span className="dv-sep" />
              <button type="button" className="dv-btn is-ghost" onClick={nextBackdrop}>
                {backdropWords(BACKDROPS[backdrop])}
              </button>
            </>
          )}
          {nat?.sure && (
            <>
              <span className="dv-sep" />
              <span className="dv-pill-dim">{pixelsWords(nat.w, nat.h)}</span>
            </>
          )}
        </div>
      )}
    </div>
  );
}
