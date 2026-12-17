// The Drive's marks and a file's picture: its thumbnail, or the icon of its
// kind with the extension. Shared by the folder, the panel, the questions
// and the places in the sidebar.

import { useEffect, useRef, useState } from "react";
import { backend } from "./backend";
import { extLabel, thumbSrc, type DriveFile, type DriveKind } from "./drive";

const PATHS = {
  file: "M4 2h5l3 3v9H4z M9 2v3h3",
  drive: "M2.5 4h11v8h-11z M2.5 9.5h11 M11 11h.5",
  folder: "M2 4.5h4l1.5 1.5H14v6.5H2z",
  image: "M2.5 3.5h11v9h-11z M2.5 10l3-3 3 3 2-2 3 3",
  up: "M8 11V3 M5 6l3-3 3 3 M3 13h10",
  down: "M8 3v8 M5 8l3 3 3-3 M3 13h10",
  people:
    "M6 7a2 2 0 100-4 2 2 0 000 4z M2.5 13c0-2 1.5-3.5 3.5-3.5s3.5 1.5 3.5 3.5 M11 7.2a1.8 1.8 0 000-3.6 M11.5 9.6c1.3.4 2 1.7 2 3.4",
  trash: "M3 4.5h10 M6 4.5V3h4v1.5 M4.5 4.5l.5 8.5h6l.5-8.5",
  grid: "M3 3h4v4H3z M9 3h4v4H9z M3 9h4v4H3z M9 9h4v4H9z",
  list: "M3 4h10 M3 8h10 M3 12h10",
  lock: "M4 7.5h8v6H4z M5.5 7.5V5.5a2.5 2.5 0 015 0v2",
  chev: "M6 4l4 4-4 4",
  x: "M4 4l8 8 M12 4l-8 8",
  me: "M8 8a2.5 2.5 0 100-5 2.5 2.5 0 000 5z M3 13.5c0-2.5 2-4 5-4s5 1.5 5 4",
  lib: "M3.5 3v10 M6.5 3v10 M9.5 3.5l3 9.5",
  refresh: "M13 8a5 5 0 11-1.5-3.5 M13 3v2.5h-2.5",
  video: "M2.5 4h8v8h-8z M10.5 7l3-2v6l-3-2",
  audio: "M6 11.5V3.5l6-1v8 M6 11.5a1.75 1.75 0 11-3.5 0 1.75 1.75 0 013.5 0z M12 10.5a1.75 1.75 0 11-3.5 0 1.75 1.75 0 013.5 0z",
  text: "M4 2h5l3 3v9H4z M9 2v3h3 M6 8h4 M6 10.5h4",
  sheet: "M2.5 3.5h11v9h-11z M2.5 6.5h11 M2.5 9.5h11 M6.5 3.5v9",
  slides: "M2.5 3.5h11v7h-11z M8 10.5v3 M5.5 13.5h5",
  archive: "M3 3h10v3H3z M4 6v7h8V6 M6.5 8.5h3",
  font: "M4 13L8 3l4 10 M5.5 9.5h5",
  design: "M3 13l1-4 7-7 3 3-7 7z M9.5 3.5l3 3",
  vector: "M3.5 12.5c0-5 4-9 9-9 M2.5 11.5h2v2h-2z M11.5 2.5h2v2h-2z",
  play: "M5.5 3.5v9l7-4.5z",
  pause: "M5.5 3.5v9 M10.5 3.5v9",
  check: "M3.5 8.5l3 3 6-7",
} as const;

export type DriveIconName = keyof typeof PATHS;

export function DriveIcon({ name, size = 16, label, className }: { name: DriveIconName; size?: number; label?: string; className?: string }) {
  return (
    <svg
      className={`drive-ic${className ? ` ${className}` : ""}`}
      width={size}
      height={size}
      viewBox="0 0 16 16"
      role={label ? "img" : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
    >
      <path d={PATHS[name]} />
    </svg>
  );
}

/** The icon a kind is shown by (the kind is the worker's, rule 8). */
const KIND_ICON: Record<DriveKind, DriveIconName> = {
  image: "image",
  vector: "vector",
  pdf: "text",
  video: "video",
  audio: "audio",
  design: "design",
  text: "text",
  sheet: "sheet",
  slides: "slides",
  archive: "archive",
  font: "font",
  file: "file",
};

export const kindIcon = (kind: DriveKind): DriveIconName => KIND_ICON[kind] ?? "file";

// An SVG the app draws itself (`thumb.state` "self"): its address once it
// was asked for, so a tile scrolled back into view asks nothing again.
const selfShown = new Map<string, Promise<string | null>>();

function showSelf(root: string, file: DriveFile, version: number): Promise<string | null> {
  const key = `${root}\n${file.id}\n${version}`;
  let shown = selfShown.get(key);
  if (!shown) {
    const drive = backend.drive;
    shown = drive
      ? drive.show(root, { space: file.space, file: file.id, version, name: file.name }).then(
          (s) => s.url,
          () => {
            // Asked again the next time it is shown.
            selfShown.delete(key);
            return null;
          },
        )
      : Promise.resolve(null);
    selfShown.set(key, shown);
  }
  return shown;
}

/** A file's picture: its small thumbnail, the file itself for an SVG the
 *  app draws (asked for only once the tile is in view), else the icon of
 *  its kind over its extension. `version` and `thumb` name an older version
 *  (the questions); without them, the current one. */
export function DriveThumb({
  root,
  file,
  version,
  thumb,
  small = false,
  children,
}: {
  root: string;
  file: DriveFile;
  version?: number;
  thumb?: DriveFile["thumb"];
  /** A list row's: the icon alone, no extension. */
  small?: boolean;
  /** What lies over the picture: progress, a drop's words. */
  children?: React.ReactNode;
}) {
  const of = thumb ?? file.thumb;
  const v = version ?? file.version;
  const made = thumbSrc(of);
  const self = of.state === "self";
  const ref = useRef<HTMLDivElement>(null);
  const [drawn, setDrawn] = useState<string | null>(null);
  // The address belongs to the version it was asked for.
  const [drawnFor, setDrawnFor] = useState("");
  const key = `${file.id}:${v}`;

  useEffect(() => {
    if (!self || made) return;
    const el = ref.current;
    if (!el) return;
    let live = true;
    const ask = () =>
      void showSelf(root, file, v).then((url) => {
        if (!live) return;
        setDrawn(url);
        setDrawnFor(key);
      });
    if (typeof IntersectionObserver === "undefined") {
      ask();
      return () => {
        live = false;
      };
    }
    const seen = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting)) {
        seen.disconnect();
        ask();
      }
    });
    seen.observe(el);
    return () => {
      live = false;
      seen.disconnect();
    };
    // The file is named by `key`: a row read again is the same file.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [root, key, self, made]);

  const src = made ?? (self && drawnFor === key ? drawn : null);
  return (
    <div ref={ref} className={`drive-thumb${small ? " is-small" : ""}${src ? " has-picture" : ""}`}>
      {src ? (
        <img src={src} alt="" draggable={false} loading="lazy" decoding="async" />
      ) : (
        <span className="drive-thumb-icon">
          <DriveIcon name={kindIcon(file.kind)} size={small ? 16 : 28} />
          {!small && file.type && <span className="drive-ext">{extLabel(file)}</span>}
        </span>
      )}
      {file.kind === "video" && !small && (
        <span className="drive-thumb-play" aria-hidden>
          <DriveIcon name="play" size={14} />
        </span>
      )}
      {children}
    </div>
  );
}
