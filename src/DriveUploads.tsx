// The uploads of this device, at the foot of the Drive (docs/drive-plan.md,
// *What the apps show*): "Uploading 1 of 3", each file with how far it is
// and how long is left, Pause and cancel. A Mac's uploads are the engine's
// and carry on with the window closed; a browser's are the tab's.
//
// The list is the backend's (`onUploads`), told as bytes go. How fast they
// go is worked out here, from what was sent over the last few seconds.

import { useEffect, useRef, useState } from "react";
import { backend } from "./backend";
import type { DriveUploadJob } from "./drive";
import { DriveIcon } from "./DriveIcons";
import {
  ANSWER,
  CANCEL_UPLOAD,
  HIDE_UPLOADS,
  NEEDS_ANSWER,
  PAUSE,
  PAUSED,
  RESUME,
  SHOW_UPLOADS,
  STALLED_BULK,
  STALLED_OFFLINE,
  TRY_AGAIN,
  UPLOADS_PAUSED,
  UPLOADS_STOPPED,
  WAITING,
  progressLine,
  uploadingCount,
  uploadsFooter,
} from "./driveWords";

/** Over how long a rate is measured. */
const RATE_WINDOW_MS = 8000;

type Sample = { at: number; sent: number };

export type DriveUploadsHeld = {
  jobs: DriveUploadJob[];
  /** Seconds left of a job that is moving, by its id. */
  left: Record<string, number>;
  /** How many landed since the list was last empty: the "1" of "1 of 3". */
  landed: number;
};

/** This workspace's uploads, as they change. */
export function useDriveUploads(root: string): DriveUploadsHeld {
  const [jobs, setJobs] = useState<DriveUploadJob[]>([]);
  const [left, setLeft] = useState<Record<string, number>>({});
  const [landed, setLanded] = useState(0);
  const samples = useRef(new Map<string, Sample[]>());

  useEffect(() => {
    const drive = backend.drive;
    if (!drive) return;
    let live = true;
    const take = (list: DriveUploadJob[]) => {
      if (!live) return;
      const now = Date.now();
      const nextLeft: Record<string, number> = {};
      for (const job of list) {
        if (job.state !== "uploading" || job.stalled) {
          samples.current.delete(job.id);
          continue;
        }
        const kept = (samples.current.get(job.id) ?? []).filter((s) => now - s.at <= RATE_WINDOW_MS);
        kept.push({ at: now, sent: job.sent });
        samples.current.set(job.id, kept);
        const first = kept[0];
        const span = now - first.at;
        const gone = job.sent - first.sent;
        if (span >= 1500 && gone > 0) nextLeft[job.id] = (job.size - job.sent) / (gone / (span / 1000));
      }
      for (const id of [...samples.current.keys()]) if (!list.some((j) => j.id === id)) samples.current.delete(id);
      setJobs(list);
      setLeft(nextLeft);
      if (list.length === 0) setLanded(0);
    };
    samples.current.clear();
    setJobs([]);
    setLanded(0);
    void drive.uploads(root).then(take, () => {});
    const offList = drive.onUploads((r, list) => {
      if (r === root) take(list);
    });
    const offLanded = drive.onUploaded((e) => {
      if (e.root === root) setLanded((n) => n + 1);
    });
    return () => {
      live = false;
      offList();
      offLanded();
    };
  }, [root]);

  return { jobs, left, landed };
}

/** How far a job is, as a share of its size. */
export const fractionOf = (job: DriveUploadJob): number => (job.size > 0 ? Math.min(1, job.sent / job.size) : 0);

/** The refusals a person answers in a dialog; any other is said in the
 *  tray, with Try again. */
export const ASKED_CODES = ["exists", "deleted", "unseen", "too_large", "full"];

export default function DriveUploads({
  root,
  held,
  snoozed,
  onAnswer,
}: {
  root: string;
  held: DriveUploadsHeld;
  /** The questions put aside for now (Show Recently deleted), by job id. */
  snoozed: Set<string>;
  /** Ask a job's question again. */
  onAnswer: (job: DriveUploadJob) => void;
}) {
  const drive = backend.drive;
  const { jobs, left, landed } = held;
  const [hidden, setHidden] = useState(false);
  // A new upload shows the tray again.
  const count = useRef(0);
  useEffect(() => {
    if (jobs.length > count.current) setHidden(false);
    count.current = jobs.length;
  }, [jobs.length]);

  if (!drive || jobs.length === 0) return null;

  const moving = jobs.filter((j) => j.state === "uploading" || j.state === "waiting");
  const waiting = jobs.filter((j) => j.state === "waiting").length;
  const title =
    moving.length > 0
      ? uploadingCount(landed + 1, landed + jobs.length)
      : jobs.every((j) => j.state === "paused")
        ? UPLOADS_PAUSED
        : UPLOADS_STOPPED;

  if (hidden) {
    return (
      <button type="button" className="drive-tray-chip" aria-label={SHOW_UPLOADS} data-testid="drive-tray-chip" onClick={() => setHidden(false)}>
        <DriveIcon name="up" />
        {title}
      </button>
    );
  }

  const line = (job: DriveUploadJob): string => {
    if (job.state === "failed") return job.error ?? "";
    if (job.state === "asking") return ASKED_CODES.includes(job.question?.code ?? "") && !snoozed.has(job.id) ? NEEDS_ANSWER : (job.question?.error ?? NEEDS_ANSWER);
    if (job.state === "waiting") return WAITING;
    if (job.stalled === "offline") return STALLED_OFFLINE;
    if (job.stalled === "bulk-waits") return STALLED_BULK;
    const progress = progressLine(job.sent, job.size, left[job.id] ?? null);
    return job.state === "paused" ? `${PAUSED} · ${progress}` : progress;
  };

  return (
    <section className="drive-tray" aria-label={title} data-testid="drive-tray">
      <div className="drive-tray-head">
        <strong>{title}</strong>
        <button type="button" className="drive-btn is-ghost is-icon" aria-label={HIDE_UPLOADS} onClick={() => setHidden(true)}>
          <DriveIcon name="x" />
        </button>
      </div>
      <ul className="drive-tray-jobs">
        {jobs.map((job) => {
          const stopped = job.state === "failed" || job.state === "asking";
          const asked = job.state === "asking" && ASKED_CODES.includes(job.question?.code ?? "");
          return (
            <li key={job.id} className={`drive-tray-job${stopped ? " is-stopped" : ""}`} data-testid={`drive-job-${job.id}`}>
              <div className="drive-tray-row">
                <div className="drive-tray-words">
                  <div className="drive-nm">{job.name}</div>
                  <div className={`drive-sm ${job.state === "failed" ? "drive-error-ink" : "drive-muted"}`}>{line(job)}</div>
                </div>
                {(job.state === "uploading" || job.state === "paused") && (
                  <button type="button" className="drive-btn is-ghost is-compact" onClick={() => void drive.pause(root, job.id, job.state === "uploading").catch(() => {})}>
                    {job.state === "paused" ? RESUME : PAUSE}
                  </button>
                )}
                {asked && (
                  <button type="button" className="drive-btn is-ghost is-compact" onClick={() => onAnswer(job)}>
                    {ANSWER}
                  </button>
                )}
                {stopped && !asked && (
                  <button type="button" className="drive-btn is-ghost is-compact" onClick={() => void drive.answer(root, job.id, {}).catch(() => {})}>
                    {TRY_AGAIN}
                  </button>
                )}
                <button
                  type="button"
                  className="drive-btn is-ghost is-icon is-compact"
                  aria-label={`${CANCEL_UPLOAD}: ${job.name}`}
                  title={CANCEL_UPLOAD}
                  onClick={() => void drive.cancel(root, job.id).catch(() => {})}
                >
                  <DriveIcon name="x" />
                </button>
              </div>
              {!stopped && (
                <div className="drive-bar" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(fractionOf(job) * 100)} aria-label={job.name}>
                  <i style={{ width: `${fractionOf(job) * 100}%` }} />
                </div>
              )}
            </li>
          );
        })}
      </ul>
      <div className="drive-muted drive-sm">{uploadsFooter(waiting, backend.device)}</div>
    </section>
  );
}
