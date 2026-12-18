// The Drive's marks and a file's picture: its thumbnail, or the icon of its
// kind with the extension. Shared by the folder, the panel, the questions
// and the places in the sidebar.

import { useEffect, useRef, useState } from "react";
import { backend } from "./backend";
import { extLabel, thumbSrc, type DriveFile } from "./drive";
import { DRIVE_ICON_PATHS as PATHS, kindIcon, type DriveIconName } from "./driveIconPaths";

export { kindIcon, type DriveIconName };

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
