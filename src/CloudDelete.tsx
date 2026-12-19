// The Cloud window's last page, the superadmin's (CloudPanel.tsx): erase
// everything on the domain, which frees it — and then, once the workspace
// is gone, the teardown prompt for the agent that removes the worker, the
// bucket and the database from Cloudflare.

import { useCallback, useEffect, useState } from "react";
import type { CloudStatus } from "./cloud";
import { buildTeardownPrompt } from "./cloudPrompts";
import * as driveWords from "./driveWords";
import { backend } from "./backend";

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** What the erase left to say, captured before it: the status is gone once
 *  the domain is empty. */
export type TornDown = { domain: string; endpoint: string; purged: number; driveKept: number };

export default function CloudDelete({
  cloud,
  onHold,
  onTornDown,
}: {
  cloud: CloudStatus;
  /** While the erase runs nothing closes and no other page opens. */
  onHold: (held: boolean) => void;
  onTornDown: (done: TornDown) => void;
}) {
  const { domain, device } = backend;
  const [typed, setTyped] = useState("");
  const [wiping, setWiping] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    onHold(wiping);
  }, [wiping, onHold]);

  const wipe = useCallback(async () => {
    if (!domain) return;
    const { endpoint, root } = cloud;
    setWiping(true);
    setError(null);
    try {
      const { purged, driveKept } = await domain.wipe(root);
      onTornDown({ domain: cloud.domain, endpoint, purged, driveKept });
    } catch (e) {
      setError(errText(e));
    } finally {
      setWiping(false);
    }
  }, [cloud, domain, onTornDown]);

  return (
    <div className="cloud-card cloud-card--danger" data-testid="wipe-page">
      <p className="cloud-hint">
        This erases every file, every revision and every published page on <strong>{cloud.domain}</strong>, and this{" "}
        {device} forgets the workspace. The folder on this {device} stays exactly as it is; other devices keep their
        copies but stop syncing. The domain is free for a new workspace afterwards — and the worker, bucket and database
        can then be removed from Cloudflare with a prompt you get next.
      </p>
      <p className="cloud-hint" data-testid="wipe-lock-note">
        {driveWords.WIPE_LOCK_NOTE}
      </p>
      <div className="modal-field">
        <div className="modal-field-label">Type the domain to confirm</div>
        <input
          className="modal-field-input"
          data-testid="wipe-confirm-input"
          value={typed}
          placeholder={cloud.domain}
          spellCheck={false}
          autoCapitalize="off"
          autoCorrect="off"
          disabled={wiping}
          onChange={(e) => setTyped(e.target.value)}
        />
      </div>
      <div className="modal-buttons">
        <button
          className="modal-btn is-danger-solid"
          data-testid="wipe-button"
          disabled={typed.trim().toLowerCase() !== cloud.domain || wiping}
          onClick={() => void wipe()}
        >
          {wiping ? "Erasing…" : `Erase ${cloud.domain}`}
        </button>
      </div>
      {error && <div className="modal-error">{error}</div>}
    </div>
  );
}

/** After the erase: what went, and the prompt that takes the rest off
 *  Cloudflare. The window shows it in place of its pages. */
export function TearDown({
  done,
  copied,
  onCopy,
  onClose,
}: {
  done: TornDown;
  copied: boolean;
  onCopy: (text: string) => void;
  onClose: () => void;
}) {
  const prompt = buildTeardownPrompt({ endpoint: done.endpoint, driveKept: done.driveKept });
  // A lock held Drive files through the erase: the bucket is not empty.
  const kept = done.driveKept;
  return (
    <>
      <div className={`cloud-card ${kept > 0 ? "cloud-card--attention" : "cloud-card--ok"}`} data-testid="wipe-done">
        <div className="cloud-card-title">
          {kept > 0
            ? driveWords.wipedKeptTitle(done.purged, kept)
            : `Erased ${done.purged.toLocaleString("en-US")} object${done.purged === 1 ? "" : "s"} — ${done.domain} is empty`}
        </div>
        {kept > 0 && (
          <p className="cloud-hint" data-testid="wipe-kept">
            {driveWords.wipedKeptWhy(kept)}
          </p>
        )}
        <p className="cloud-hint">
          The domain is free for a new workspace, and this {backend.device} has forgotten it. Your folder is untouched;
          other devices keep their copies and stop syncing.
        </p>
      </div>
      <div className="cloud-step-title">Remove the worker, bucket and database from Cloudflare</div>
      <p className="cloud-hint">
        Nothing on the domain is needed any more. Hand this to your agent — no secret in it — or leave the empty worker
        in place: it serves the landing page and costs nothing.
      </p>
      <pre className="cloud-prompt" data-testid="teardown-prompt">
        {prompt}
      </pre>
      <div className="modal-buttons">
        <button className="modal-btn is-primary" onClick={() => onCopy(prompt)}>
          {copied ? "Copied ✓" : "Copy prompt"}
        </button>
        <button className="modal-btn" onClick={onClose}>
          Done
        </button>
      </div>
    </>
  );
}
