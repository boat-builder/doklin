// The Cloud window's Sync page (CloudPanel.tsx), the one it opens on: how
// this device keeps in step with the domain, whatever waits for a word —
// the held mass-deletion and the held new documents, the day's Cloudflare
// limits holding big changes back (and lifting this device's own wait), the
// worker behind or ahead of this app — who else is here now, and taking
// this device out: disconnect on a Mac, sign out in a browser.
//
// What another page settles is a button that goes to that page: the
// worker's update is the Worker page's, the Cloudflare plan the Cloudflare
// usage page's.
//
// What a backend has no group for is not drawn: with no copy of the
// workspace on the device there is no sync to press or pause and nothing to
// disconnect, and the way out is the sign-out (`backend.session`).

import { useCallback, useEffect, useState } from "react";
import type { WorkerAnswer } from "../cloud-worker/src/wire";
import {
  BUNDLED_WORKER_VERSION,
  addsQuestion,
  mayOn,
  phaseLine,
  sendingWords,
  timeAgo,
  usageState,
  waitWords,
  workerAhead,
  workerBehind,
  type CloudPage,
  type CloudPendingAddsEvent,
  type CloudStatus,
} from "./cloud";
import { RELEASES_PAGE } from "./updater";
import { backend } from "./backend";

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const MAX_LISTED_PATHS = 8;

export default function CloudSync({
  cloud,
  pendingDeletePaths,
  pendingAdds,
  workerAnswer,
  offers,
  onPage,
  onOpenExternal,
}: {
  cloud: CloudStatus;
  /** The paths of the held deletions, from the last event (may be empty after a relaunch). */
  pendingDeletePaths: string[];
  /** The held new documents' folders, from the last event for this workspace
   *  (null after a relaunch: the status still has the count). */
  pendingAdds: CloudPendingAddsEvent | null;
  /** What the worker runs and the latest release's, for whoever may update it. */
  workerAnswer: WorkerAnswer | null;
  /** Whether the window lists a page: a button to one it doesn't is not drawn. */
  offers: (page: CloudPage) => boolean;
  onPage: (page: CloudPage) => void;
  onOpenExternal: (url: string) => void;
}) {
  const { sync, session, device } = backend;
  const [error, setError] = useState<string | null>(null);
  const [confirmDisconnect, setConfirmDisconnect] = useState(false);
  const [confirmSignOut, setConfirmSignOut] = useState(false);
  // A command in flight whose button should not be pressed twice.
  const [busy, setBusy] = useState<"lift" | "adds" | "leave" | null>(null);
  const [now, setNow] = useState(() => Date.now());

  // "Synced 2 min ago" keeps counting while the page is open.
  useEffect(() => {
    const h = window.setInterval(() => setNow(Date.now()), 15000);
    return () => window.clearInterval(h);
  }, []);

  const act = useCallback(async (f: () => Promise<unknown>, what: typeof busy = null) => {
    setError(null);
    if (what) setBusy(what);
    try {
      await f();
    } catch (e) {
      setError(errText(e));
    } finally {
      if (what) setBusy(null);
    }
  }, []);

  const behind = workerBehind(cloud);
  const ahead = workerAhead(cloud);
  const newer = workerAnswer?.latest && workerAnswer.latest.worker > workerAnswer.version ? workerAnswer.latest : null;
  const paused = cloud.phase === "paused";
  const others = cloud.presence;
  const manages = mayOn(cloud, "workspace.manage");
  const plan = cloud.usage.plan;
  const usage = usageState(cloud.usage);
  // Nothing held on this device's own allowance is nothing to say; everyone's
  // being near the limit is worth saying either way.
  const waits = usage.kind === "waits" && (usage.waiting > 0 || usage.cause === "fleet") ? usage : null;
  const after = (until: string | null) => (until ? `after ${until}` : "once Cloudflare’s day starts again");
  // Only the superadmin can say the account moved to Workers Paid, on the
  // Cloudflare usage page.
  const plansHere = manages && plan !== "paid" && offers("usage");
  const planHint = plansHere ? (
    <p className="cloud-hint">
      If the Cloudflare account moves to Workers Paid, say so under{" "}
      <button className="cloud-link" data-testid="sync-to-plan" onClick={() => onPage("usage")}>
        Cloudflare usage
      </button>{" "}
      and these limits lift.
    </p>
  ) : null;
  // The folders come from the event that asked; an event for another count
  // is an older question, so only the count is said.
  const adds = cloud.pendingAdds;
  const addsFolders = pendingAdds && pendingAdds.count === adds ? pendingAdds.folders : null;

  return (
    <>
      <div className="cloud-card cloud-status" data-testid="phase-row">
        <span className={`cloud-dot phase-${cloud.phase}`} aria-hidden />
        <span className="cloud-status-text" data-testid="phase-text">
          {cap(phaseLine(cloud, now))}
        </span>
        {sync && (
          <div className="cloud-phase-actions">
            <button
              className="modal-btn"
              data-testid="sync-now"
              disabled={paused || cloud.phase === "syncing" || cloud.phase === "revoked"}
              onClick={() => void act(() => sync.syncNow(cloud.root))}
            >
              Sync now
            </button>
            <button className="modal-btn" data-testid="pause-toggle" onClick={() => void act(() => sync.pause(cloud.root, !paused))}>
              {paused ? "Resume" : "Pause"}
            </button>
          </div>
        )}
      </div>
      {cloud.phase === "error" && cloud.error && <div className="modal-error">{cloud.error}</div>}
      {cloud.phase === "revoked" && (
        <p className="cloud-hint cloud-warn">
          {cloud.domain} doesn’t accept this {device}’s sign-in, so nothing syncs. Your files here are untouched.
          Disconnect this {device}, then join again with this folder open: with a line from another device of yours
          (Devices → Add a device), or an invite from an owner. Without either, whoever controls the workspace’s
          Cloudflare account can recover it with that.
        </p>
      )}
      {cloud.phase === "offline" && <p className="cloud-hint">Couldn’t reach {cloud.domain} — sync retries on its own.</p>}
      {cloud.phase === "limited" && (
        <div className="cloud-card cloud-card--attention" data-testid="limited">
          <p className="cloud-hint">{cloud.error ?? "Today’s Cloudflare requests are used up."}</p>
          {plansHere && (
            <p className="cloud-hint">
              Moving the Cloudflare account to Workers Paid lifts it within half an hour — then set the plan under{" "}
              <button className="cloud-link" onClick={() => onPage("usage")}>
                Cloudflare usage
              </button>{" "}
              to match.
            </p>
          )}
        </div>
      )}

      {waits && (
        <div className="cloud-card cloud-card--attention" data-testid="usage-waits" data-cause={waits.cause}>
          <div className="cloud-card-title">
            {waits.waiting > 0 ? waitWords(waits.waiting, waits.until) : `Big changes wait${waits.until ? ` until ${waits.until}` : ""}`}
          </div>
          <p className="cloud-hint">
            {waits.cause === "device"
              ? `This ${device} has sent its share of big changes for today.`
              : "Everyone on this workspace together is near today’s Cloudflare limit."}{" "}
            The rest go out {after(waits.until)}, so nothing else on this workspace slows down.
          </p>
          {waits.cause === "fleet" && planHint}
          {sync && waits.cause === "device" && cloud.usage.liftable && (
            <div className="modal-buttons">
              <button
                className="modal-btn is-primary"
                data-testid="lift-wait"
                disabled={busy === "lift"}
                onClick={() => void act(() => sync.liftWait(cloud.root), "lift")}
              >
                {waits.waiting === 1 ? "Send it now" : "Send them now"}
              </button>
            </div>
          )}
        </div>
      )}
      {usage.kind === "sending" && (
        <div className="cloud-card" data-testid="usage-sending">
          <div className="cloud-card-title">{sendingWords(usage.waiting)}</div>
        </div>
      )}
      {usage.kind === "slow" && (
        <div className="cloud-card cloud-card--attention" data-testid="usage-slow">
          <p className="cloud-hint">
            {plan === "paid"
              ? `Sync is slower for the rest of today because this ${device} has sent an unusual number of requests — edits still go out, about once a minute.`
              : "Sync is slower for the rest of today to stay inside Cloudflare’s free requests — edits still go out, about once a minute."}
          </p>
          {cloud.usage.cause === "fleet" && planHint}
        </div>
      )}

      {sync && cloud.phase === "pending-deletes" && (
        <div className="cloud-card cloud-card--attention" data-testid="pending-deletes">
          <div className="cloud-card-title">
            {cloud.pendingDeletes} file{cloud.pendingDeletes === 1 ? "" : "s"} disappeared from this folder
          </div>
          <p className="cloud-hint">
            Sync holds a deletion this large until you say so. Delete them on {cloud.domain} too, or put the files
            back and they sync again on their own.
          </p>
          {pendingDeletePaths.length > 0 && (
            <ul className="cloud-paths">
              {pendingDeletePaths.slice(0, MAX_LISTED_PATHS).map((p) => (
                <li key={p}>{p}</li>
              ))}
              {pendingDeletePaths.length > MAX_LISTED_PATHS && (
                <li className="cloud-paths-more">…and {pendingDeletePaths.length - MAX_LISTED_PATHS} more</li>
              )}
            </ul>
          )}
          <div className="modal-buttons">
            <button className="modal-btn is-primary" data-testid="confirm-deletes" onClick={() => void act(() => sync.confirmDeletes(cloud.root))}>
              Delete them on {cloud.domain}
            </button>
          </div>
        </div>
      )}

      {sync && cloud.phase === "pending-adds" && (
        <div className="cloud-card cloud-card--attention" data-testid="pending-adds">
          <div className="cloud-card-title">{addsQuestion(adds, addsFolders)}</div>
          <p className="cloud-hint">
            Sync asks before sending this many new documents at once. Not now keeps them on this {device}, and Doklin
            asks again when another new document lands there or you press Sync now.
          </p>
          {addsFolders && addsFolders.length > 1 && (
            <ul className="cloud-paths">
              {addsFolders.map((f) => (
                <li key={f.path}>
                  {f.path} — {f.count.toLocaleString()}
                </li>
              ))}
            </ul>
          )}
          <div className="modal-buttons">
            <button
              className="modal-btn is-primary"
              data-testid="confirm-adds"
              disabled={busy === "adds"}
              onClick={() => void act(() => sync.confirmAdds(cloud.root, true), "adds")}
            >
              {adds === 1 ? "Sync it" : "Sync them"}
            </button>
            <button
              className="modal-btn"
              data-testid="decline-adds"
              disabled={busy === "adds"}
              onClick={() => void act(() => sync.confirmAdds(cloud.root, false), "adds")}
            >
              Not now
            </button>
          </div>
        </div>
      )}

      {behind && (
        <div className="cloud-card cloud-card--attention" data-testid="worker-behind">
          <div className="cloud-card-title">
            The worker is behind this app
            {cloud.workerVersion != null ? ` — v${cloud.workerVersion}, the app expects v${BUNDLED_WORKER_VERSION}` : ""}
          </div>
          <p className="cloud-hint">
            {cloud.phase === "worker-outdated"
              ? `This ${device}’s changes are waiting on the update.`
              : "Sync still works; the update brings the worker up to what this app expects."}
            {!offers("worker") &&
              (cloud.superadmin
                ? ` Updating it is the superadmin’s — ask ${cloud.superadmin}.`
                : " Updating it is the superadmin’s — whoever set the domain up.")}
          </p>
          {offers("worker") && (
            <div className="modal-buttons">
              <button className="modal-btn is-primary" data-testid="update-worker" onClick={() => onPage("worker")}>
                Update the worker
              </button>
            </div>
          )}
        </div>
      )}
      {!behind && !ahead && newer && offers("worker") && (
        <div className="cloud-card cloud-card--attention" data-testid="worker-newer">
          <div className="cloud-card-title">
            A newer worker is out — v{newer.worker}, with Doklin {newer.tag}
          </div>
          <p className="cloud-hint">
            This domain runs v{workerAnswer?.version}. Updating takes a minute or two, and sync keeps working meanwhile.
          </p>
          <div className="modal-buttons">
            <button className="modal-btn is-primary" data-testid="update-worker-newer" onClick={() => onPage("worker")}>
              Update the worker
            </button>
          </div>
        </div>
      )}
      {ahead && (
        <div className="cloud-card" data-testid="worker-ahead">
          <div className="cloud-card-title">The worker is newer than this app (v{cloud.workerVersion})</div>
          <div className="modal-buttons">
            <button className="modal-btn" onClick={() => onOpenExternal(RELEASES_PAGE)}>
              Get the latest Doklin
            </button>
          </div>
        </div>
      )}

      <div className="cloud-section-label">Here now</div>
      {others.length === 0 ? (
        <p className="cloud-hint" data-testid="presence-empty">
          Only this {device}.
        </p>
      ) : (
        <ul className="cloud-presence" data-testid="presence-list">
          {others.map((p) => (
            <li key={p.deviceId} className="cloud-presence-row">
              <span className="cloud-presence-name">{p.name}</span>
              <span className="cloud-presence-what">
                {/* A person with two Macs open is two rows; the Mac tells them apart. */}
                {p.device && p.device !== p.name && `on ${p.device} · `}
                {p.path ? `editing ${p.path}` : "here, idle"} · {timeAgo(p.ts, now)}
              </span>
            </li>
          ))}
        </ul>
      )}

      {(sync || session) && (
        <>
          <div className="cloud-section-label">This {device}</div>
          <div className="cloud-actions">
            {sync &&
              (confirmDisconnect ? (
                <span className="cloud-inline-confirm" data-testid="disconnect-confirm">
                  <span className="cloud-hint">
                    Stop syncing on this {device}? The folder and the cloud stay, and this {device}’s sign-in ends: to
                    sync here again it joins with a new line.
                  </span>
                  <button className="modal-btn is-primary" data-testid="disconnect-yes" onClick={() => void act(() => sync.disconnect(cloud.root))}>
                    Disconnect
                  </button>
                  <button className="modal-btn" onClick={() => setConfirmDisconnect(false)}>
                    Cancel
                  </button>
                </span>
              ) : (
                <>
                  <button className="modal-btn" data-testid="disconnect" onClick={() => setConfirmDisconnect(true)}>
                    Disconnect this {device}
                  </button>
                  <span className="cloud-hint">Stops syncing here. The folder and the cloud stay.</span>
                </>
              ))}
            {session &&
              (confirmSignOut ? (
                <span className="cloud-inline-confirm" data-testid="sign-out-confirm">
                  <span className="cloud-hint">
                    Sign out of {cloud.name} in this {device}? What you wrote is sent first, and what can’t be sent is
                    lost. To sign in here again you need a new line: from another device of yours, or from whoever runs
                    the workspace.
                  </span>
                  <button
                    className="modal-btn is-primary"
                    data-testid="sign-out-yes"
                    disabled={busy === "leave"}
                    onClick={() => void act(() => session.signOut(), "leave")}
                  >
                    Sign out
                  </button>
                  <button className="modal-btn" disabled={busy === "leave"} onClick={() => setConfirmSignOut(false)}>
                    Cancel
                  </button>
                </span>
              ) : (
                <button className="modal-btn" data-testid="sign-out" onClick={() => setConfirmSignOut(true)}>
                  Sign out
                </button>
              ))}
          </div>
        </>
      )}
      {error && <div className="modal-error">{error}</div>}
    </>
  );
}
