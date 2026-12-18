// The Drive's questions and the refusals it says in its own words
// (docs/drive-plan.md, *Replacing a file*, *Moving, deleting, restoring*):
// one card over the window, a title that is the question, a line or two
// beneath, and its answers left to right with the default last.
//
// A person is asked only when their upload would bury a version they have
// not seen, when a name is taken, and before something moves to where other
// people see it. Everything else is a note (driveStore's `note`).

import { useEffect, useRef, useState, type ReactNode } from "react";
import { backend } from "./backend";
import { useDismiss } from "./dismiss";
import { DriveIcon, DriveThumb, kindIcon } from "./DriveIcons";
import type { DriveCurrent, DriveFile, DriveUploadJob } from "./drive";
import {
  CANCEL,
  DELETE,
  DELETED_BODY,
  EXISTS_BODY,
  KEEP_BOTH,
  MAKE_YOURS_NEWEST,
  NAME_LABEL,
  OPEN,
  REPLACE,
  RESTORE,
  RESTORE_WITH_YOURS,
  SHOW_DOCUMENTS,
  SKIP_THESE,
  USED_DELETE_BODY,
  USED_DELETE_SEVERAL_BODY,
  USED_REPLACE_BODY,
  YOURS,
  deletedTitle,
  doForAll,
  existsTitle,
  linkDeletedBody,
  linkDeletedTitle,
  severalBody,
  severalTitle,
  theirsLabel,
  theirsMeta,
  unseenBody,
  unseenFooter,
  unseenTitle,
  usedDeleteSeveralTitle,
  usedDeleteSeveralWarning,
  usedDeleteTitle,
  usedDeleteWarning,
  usedReplaceTitle,
  yoursMeta,
} from "./driveWords";

const errText = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/** One answer: `kind` is how it is drawn, and the `primary` one is what
 *  Enter gives. */
export type DriveAction = {
  label: string;
  kind?: "ghost" | "plain" | "primary" | "danger";
  run: () => void | Promise<void>;
  disabled?: boolean;
};

/** The card every question and the share dialog stand in. Esc and a press
 *  beside it are `onDismiss`, which is the question's Cancel; focus starts
 *  on the default answer and stays inside the card. */
export function DriveDialog({
  label,
  wide = false,
  onDismiss,
  children,
  testid,
}: {
  label: string;
  wide?: boolean;
  onDismiss: () => void;
  children: ReactNode;
  testid?: string;
}) {
  const card = useRef<HTMLDivElement>(null);
  useDismiss(onDismiss, card);
  useEffect(() => {
    const el = card.current;
    if (!el) return;
    const was = document.activeElement as HTMLElement | null;
    (el.querySelector<HTMLElement>("[data-autofocus]") ?? el).focus();
    // Back to what had the focus: the tile the question was about.
    return () => was?.focus?.();
  }, []);
  const keepInside = (e: React.KeyboardEvent) => {
    if (e.key !== "Tab" || !card.current) return;
    const stops = [...card.current.querySelectorAll<HTMLElement>("button:not(:disabled), input, [tabindex='0']")];
    if (stops.length === 0) return;
    const first = stops[0];
    const last = stops[stops.length - 1];
    if (e.shiftKey && document.activeElement === first) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault();
      first.focus();
    }
  };
  return (
    <div className="drive-scrim">
      <div
        ref={card}
        className={`drive-dlg${wide ? " is-wide" : ""}`}
        role="dialog"
        aria-modal="true"
        aria-label={label}
        tabIndex={-1}
        onKeyDown={keepInside}
        data-testid={testid ?? "drive-dialog"}
      >
        {children}
      </div>
    </div>
  );
}

/** A dialog's answers. While one is on its way the others wait. */
export function DriveActions({ actions }: { actions: DriveAction[] }) {
  const [busy, setBusy] = useState(false);
  const live = useRef(true);
  useEffect(
    () => () => {
      live.current = false;
    },
    [],
  );
  const press = (action: DriveAction) => async () => {
    setBusy(true);
    try {
      await action.run();
    } finally {
      if (live.current) setBusy(false);
    }
  };
  return (
    <div className="drive-acts">
      {actions.map((action) => (
        <button
          key={action.label}
          type="button"
          className={`drive-btn${action.kind && action.kind !== "plain" ? ` is-${action.kind}` : ""}`}
          disabled={busy || action.disabled}
          data-autofocus={action.kind === "primary" ? "" : undefined}
          onClick={() => void press(action)()}
        >
          {action.label}
        </button>
      ))}
    </div>
  );
}

/** A question that is a title, some lines and its answers. The first
 *  answer is the way out: what Esc gives. */
export function DriveQuestion({
  title,
  lines = [],
  warn,
  foot,
  wide,
  actions,
  onDismiss,
  children,
  testid,
}: {
  title: string;
  lines?: string[];
  /** What Esc gives, when it is not the first answer. */
  onDismiss?: () => void;
  /** A line in the warning colour, above the others. */
  warn?: string;
  /** A small line under the answers. */
  foot?: string;
  wide?: boolean;
  actions: DriveAction[];
  children?: ReactNode;
  testid?: string;
}) {
  return (
    <DriveDialog label={title} wide={wide} onDismiss={onDismiss ?? (() => void actions[0]?.run())} testid={testid}>
      <h2>{title}</h2>
      {warn && <p className="is-warn">{warn}</p>}
      {lines.map((line) => (
        <p key={line}>{line}</p>
      ))}
      {children}
      <DriveActions actions={actions} />
      {foot && <p className="drive-dlg-foot">{foot}</p>}
    </DriveDialog>
  );
}

/** A name is taken, one file: Cancel, Keep both, Replace. */
export function ExistsQuestion({
  name,
  onCancel,
  onKeepBoth,
  onReplace,
}: {
  name: string;
  onCancel: () => void;
  onKeepBoth: () => void;
  onReplace: () => void;
}) {
  return (
    <DriveQuestion
      title={existsTitle(name)}
      lines={[EXISTS_BODY]}
      testid="drive-q-exists"
      actions={[
        { label: CANCEL, kind: "ghost", run: onCancel },
        { label: KEEP_BOTH, run: onKeepBoth },
        { label: REPLACE, kind: "primary", run: onReplace },
      ]}
    />
  );
}

/** Several names are taken. Ticked, the answer is for all of them;
 *  unticked, each is then asked as one file is. */
export function SeveralQuestion({
  names,
  all,
  onSkip,
  onKeepBoth,
  onReplace,
}: {
  names: string[];
  /** How many files were chosen, the taken ones among them. */
  all: number;
  onSkip: (forAll: boolean) => void;
  onKeepBoth: (forAll: boolean) => void;
  onReplace: (forAll: boolean) => void;
}) {
  const [forAll, setForAll] = useState(true);
  return (
    <DriveQuestion
      title={severalTitle(names.length, all)}
      lines={[severalBody(names, all - names.length)]}
      testid="drive-q-several"
      actions={[
        { label: SKIP_THESE, kind: "ghost", run: () => onSkip(forAll) },
        { label: KEEP_BOTH, run: () => onKeepBoth(forAll) },
        { label: REPLACE, kind: "primary", run: () => onReplace(forAll) },
      ]}
    >
      <label className="drive-check">
        <input type="checkbox" checked={forAll} onChange={(e) => setForAll(e.target.checked)} />
        {doForAll(names.length)}
      </label>
    </DriveQuestion>
  );
}

/** Somebody deleted the file the upload is for. */
export function DeletedQuestion({
  who,
  name,
  at,
  onCancel,
  onRestore,
}: {
  who: string;
  name: string;
  at: number;
  onCancel: () => void;
  onRestore: () => void;
}) {
  return (
    <DriveQuestion
      title={deletedTitle(who, name, at)}
      lines={[DELETED_BODY]}
      testid="drive-q-deleted"
      actions={[
        { label: CANCEL, kind: "ghost", run: onCancel },
        { label: RESTORE_WITH_YOURS, kind: "primary", run: onRestore },
      ]}
    />
  );
}

/** Before a replace of a file documents use: Cancel, Show the documents,
 *  Replace (*Replacing a file*). */
export function UsedReplaceQuestion({
  name,
  uses,
  more,
  onCancel,
  onShow,
  onReplace,
}: {
  name: string;
  /** How many documents link to it; `more`: at least that many. */
  uses: number;
  more: boolean;
  onCancel: () => void;
  onShow: () => void;
  onReplace: () => void | Promise<void>;
}) {
  return (
    <DriveQuestion
      title={usedReplaceTitle(name, uses, more)}
      lines={[USED_REPLACE_BODY]}
      testid="drive-q-used-replace"
      actions={[
        { label: CANCEL, kind: "ghost", run: onCancel },
        { label: SHOW_DOCUMENTS, run: onShow },
        { label: REPLACE, kind: "primary", run: onReplace },
      ]}
    />
  );
}

/** Before a delete of a file documents use: Cancel, Delete. */
export function UsedDeleteQuestion({
  name,
  uses,
  more,
  several,
  onCancel,
  onDelete,
}: {
  name: string;
  uses: number;
  more: boolean;
  /** Several things deleted at once: how many, and the files among them
   *  that documents use. */
  several?: { items: number; names: string[] };
  onCancel: () => void;
  onDelete: () => void | Promise<void>;
}) {
  return (
    <DriveQuestion
      title={several ? usedDeleteSeveralTitle(several.items) : usedDeleteTitle(name)}
      warn={several ? usedDeleteSeveralWarning(several.names) : usedDeleteWarning(name, uses, more)}
      lines={[several ? USED_DELETE_SEVERAL_BODY : USED_DELETE_BODY]}
      testid="drive-q-used-delete"
      actions={[
        { label: CANCEL, kind: "ghost", run: onCancel },
        { label: DELETE, kind: "danger", run: onDelete },
      ]}
    />
  );
}

/** A link's file is in Recently deleted: who deleted it and when, with
 *  Restore for whoever can open its section (*Links*). */
export function LinkDeletedQuestion({
  name,
  who,
  at,
  onCancel,
  onRestore,
}: {
  name: string;
  who: string;
  at: number;
  onCancel: () => void;
  onRestore: () => void | Promise<void>;
}) {
  return (
    <DriveQuestion
      title={linkDeletedTitle(name)}
      lines={[linkDeletedBody(who, at)]}
      testid="drive-q-link-deleted"
      actions={[
        { label: CANCEL, kind: "ghost", run: onCancel },
        { label: RESTORE, kind: "primary", run: onRestore },
      ]}
    />
  );
}

/** The picture of the file an upload is sending, when this device shows it. */
function YoursPicture({ root, job, like }: { root: string; job: DriveUploadJob; like: DriveFile }) {
  const [src, setSrc] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    void backend.drive
      ?.uploadPicture(root, job.id)
      .then((url) => live && setSrc(url))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [root, job.id]);
  const ext = job.name.includes(".") ? job.name.slice(job.name.lastIndexOf(".") + 1).toUpperCase() : "";
  return (
    <div className={`drive-thumb is-yours${src ? " has-picture" : ""}`}>
      {src ? (
        <img src={src} alt="" draggable={false} />
      ) : (
        <span className="drive-thumb-icon">
          <DriveIcon name={kindIcon(like.kind)} size={28} />
          {ext && <span className="drive-ext">{ext}</span>}
        </span>
      )}
    </div>
  );
}

/** The one real question: the upload would bury a version this person has
 *  not opened. Theirs and yours side by side; yours is the one outlined. */
export function UnseenQuestion({
  root,
  file,
  current,
  who,
  job,
  onOpen,
  onCancel,
  onKeepBoth,
  onNewest,
}: {
  root: string;
  /** The file as it is now: its current version is theirs. */
  file: DriveFile;
  current: DriveCurrent;
  /** Who uploaded theirs, by name. */
  who: string;
  job: DriveUploadJob;
  /** Open theirs in the viewer. */
  onOpen: () => void;
  onCancel: () => void;
  onKeepBoth: () => void;
  onNewest: () => void;
}) {
  return (
    <DriveQuestion
      title={unseenTitle(who, file.name)}
      lines={[unseenBody(current.version, current.at)]}
      foot={unseenFooter(who)}
      wide
      testid="drive-q-unseen"
      actions={[
        { label: CANCEL, kind: "ghost", run: onCancel },
        { label: KEEP_BOTH, run: onKeepBoth },
        { label: MAKE_YOURS_NEWEST, kind: "primary", run: onNewest },
      ]}
    >
      <div className="drive-versus">
        <div className="drive-versus-side">
          <DriveThumb root={root} file={file} version={current.version} />
          <div className="drive-versus-line">
            <div className="drive-versus-words">
              <strong>{theirsLabel(who, current.version)}</strong>
              <div className="drive-muted drive-sm">{theirsMeta(current.size, current.at)}</div>
            </div>
            <button type="button" className="drive-btn is-compact" onClick={onOpen}>
              {OPEN}
            </button>
          </div>
        </div>
        <div className="drive-versus-side">
          <YoursPicture root={root} job={job} like={file} />
          <div className="drive-versus-words">
            <strong>{YOURS}</strong>
            <div className="drive-muted drive-sm">{yoursMeta(job.size, backend.device)}</div>
          </div>
        </div>
      </div>
    </DriveQuestion>
  );
}

/** A name to give: a new folder's, or a rename. A file's extension is left
 *  out of what is selected, as Finder leaves it. What the domain refuses
 *  (a name that is taken) is said under the field, and the dialog stays. */
export function NameDialog({
  title,
  initial,
  button,
  isFile = false,
  onCancel,
  onCommit,
}: {
  title: string;
  initial: string;
  button: string;
  isFile?: boolean;
  onCancel: () => void;
  onCommit: (name: string) => Promise<void>;
}) {
  const [name, setName] = useState(initial);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const field = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const el = field.current;
    if (!el) return;
    el.focus();
    const dot = isFile ? initial.lastIndexOf(".") : -1;
    el.setSelectionRange(0, dot > 0 ? dot : initial.length);
  }, [initial, isFile]);
  const trimmed = name.trim();
  const commit = async () => {
    if (!trimmed || busy) return;
    if (trimmed === initial && isFile) return onCancel();
    setBusy(true);
    setError(null);
    try {
      await onCommit(trimmed);
    } catch (e) {
      setError(errText(e));
      setBusy(false);
    }
  };
  return (
    <DriveDialog label={title} onDismiss={() => !busy && onCancel()} testid="drive-name-dialog">
      <h2>{title}</h2>
      <input
        ref={field}
        className="drive-field"
        aria-label={NAME_LABEL}
        value={name}
        spellCheck={false}
        autoComplete="off"
        onChange={(e) => setName(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !e.nativeEvent.isComposing) {
            e.preventDefault();
            void commit();
          }
        }}
      />
      {error && (
        <p className="is-error" role="alert">
          {error}
        </p>
      )}
      <div className="drive-acts">
        <button type="button" className="drive-btn is-ghost" disabled={busy} onClick={onCancel}>
          {CANCEL}
        </button>
        <button type="button" className="drive-btn is-primary" disabled={busy || !trimmed} onClick={() => void commit()}>
          {button}
        </button>
      </div>
    </DriveDialog>
  );
}
