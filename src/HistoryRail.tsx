// A document's version history, as a right rail: who changed it and when,
// by day, with the document never leaving the screen. Choosing a version
// shows it where the document is (VersionPreview.tsx), and putting it back
// is there. The rail itself changes nothing but a version's name, which
// keeps that version for good.
//
// On a Mac the versions this device holds show when the domain takes long
// to answer, and are marked as what they are until it has: an answer that
// is nearly always there at once is never a list that jumps.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Avatar from "./Avatar";
import type { History } from "./backend";
import {
  HISTORY_EMPTY,
  HISTORY_PARTIAL,
  HISTORY_PROMISE,
  HISTORY_TITLE,
  goesBack,
  groupByDay,
  isRecent,
  restoredFrom,
  rowName,
  timeLabel,
  versionsCount,
  type Maker,
} from "./historyWords";
import type { FileHistory, FileVersion, VersionAt } from "./versions";

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** How long the whole list may take before this device's part of it shows. */
const PATIENCE_MS = 600;
/** How long a document must be left alone before its list is read again. */
const SETTLED_MS = 2000;

/** What tells two versions of a list apart. */
export const versionKey = (v: VersionAt): string => `${v.ts}-${v.hash}-${v.kept?.rev ?? ""}`;

function PinIcon() {
  return (
    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="M8 3h8M9 3v6l-3 5h12l-3-5V3M12 14v7" />
    </svg>
  );
}

/** A version's name being typed, in its row. */
function NameField({ name, onDone }: { name: string; onDone: (name: string | null) => void }) {
  const [text, setText] = useState(name);
  const done = useRef(false);
  const finish = (said: string | null) => {
    if (done.current) return;
    done.current = true;
    onDone(said);
  };
  return (
    <input
      className="history-name-input"
      aria-label="Name this version"
      placeholder="Name this version"
      data-testid="name-version-input"
      autoFocus
      value={text}
      onFocus={(e) => e.target.select()}
      onChange={(e) => setText(e.target.value)}
      onBlur={() => finish(text)}
      onKeyDown={(e) => {
        if (e.key !== "Enter" && e.key !== "Escape") return;
        e.preventDefault();
        finish(e.key === "Enter" ? text : null);
      }}
    />
  );
}

function VersionRow({
  version,
  maker,
  plain,
  selected,
  onSelect,
  onName,
}: {
  version: FileVersion;
  maker: Maker | null;
  /** Nobody is named in this whole list, which is one device's own. */
  plain: boolean;
  selected: boolean;
  onSelect: () => void;
  /** Call it something (null: nothing); absent where that can't be done. */
  onName?: (name: string | null) => void;
}) {
  const [naming, setNaming] = useState(false);
  const who = rowName(version, maker);
  const again = restoredFrom(version);
  const title = version.label ?? (plain ? timeLabel(version.ts) : who);
  return (
    <li className={`history-version ${selected ? "is-active" : ""}`} data-testid="history-version" data-ts={version.ts} data-source={version.source}>
      <button className="history-version-pick" aria-current={selected} onClick={onSelect}>
        {!plain && <Avatar name={maker?.name ?? version.device ?? ""} size={22} agent={maker?.agent ?? false} />}
        <span className="history-version-words">
          <span className="history-version-line">
            {version.label !== null && (
              <span className="history-version-pin" title="Named, so it is always kept">
                <PinIcon />
              </span>
            )}
            <span className={version.label === null ? "history-version-name" : "history-version-name is-label"} data-testid="history-version-name">
              {title}
            </span>
            {version.current && <span className="history-tag is-now">Now</span>}
            {maker?.agent && version.label === null && <span className="history-tag">Agent</span>}
          </span>
          {version.label !== null && !plain && <span className="history-version-who">{who}</span>}
          {(version.label !== null || !plain) && <span className="history-version-meta">{timeLabel(version.ts)}</span>}
          {again && (
            <span className="history-version-meta" data-testid="history-restored-from">
              {again}
            </span>
          )}
        </span>
      </button>
      {onName &&
        (naming ? (
          <NameField
            name={version.label ?? ""}
            onDone={(name) => {
              setNaming(false);
              if (name !== null && name.trim() !== (version.label ?? "")) onName(name.trim() || null);
            }}
          />
        ) : (
          <button
            className="history-version-rename"
            data-testid="name-version"
            title={version.label === null ? "Name this version, so it is always kept" : "Rename this version"}
            aria-label={version.label === null ? "Name this version" : "Rename this version"}
            onClick={() => setNaming(true)}
          >
            <PinIcon />
          </button>
        ))}
    </li>
  );
}

export default function HistoryRail({
  history: store,
  docPath,
  selected,
  whoIs,
  onSelect,
  onClose,
  reloadToken,
  stamp,
  onError,
}: {
  history: History;
  /** The document whose versions these are: absolute. */
  docPath: string;
  /** The version being read, by `versionKey`; null while the document shows. */
  selected: string | null;
  /** Whom an id names; null for nobody the workspace knows. */
  whoIs: (id: string | null) => Maker | null;
  /** A version was chosen, of the list kept at `root`; null for the document
   *  as it is now. */
  onSelect: (version: FileVersion | null, root: string) => void;
  onClose: () => void;
  /** Another number reads the list again: a version was put back. */
  reloadToken: number;
  /** When the document was last edited: the list is read again once that has
   *  settled. */
  stamp: number | null;
  onError: (message: string) => void;
}) {
  const [shown, setShown] = useState<{ path: string; history: FileHistory; whole: boolean } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [opened, setOpened] = useState<Set<number>>(new Set());
  const asked = useRef(0);

  const load = useCallback(async () => {
    const ask = (asked.current += 1);
    const late = () => asked.current !== ask;
    const timer = window.setTimeout(() => {
      void store.here?.(docPath).then(
        (history) => {
          // What is shown already is the whole list as it was a moment ago.
          if (!late()) setShown((was) => (was?.path === docPath ? was : { path: docPath, history, whole: false }));
        },
        () => {},
      );
    }, PATIENCE_MS);
    try {
      const history = await store.list(docPath);
      if (late()) return;
      asked.current += 1;
      setShown({ path: docPath, history, whole: true });
      setError(null);
    } catch (e) {
      if (late()) return;
      asked.current += 1;
      setError(errText(e));
    } finally {
      window.clearTimeout(timer);
    }
  }, [docPath, store]);

  useEffect(() => {
    void load();
    return () => void (asked.current += 1);
  }, [load, reloadToken]);
  const read = useRef(stamp);
  useEffect(() => {
    if (read.current === stamp) return;
    const timer = window.setTimeout(() => {
      read.current = stamp;
      void load();
    }, SETTLED_MS);
    return () => window.clearTimeout(timer);
  }, [stamp, load]);

  const here = shown?.path === docPath ? shown : null;
  const versions = useMemo(() => here?.history.versions ?? [], [here]);
  const groups = useMemo(() => groupByDay(versions), [versions]);
  const plain = versions.every((v) => v.by === null && v.device === versions[0].device);

  const name = useCallback(
    async (version: FileVersion, root: string, said: string | null) => {
      try {
        await store.name(root, version, version.current, said);
      } catch (e) {
        onError(errText(e));
      }
      await load();
    },
    [store, load, onError],
  );

  return (
    <aside className="history-rail" aria-label={HISTORY_TITLE} data-testid="history-rail">
      <div className="history-rail-head">
        <div className="history-rail-title">{HISTORY_TITLE}</div>
        <button className="history-rail-close" onClick={onClose} aria-label="Close version history">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden>
            <line x1="5" y1="5" x2="19" y2="19" />
            <line x1="19" y1="5" x2="5" y2="19" />
          </svg>
        </button>
      </div>
      <p className="history-rail-promise" data-testid="history-promise">
        {HISTORY_PROMISE}
      </p>

      <div className="history-rail-list">
        {error && (
          <div className="history-rail-hint is-error" data-testid="history-error">
            {error}
          </div>
        )}
        {!here && !error && <div className="history-rail-hint">Reading its versions…</div>}
        {here && versions.length === 0 && !error && (
          <div className="history-rail-hint" data-testid="history-empty">
            {HISTORY_EMPTY}
          </div>
        )}
        {here &&
          groups.map((group) => {
            const recent = isRecent(group.day);
            const open = recent || opened.has(group.day);
            return (
              <div className="history-day" key={group.day}>
                {recent ? (
                  <div className="history-day-head">{group.label}</div>
                ) : (
                  <button
                    className="history-day-head"
                    data-testid="history-day"
                    aria-expanded={open}
                    onClick={() =>
                      setOpened((was) => {
                        const next = new Set(was);
                        if (!next.delete(group.day)) next.add(group.day);
                        return next;
                      })
                    }
                  >
                    {group.label}
                    <span className="history-day-count">{versionsCount(group.versions.length)}</span>
                  </button>
                )}
                {open && (
                  <ul className="history-versions">
                    {group.versions.map((version) => {
                      const key = versionKey(version);
                      const { root } = here.history;
                      return (
                        <VersionRow
                          key={key}
                          version={version}
                          maker={whoIs(version.by)}
                          plain={plain}
                          selected={selected === key}
                          onSelect={() => onSelect(version.current ? null : version, root)}
                          onName={version.source === "cloud" ? undefined : (said) => void name(version, root, said)}
                        />
                      );
                    })}
                  </ul>
                )}
              </div>
            );
          })}
        {here && !here.whole && !error && <div className="history-rail-hint">Looking for versions made elsewhere…</div>}
        {here?.history.partial && (
          <div className="history-rail-hint" data-testid="history-partial">
            {HISTORY_PARTIAL}
          </div>
        )}
      </div>
      {versions.length > 0 && (
        <div className="history-rail-foot" data-testid="history-foot">
          {goesBack(versions[versions.length - 1].ts)}
        </div>
      )}
    </aside>
  );
}
