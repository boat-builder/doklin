// What the viewer's stages share (DriveViewer.tsx): the icons of its bars,
// what one stage is given, a stage's size, what this device keeps between
// two files (the backdrop, the sound, the page rail), and the two things a
// stage says in its middle: a file arriving, and one that did not.

import { useEffect, useLayoutEffect, useState, type MutableRefObject, type ReactNode, type RefObject } from "react";
import { backend } from "./backend";
import type { DriveAt, DriveFile, DriveThumb } from "./drive";
import { TRY_AGAIN, loadingWords } from "./driveWords";

/* ---------- Icons ---------- */

const PATHS = {
  back: "M10 4L6 8l4 4",
  forward: "M6 4l4 4-4 4",
  up: "M4 10l4-4 4 4",
  down: "M4 6l4 4 4-4",
  download: "M8 3v8 M5 8l3 3 3-3 M3 13h10",
  details: "M8 2.5a5.5 5.5 0 100 11 5.5 5.5 0 000-11z M8 7.5v3.5 M8 5v.5",
  minus: "M3.5 8h9",
  plus: "M3.5 8h9 M8 3.5v9",
  rail: "M2.5 3.5h11v9h-11z M6 3.5v9",
  find: "M7 2.5a4.5 4.5 0 100 9 4.5 4.5 0 000-9z M10.5 10.5l3 3",
  x: "M4 4l8 8 M12 4l-8 8",
  sound: "M2.5 6h2.5l3.5-3v10L5 10H2.5z M11 5.5a3.5 3.5 0 010 5",
  muted: "M2.5 6h2.5l3.5-3v10L5 10H2.5z M11 6l3 4 M14 6l-3 4",
  loop: "M4 6.5V6a2 2 0 012-2h6 M10 2l2 2-2 2 M12 9.5v.5a2 2 0 01-2 2H4 M6 14l-2-2 2-2",
  full: "M3 6V3h3 M10 3h3v3 M13 10v3h-3 M6 13H3v-3",
  unfull: "M6 3v3H3 M13 6h-3V3 M10 13v-3h3 M3 10h3v3",
  comments: "M2.5 4.5a2 2 0 012-2h7a2 2 0 012 2v5a2 2 0 01-2 2H7.5L4.5 14v-2.5a2 2 0 01-2-2z",
  link: "M6.6 9.4l2.8-2.8 M7.2 4.6l.9-.9a2.6 2.6 0 013.7 3.7l-.9.9 M8.8 11.4l-.9.9a2.6 2.6 0 01-3.7-3.7l.9-.9",
} as const;

/** Drawn in one piece, not in lines. */
const FILLED = {
  play: "M5 3l8 5-8 5z",
  pause: "M4 3h3v10H4z M9 3h3v10H9z",
} as const;

export type ViewerIcon = keyof typeof PATHS | keyof typeof FILLED;

export function Ic({ name, size = 16 }: { name: ViewerIcon; size?: number }) {
  const filled = name in FILLED;
  return (
    <svg className={`dv-ic${filled ? " is-filled" : ""}`} width={size} height={size} viewBox="0 0 16 16" aria-hidden>
      <path d={filled ? FILLED[name as keyof typeof FILLED] : PATHS[name as keyof typeof PATHS]} />
    </svg>
  );
}

/* ---------- A stage ---------- */

/** A key the stage took: the viewer then keeps it from everything else. */
export type StageKeys = (e: KeyboardEvent) => boolean;

/** Why a stage shows the file's card in place of the file. */
export type Cant = "play" | "locked" | "damaged" | "preview";

/** What every stage is given: the version to show, and how it tells the
 *  viewer what came of it. */
export type StageProps = {
  root: string;
  file: DriveFile;
  /** The version shown: the file's current one, or an older one. */
  at: DriveAt;
  /** That version's thumbnail and size in bytes. */
  thumb: DriveThumb;
  size: number;
  /** The stage's own keys, asked before the viewer's. */
  keys: MutableRefObject<StageKeys | null>;
  /** The version is on the screen. */
  onShown: () => void;
  /** It cannot be shown here: the file's card says so. */
  onCant: (why: Cant) => void;
};

/** An element's size, kept as it changes. */
export function useSize(ref: RefObject<HTMLElement | null>): { w: number; h: number } {
  const [size, setSize] = useState({ w: 0, h: 0 });
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const read = () => {
      const w = el.clientWidth;
      const h = el.clientHeight;
      setSize((was) => (was.w === w && was.h === h ? was : { w, h }));
    };
    read();
    const seen = new ResizeObserver(read);
    seen.observe(el);
    return () => seen.disconnect();
  }, [ref]);
  return size;
}

/* ---------- Kept per device ---------- */

/** What this device keeps of the viewer, under one name each. */
export function kept(name: string): string | null {
  try {
    return localStorage.getItem(`doklin:drive-viewer-${name}`);
  } catch {
    return null;
  }
}

export function keep(name: string, value: string): void {
  try {
    localStorage.setItem(`doklin:drive-viewer-${name}`, value);
  } catch {
    // A device that keeps nothing starts each time as new.
  }
}

/* ---------- Arriving ---------- */

/** How much of a version has arrived on this device, where it keeps a copy
 *  (a Mac): null until the first word of it. */
export function useArriving(root: string, at: DriveAt): { done: number; total: number | null } | null {
  const [state, setState] = useState<{ key: string; done: number; total: number | null } | null>(null);
  const key = `${at.file}:${at.version}`;
  useEffect(() => {
    const drive = backend.drive;
    if (!drive) return;
    return drive.onLoading((e) => {
      if (e.root === root && e.file === at.file && e.version === at.version) {
        setState({ key: `${e.file}:${e.version}`, done: e.done, total: e.total });
      }
    });
  }, [root, at.file, at.version]);
  return state && state.key === key ? state : null;
}

/** "Loading 12 of 48 MB", with how far along it is. `over` when it lies on
 *  a picture already there, else it stands in the stage's middle. */
export function Arriving({
  arriving,
  over = false,
}: {
  arriving: { done: number; total: number | null } | null;
  over?: boolean;
}) {
  const part = arriving && arriving.total ? Math.min(1, arriving.done / arriving.total) : null;
  return (
    <div className={`dv-arriving${over ? " is-over" : ""}`} role="status">
      <span
        className={`dv-ring${part === null ? " is-turning" : ""}`}
        style={part === null ? undefined : { ["--dv-part" as string]: `${Math.round(part * 100)}%` }}
        aria-hidden
      />
      {loadingWords(arriving?.done ?? 0, arriving?.total ?? null)}
    </div>
  );
}

/** A sentence in the stage's middle, with what can be done about it. */
export function StageSays({ text, onRetry, children }: { text: string; onRetry?: () => void; children?: ReactNode }) {
  return (
    <div className="dv-says" role="alert">
      <p>{text}</p>
      <div className="dv-says-acts">
        {onRetry && (
          <button type="button" className="dv-btn" onClick={onRetry}>
            {TRY_AGAIN}
          </button>
        )}
        {children}
      </div>
    </div>
  );
}

/** A failure as a sentence: the worker's own, or the backend's. */
export const sentence = (e: unknown): string => (e instanceof Error ? e.message : String(e));
