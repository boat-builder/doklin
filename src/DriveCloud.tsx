// The Cloud window's Drive storage page (docs/drive.md, *What the apps
// show*), the superadmin's: what the Drive holds against its limit, by state,
// by section and by who uploaded, the two limits, and the bucket lock's
// recommendation, whose prompt is a step of the page. The storage view is
// read when the page first opens, never by a timer. What Cloudflare counts
// for the bucket against the plan is the Cloudflare usage page's. A private library the superadmin is not in is one line with no
// name, no count of files and no people: the worker sends no more.

import { useCallback, useEffect, useState } from "react";
import { backend } from "./backend";
import type { DriveLimits, DriveState, DriveStorage } from "./drive";
import { useDriveNames } from "./drivePeople";
import * as words from "./driveWords";
import { buildBucketLockPrompt } from "./cloudPrompts";
import "./styles/driveCloud.css";

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

const GB = 1_000_000_000;
/** Bytes as the limits' boxes hold them: GB, with no more places than it has. */
const gbText = (n: number): string => String(Number((n / GB).toFixed(3)));
/** What a box holds, in whole bytes. Null: not a size. */
const gbBytes = (text: string): number | null => {
  const t = text.trim().replace(",", ".");
  if (!/^\d+(\.\d*)?$|^\.\d+$/.test(t)) return null;
  const n = Math.round(Number(t) * GB);
  return Number.isFinite(n) && n > 0 ? n : null;
};

/** A row's bar: its share of what is used. */
const share = (n: number, of: number): string => `${of > 0 ? Math.min(100, (n / of) * 100) : 0}%`;

function Storage({ root, meId, storage }: { root: string; meId: string | null; storage: DriveStorage }) {
  const names = useDriveNames(root, meId);
  const { used, capBytes, states, sections, myFiles, hidden, people } = storage;
  // `states` cover everything but the private libraries the superadmin is
  // not in: their bytes are a part of their own, so the bar is what is used.
  const parts = [
    { key: "current", label: words.STATE_CURRENT, bytes: states.current },
    { key: "older", label: words.STATE_OLDER, bytes: states.older },
    { key: "deleted", label: words.STATE_DELETED, bytes: states.deleted },
    ...(hidden.bytes > 0 ? [{ key: "hidden", label: words.OTHER_PRIVATE, bytes: hidden.bytes }] : []),
  ];
  // The whole bar is the limit, or what is used once that is past it.
  const whole = Math.max(capBytes, used, 1);
  return (
    <>
      <div className="cloud-card drive-cloud-used" data-testid="drive-cloud-used">
        <div className="drive-cloud-total">
          <span className="drive-cloud-big" data-testid="drive-cloud-total">
            {words.storedWords(used)}
          </span>
          <span className="drive-cloud-of">{words.storageOf(capBytes)}</span>
        </div>
        <div className="drive-cloud-bar" role="img" aria-label={words.storageBarLabel(parts)} data-testid="drive-cloud-bar">
          {parts
            .filter((p) => p.bytes > 0)
            .map((p) => (
              <i key={p.key} className={`is-${p.key}`} style={{ width: share(p.bytes, whole) }} />
            ))}
        </div>
        <ul className="drive-cloud-legend">
          {parts.map((p) => (
            <li key={p.key} data-testid={`drive-cloud-state-${p.key}`}>
              <span className={`drive-cloud-dot is-${p.key}`} aria-hidden />
              {p.label} <strong>{words.storedWords(p.bytes)}</strong>
            </li>
          ))}
        </ul>
        <p className="cloud-hint">{words.STORAGE_KEPT}</p>
      </div>

      <div className="drive-cloud-pair">
        <div className="cloud-card" data-testid="drive-cloud-sections">
          <div className="drive-cloud-cap">{words.BY_SECTION}</div>
          <ul className="drive-cloud-rows">
            {sections.map((s) => (
              <Row key={s.space} name={s.name} files={s.files} bytes={s.bytes} used={used} />
            ))}
            <Row name={words.EVERYONES_MY_FILES} files={myFiles.files} bytes={myFiles.bytes} used={used} />
            {hidden.bytes > 0 && <Row name={words.OTHER_PRIVATE} bytes={hidden.bytes} used={used} testid="drive-cloud-hidden" />}
          </ul>
          <p className="drive-cloud-note">{words.OTHER_PRIVATE_NOTE}</p>
        </div>
        <div className="cloud-card" data-testid="drive-cloud-people">
          <div className="drive-cloud-cap">{words.BY_PERSON}</div>
          {people.length === 0 ? (
            <p className="drive-cloud-note">{words.NOBODY_UPLOADED}</p>
          ) : (
            <ul className="drive-cloud-rows">
              {people.map((p) => {
                const name = names.plain(p.id);
                return <Row key={p.id} name={name} face={name} bytes={p.bytes} used={used} />;
              })}
            </ul>
          )}
        </div>
      </div>
    </>
  );
}

function Row({
  name,
  files,
  face,
  bytes,
  used,
  testid,
}: {
  name: string;
  /** Absent: no count is said. */
  files?: number;
  /** A person's row: whose initial its face carries. */
  face?: string;
  bytes: number;
  used: number;
  testid?: string;
}) {
  return (
    <li className="drive-cloud-row" data-testid={testid}>
      <div className="drive-cloud-row-line">
        {face !== undefined && (
          <span className="drive-cloud-face" aria-hidden>
            {face.trim().charAt(0).toUpperCase()}
          </span>
        )}
        <span className="drive-cloud-row-name" title={name}>
          {name}
        </span>
        {files !== undefined && <span className="drive-cloud-row-files">{words.filesWords(files)}</span>}
        <strong className="drive-cloud-row-size">{words.storedWords(bytes)}</strong>
      </div>
      <div className="drive-cloud-thin" aria-hidden>
        <i style={{ width: share(bytes, used) }} />
      </div>
    </li>
  );
}

function Limits({
  root,
  limits,
  onSaved,
}: {
  root: string;
  limits: DriveLimits;
  onSaved: (limits: DriveLimits) => void;
}) {
  const [cap, setCap] = useState(() => gbText(limits.capBytes));
  const [maxFile, setMaxFile] = useState(() => gbText(limits.maxFileBytes));
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const capBytes = gbBytes(cap);
  const maxFileBytes = gbBytes(maxFile);
  const changed = capBytes !== limits.capBytes || maxFileBytes !== limits.maxFileBytes;

  const save = async () => {
    setSaved(false);
    if (capBytes === null || maxFileBytes === null) {
      setError(words.LIMIT_NOT_A_NUMBER);
      return;
    }
    setError(null);
    setSaving(true);
    try {
      // Only what changed is said; the worker words a number outside its bounds.
      const next = await backend.drive!.setLimits(root, {
        ...(capBytes !== limits.capBytes ? { capBytes } : {}),
        ...(maxFileBytes !== limits.maxFileBytes ? { maxFileBytes } : {}),
      });
      setCap(gbText(next.capBytes));
      setMaxFile(gbText(next.maxFileBytes));
      onSaved(next);
      setSaved(true);
      window.setTimeout(() => setSaved(false), 2400);
    } catch (e) {
      setError(errText(e));
    } finally {
      setSaving(false);
    }
  };

  const box = (id: string, label: string, hint: string, value: string, set: (v: string) => void) => (
    <>
      <label className="drive-cloud-limit-words" htmlFor={id}>
        <span className="drive-cloud-limit-label">{label}</span>
        <span className="drive-cloud-limit-hint" id={`${id}-hint`}>
          {hint}
        </span>
      </label>
      <span className="drive-cloud-limit-box">
        <input
          id={id}
          className="modal-field-input"
          data-testid={id}
          inputMode="decimal"
          autoComplete="off"
          spellCheck={false}
          aria-describedby={`${id}-hint`}
          value={value}
          disabled={saving}
          onChange={(e) => {
            set(e.target.value);
            setError(null);
            setSaved(false);
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter" && changed && !saving) void save();
          }}
        />
        <span className="drive-cloud-limit-unit">{words.LIMIT_UNIT}</span>
      </span>
    </>
  );

  return (
    <>
      <div className="cloud-card" data-testid="drive-cloud-limits">
        <div className="drive-cloud-cap">{words.LIMITS_TITLE}</div>
        <div className="drive-cloud-limits">
          {box("drive-limit-cap", words.LIMIT_CAP, words.LIMIT_CAP_HINT, cap, setCap)}
          {box("drive-limit-max-file", words.LIMIT_MAX_FILE, words.LIMIT_MAX_FILE_HINT, maxFile, setMaxFile)}
        </div>
        <div className="modal-buttons drive-cloud-save">
          <button
            className="modal-btn is-primary"
            data-testid="drive-limits-save"
            disabled={!changed || saving}
            onClick={() => void save()}
          >
            {saving ? words.SAVING_LIMITS : words.SAVE_LIMITS}
          </button>
          <span className="cloud-hint" role="status" data-testid="drive-limits-saved">
            {saved ? words.LIMITS_SAVED : ""}
          </span>
        </div>
      </div>
      {error && (
        <div className="modal-error drive-cloud-error" role="alert" data-testid="drive-limits-error">
          {error}
        </div>
      )}
    </>
  );
}

/** The lock's step: the prompt that adds it, for the agent. */
function LockStep({ endpoint, onBack }: { endpoint: string; onBack: () => void }) {
  const prompt = buildBucketLockPrompt({ endpoint });
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(prompt);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    } catch {
      /* selectable text — copy by hand */
    }
  };
  return (
    <div className="drive-cloud" data-testid="drive-lock-step">
      <div className="cloud-step-title">{words.LOCK_TITLE}</div>
      <p className="cloud-hint">{words.LOCK_INTRO}</p>
      <pre className="cloud-prompt" data-testid="lock-prompt">
        {prompt}
      </pre>
      <div className="modal-buttons">
        <button className="modal-btn is-primary" data-testid="lock-copy" onClick={() => void copy()}>
          {copied ? words.PROMPT_COPIED : words.COPY_PROMPT}
        </button>
        <button className="modal-btn" data-testid="lock-back" onClick={onBack}>
          {words.BACK}
        </button>
      </div>
    </div>
  );
}

/** The page, for the superadmin. Its storage is read once the workspace says
 *  it has a Drive; a worker from before it says to update it. */
export default function DriveCloud({
  root,
  meId,
  heard,
  endpoint,
  onUsage,
}: {
  root: string;
  meId: string | null;
  /** Whether the domain has said its limits since this Mac started — what
   *  the engine knows of a Drive by. Asked again when it has. */
  heard: boolean;
  /** The domain's address, which the lock's prompt names. */
  endpoint: string;
  /** The Cloudflare usage page, where the window has one for this person. */
  onUsage: (() => void) | null;
}) {
  const drive = backend.drive;
  const [limits, setLimits] = useState<DriveLimits | null>(null);
  // What the workspace says of its Drive; null until it has.
  const [state, setState] = useState<DriveState["state"] | null>(null);
  const ready = state === "ready";
  const [storage, setStorage] = useState<DriveStorage | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [lock, setLock] = useState(false);
  // Counts the reads asked for: Try again is one more.
  const [asked, setAsked] = useState(0);

  useEffect(() => {
    if (!drive) return;
    let gone = false;
    drive
      .state(root)
      .then((s) => {
        if (gone) return;
        setState(s?.state ?? null);
        setLimits(s?.limits ?? null);
      })
      .catch((e: unknown) => {
        if (!gone) setError(errText(e));
      });
    return () => {
      gone = true;
    };
  }, [drive, root, asked, heard]);

  useEffect(() => {
    if (!drive || !ready) return;
    let gone = false;
    drive
      .storage(root)
      .then((s) => {
        if (!gone) setStorage(s);
      })
      .catch((e: unknown) => {
        if (!gone) setError(errText(e));
      });
    return () => {
      gone = true;
    };
  }, [drive, root, ready, asked]);

  const onSaved = useCallback((next: DriveLimits) => {
    setLimits(next);
    // The line over the bar is the same limit.
    setStorage((s) => (s ? { ...s, capBytes: next.capBytes } : s));
  }, []);

  if (!drive) return null;
  if (lock) return <LockStep endpoint={endpoint} onBack={() => setLock(false)} />;
  if (state === "needs-worker") {
    return (
      <p className="cloud-hint" data-testid="drive-cloud-none">
        {words.STORAGE_NEEDS_WORKER}
      </p>
    );
  }
  return (
    <div className="drive-cloud" data-testid="drive-cloud">
      {storage ? (
        <Storage root={root} meId={meId} storage={storage} />
      ) : error ? (
        <div className="cloud-card" data-testid="drive-cloud-failed">
          <div className="modal-error drive-cloud-error" role="alert">
            {error}
          </div>
          <div className="modal-buttons">
            <button
              className="modal-btn"
              data-testid="drive-cloud-retry"
              onClick={() => {
                setError(null);
                setAsked((n) => n + 1);
              }}
            >
              {words.TRY_AGAIN}
            </button>
          </div>
        </div>
      ) : (
        <p className="cloud-hint" data-testid="drive-cloud-reading">
          {words.STORAGE_READING}
        </p>
      )}
      {limits && <Limits root={root} limits={limits} onSaved={onSaved} />}
      <div className="cloud-card drive-cloud-lock" data-testid="drive-cloud-lock">
        <div className="drive-cloud-lock-words">
          <div className="cloud-card-title">
            {words.LOCK_TITLE} <span className="drive-cloud-pill">{words.LOCK_RECOMMENDED}</span>
          </div>
          <p className="cloud-hint">{words.LOCK_TEXT}</p>
        </div>
        <button className="modal-btn" data-testid="drive-lock-show" onClick={() => setLock(true)}>
          {words.LOCK_SHOW}
        </button>
      </div>
      {onUsage && (
        <p className="cloud-hint">
          What Cloudflare counts for this storage against the plan is under{" "}
          <button className="cloud-link" data-testid="drive-to-usage" onClick={onUsage}>
            Cloudflare usage
          </button>
          .
        </p>
      )}
    </div>
  );
}
