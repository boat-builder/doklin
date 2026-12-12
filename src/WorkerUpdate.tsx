// "Update the worker": the domain's worker updating itself to the latest
// Doklin release (cloud-worker/src/update.ts), the superadmin's to start.
//
// Once, the superadmin makes a Cloudflare API token that may edit the worker
// and pastes it here; the worker keeps it as its own secret, and no device
// holds it. After that an update is the one button: the worker is walked
// through its steps from this device (`CloudWorker.update`), and nothing
// changes for anybody until the last one switches everyone to the new
// worker. A new worker that doesn't answer as it should is switched to by
// nobody.
//
// A worker that is NEWER than this app is the other way round — the card
// says so and points at the Doklin release instead.
//
// The iPhone says the same (`WorkerWords`, ios/DoklinKit/…/WorkerUpdate.swift):
// change both.

import { useCallback, useEffect, useRef, useState } from "react";
import type { WorkerAnswer } from "../cloud-worker/src/wire";
import type { CloudWorker } from "./backend";
import { BUNDLED_WORKER_VERSION, WORKER_FINISHING, workerAhead, workerBehind, workerStepLine, type CloudStatus, type WorkerProgress } from "./cloud";
import { useDismiss } from "./dismiss";
import { RELEASES_PAGE } from "./updater";

function CloseIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" aria-hidden>
      <line x1="5" y1="5" x2="19" y2="19" />
      <line x1="19" y1="5" x2="5" y2="19" />
    </svg>
  );
}

/** Where the superadmin makes the token: Cloudflare's dashboard. */
const CLOUDFLARE_DASHBOARD = "https://dash.cloudflare.com/";

const errText = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/** Cloudflare's token form, for the worker the answer names (null: a worker
 *  before v62, which doesn't say). The iPhone's `WorkerWords.scopeNote`:
 *  change both. */
const scopeNote = (script: string | null): string =>
  `Under Permission policies, change the scope from Entire Account to ${script ? `the one worker ${script}` : "this domain’s worker alone"}, and tick Editor on the Workers row — not Workers Scripts (Legacy). Then add a policy for the Entire Account with Read on Account Analytics, which Cloudflare usage reads its counts with. Leave everything else as it is, then create it.`;

const PASTE_NOTE =
  "The test command Cloudflare shows beneath the token — it names the account the token is for — or the token alone.";

export default function WorkerUpdate({
  worker,
  cloud,
  onClose,
  onOpenExternal,
}: {
  worker: CloudWorker;
  cloud: CloudStatus;
  onClose: () => void;
  onOpenExternal: (url: string) => void;
}) {
  const behind = workerBehind(cloud);
  const ahead = workerAhead(cloud);
  const [answer, setAnswer] = useState<WorkerAnswer | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [connecting, setConnecting] = useState(false);
  const [paste, setPaste] = useState("");
  // The token form, when the worker holds one already: another token.
  const [anotherToken, setAnotherToken] = useState(false);
  const [progress, setProgress] = useState<WorkerProgress | null>(null);
  const [updated, setUpdated] = useState<WorkerAnswer | null>(null);
  const running = progress !== null && updated === null;

  const cardRef = useRef<HTMLDivElement>(null);
  // Nothing closes while the worker is being switched under this card.
  useDismiss(() => {
    if (!running) onClose();
  }, cardRef);

  useEffect(() => {
    let gone = false;
    worker
      .status(cloud.root)
      .then((a) => !gone && setAnswer(a))
      .catch((e) => !gone && setError(errText(e)));
    return () => {
      gone = true;
    };
  }, [cloud.root, worker]);

  const connect = useCallback(async () => {
    setConnecting(true);
    setError(null);
    try {
      setAnswer(await worker.connect(cloud.root, paste));
      setPaste("");
      setAnotherToken(false);
    } catch (e) {
      setError(errText(e));
    } finally {
      setConnecting(false);
    }
  }, [cloud.root, paste, worker]);

  const update = useCallback(async () => {
    setError(null);
    setUpdated(null);
    setProgress({ step: "files", done: 0, total: 3 });
    try {
      const after = await worker.update(cloud.root, setProgress);
      setAnswer(after);
      setUpdated(after);
    } catch (e) {
      setError(errText(e));
      setProgress(null);
      worker
        .status(cloud.root)
        .then(setAnswer)
        .catch(() => {});
    }
  }, [cloud.root, worker]);

  const latest = answer?.latest ?? null;
  // An update switched but not finished is finished before anything newer.
  const finishing = (answer?.moving ?? 0) > 0;
  const target = !finishing && latest && latest.worker > (answer?.version ?? 0) ? latest : null;
  const version = answer?.version ?? cloud.workerVersion;
  const lastFailed = answer?.update?.phase === "failed" ? answer.update.error : null;
  const askToken = answer !== null && (!answer.connected || anotherToken) && !running && !updated;

  let explain: string;
  if (ahead) {
    explain = "The worker is newer than this app — update Doklin instead.";
  } else if (behind && cloud.phase === "worker-outdated") {
    explain =
      "This device’s changes are waiting on the update: the worker doesn’t understand what the app is trying to sync yet. Everything else keeps working.";
  } else if (behind) {
    explain = "Doklin was built for a newer worker. Sync still works; the update brings the worker up to what this app expects.";
  } else if (finishing) {
    explain = `The update to v${version} isn’t finished yet.`;
  } else if (target) {
    explain = `Doklin ${target.tag} brings a newer worker.`;
  } else if (answer && !answer.latest) {
    explain = "Doklin’s latest release couldn’t be read from GitHub just now — try again in a while.";
  } else if (answer) {
    explain = "Up to date: this is the latest release’s worker.";
  } else {
    explain = "Asking the worker…";
  }

  return (
    <div className="modal-overlay">
      <div ref={cardRef} className="modal cloud-modal cloud-modal--wide" role="dialog" aria-modal="true" aria-label="Update the worker">
        <div className="modal-header">
          <div className="modal-title">Update the worker</div>
          <button className="modal-close" onClick={onClose} aria-label="Close" disabled={running}>
            <CloseIcon />
          </button>
        </div>
        <div className="cloud-body">
          <div className={`cloud-card ${behind || target ? "cloud-card--attention" : ""}`} data-testid="worker-card">
            <div className="cloud-card-title">{cloud.domain}</div>
            <div className="cloud-version-line" aria-label="Worker version">
              <span className="cloud-version-from">{version != null ? `v${version}` : "v?"}</span>
              {(target || behind) && (
                <>
                  <span className="cloud-version-arrow" aria-hidden>
                    →
                  </span>
                  <span className="cloud-version-to">v{target?.worker ?? BUNDLED_WORKER_VERSION}</span>
                </>
              )}
            </div>
            <p className="cloud-hint">{explain}</p>
          </div>

          {ahead ? (
            <div className="modal-buttons">
              <button className="modal-btn is-primary" onClick={() => onOpenExternal(RELEASES_PAGE)}>
                Get the latest Doklin
              </button>
            </div>
          ) : askToken ? (
            <>
              <div className="cloud-step-title">{answer?.connected ? "Use another Cloudflare token" : "Connect Cloudflare — once"}</div>
              <p className="cloud-hint">
                The worker updates itself with a Cloudflare API token that may edit it. You make the token once; the
                worker keeps it as its own secret, and no device holds it. After that, every update is this one button.
              </p>
              <ol className="cloud-steps" data-testid="worker-token-steps">
                <li className="cloud-step">
                  <div className="cloud-step-title">Make the token on Cloudflare</div>
                  <div className="cloud-step-note">
                    On the account this domain’s worker is on: Manage Account → Account API Tokens → Create Token → Start
                    from scratch.
                  </div>
                  <div className="modal-buttons">
                    <button className="modal-btn" onClick={() => onOpenExternal(CLOUDFLARE_DASHBOARD)}>
                      Open Cloudflare
                    </button>
                  </div>
                </li>
                <li className="cloud-step">
                  <div className="cloud-step-title">Let it edit this worker and read the usage</div>
                  <div className="cloud-step-note" data-testid="worker-token-scope">{scopeNote(answer?.script ?? null)}</div>
                </li>
                <li className="cloud-step">
                  <div className="cloud-step-title">Paste it here</div>
                  <div className="cloud-step-note">{PASTE_NOTE}</div>
                  <div className="modal-field">
                    <input
                      className="modal-field-input"
                      type="password"
                      autoComplete="off"
                      spellCheck={false}
                      aria-label="Cloudflare API token"
                      data-testid="worker-token"
                      value={paste}
                      onChange={(e) => setPaste(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" && paste.trim() && !connecting) void connect();
                      }}
                    />
                  </div>
                </li>
              </ol>
              {error && <p className="cloud-hint cloud-warn">{error}</p>}
              <div className="modal-buttons">
                <button
                  className="modal-btn is-primary"
                  data-testid="worker-connect"
                  disabled={!paste.trim() || connecting}
                  onClick={() => void connect()}
                >
                  {connecting ? "Connecting…" : "Connect"}
                </button>
                {answer?.connected && (
                  <button className="modal-btn" disabled={connecting} onClick={() => setAnotherToken(false)}>
                    Cancel
                  </button>
                )}
              </div>
            </>
          ) : updated ? (
            <>
              <p className="cloud-hint" data-testid="worker-updated">
                {cloud.domain} runs v{updated.update?.worker ?? updated.version} now.
              </p>
              <div className="modal-buttons">
                <button className="modal-btn is-primary" onClick={onClose}>
                  Done
                </button>
              </div>
            </>
          ) : progress ? (
            <div className="cloud-progress" role="progressbar" aria-label={workerStepLine(progress)} data-testid="worker-progress">
              <div className="cloud-progress-text">{workerStepLine(progress)}</div>
              <div className="cloud-progress-bar">
                <span style={{ width: `${Math.round((100 * progress.done) / Math.max(1, progress.total))}%` }} />
              </div>
            </div>
          ) : answer ? (
            <>
              {error && <p className="cloud-hint cloud-warn">{error}</p>}
              {!error && lastFailed && <p className="cloud-hint cloud-warn">The last update didn’t go through: {lastFailed}</p>}
              {finishing ? (
                <>
                  <p className="cloud-hint">{WORKER_FINISHING}</p>
                  <div className="modal-buttons">
                    <button className="modal-btn is-primary" data-testid="worker-finish" onClick={() => void update()}>
                      Finish the update
                    </button>
                  </div>
                </>
              ) : target ? (
                <>
                  <p className="cloud-hint">
                    It takes a minute or two, and sync keeps working meanwhile. Everyone moves to the new worker in one
                    step at the end — and if it doesn’t answer as it should, the domain keeps the one it has.
                  </p>
                  <div className="modal-buttons">
                    <button className="modal-btn is-primary" data-testid="worker-update" onClick={() => void update()}>
                      Update to v{target.worker}
                    </button>
                    <button className="modal-btn" onClick={() => setAnotherToken(true)}>
                      Use another token
                    </button>
                  </div>
                </>
              ) : (
                <>
                  {behind && (
                    <p className="cloud-hint">
                      The latest release’s worker is the one this domain runs, so this app is newer than any release:
                      the update comes with the next one.
                    </p>
                  )}
                  <div className="modal-buttons">
                    <button className="modal-btn is-primary" onClick={onClose}>
                      Done
                    </button>
                    <button className="modal-btn" onClick={() => setAnotherToken(true)}>
                      Use another token
                    </button>
                  </div>
                </>
              )}
            </>
          ) : (
            error && <p className="cloud-hint cloud-warn">{error}</p>
          )}
        </div>
      </div>
    </div>
  );
}
