// The Cloud window's Notifications page (CloudPanel.tsx): this device's
// *Show banners* — the gear has the same switch — and whether the workspace
// tells iPhones whose app is closed, the superadmin's switch that everybody
// else reads here.

import { useState } from "react";
import { PUSH_LABEL, mayOn, pushHint, type CloudStatus } from "./cloud";
import { backend } from "./backend";

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

function Switch({ on, label, testid, disabled, onFlip }: { on: boolean; label: string; testid: string; disabled?: boolean; onFlip: () => void }) {
  return (
    <button type="button" role="switch" className="switch" aria-checked={on} aria-label={label} data-testid={testid} disabled={disabled} onClick={onFlip}>
      <span />
    </button>
  );
}

export default function CloudNotify({
  cloud,
  banners,
  onToggleBanners,
}: {
  cloud: CloudStatus;
  /** Null where this device shows no banners of its own. */
  banners: boolean | null;
  onToggleBanners: () => void;
}) {
  const { domain, device } = backend;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Only a backend that keeps the domain up flips it.
  const manages = domain != null && mayOn(cloud, "workspace.manage");
  const push = cloud.push.on;

  const flipPush = async () => {
    if (!domain || push === null) return;
    setBusy(true);
    setError(null);
    try {
      await domain.setWorkspacePush(cloud.root, !push);
    } catch (e) {
      setError(errText(e));
    } finally {
      setBusy(false);
    }
  };

  const bannersLabel = `Show banners on this ${device}`;
  return (
    <>
      {banners !== null && (
        <div className="cloud-card" data-testid="notify-banners">
          <div className="cloud-switch-row">
            <span className="cloud-card-title">{bannersLabel}</span>
            <Switch on={banners} label={bannersLabel} testid="notify-banners-switch" onFlip={onToggleBanners} />
          </div>
          <p className="cloud-hint">
            Say so on this {device} when something is shared with you or you are mentioned. The bell counts either way.
          </p>
        </div>
      )}
      {push !== null && (
        <div className="cloud-card" data-testid="push-row">
          <div className="cloud-switch-row">
            <span className="cloud-card-title">{PUSH_LABEL}</span>
            {manages ? (
              <Switch on={push} label={PUSH_LABEL} testid="push-switch" disabled={busy} onFlip={() => void flipPush()} />
            ) : (
              <span className="cloud-plan-value" data-testid="push-value">
                {push ? "On" : "Off"}
              </span>
            )}
          </div>
          <p className="cloud-hint" data-testid="push-hint">
            {(push || manages) && `For everyone in ${cloud.name}. `}
            {pushHint(push, manages, cloud.superadmin)}
          </p>
          {error && <div className="modal-error">{error}</div>}
        </div>
      )}
    </>
  );
}
