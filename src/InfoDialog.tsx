// A document's Info: when it was made and last edited, and by whom — its
// automatic tags (src/tags.ts, `DocFacts`), which no line of it holds. The
// sidebar's and a tab's *Info…*.

import { useRef } from "react";
import { agoOrDay } from "./cloud";
import { useDismiss } from "./dismiss";
import type { DocFacts } from "./tags";

function CloseIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" aria-hidden>
      <line x1="5" y1="5" x2="19" y2="19" />
      <line x1="19" y1="5" x2="5" y2="19" />
    </svg>
  );
}

/** One of the two: when, as a day and a time and as how long ago, and by
 *  whom. A document made before its workspace kept when says so. */
function Fact({ label, at, by }: { label: string; at: number | null; by: string | null }) {
  return (
    <div className="info-row">
      <div className="info-label">{label}</div>
      <div className="info-value" data-testid={`info-${label.toLowerCase()}`}>
        {at === null ? (
          <span className="info-unknown">Not recorded</span>
        ) : (
          <>
            <div>{new Date(at).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })}</div>
            <div className="info-sub">
              {agoOrDay(at)}
              {by && ` · by ${by}`}
            </div>
          </>
        )}
      </div>
    </div>
  );
}

export default function InfoDialog({
  name,
  facts,
  nameOf,
  onClose,
}: {
  name: string;
  facts: DocFacts | null;
  /** Whom an id names: a person's or an agent's name, "you", or null. */
  nameOf: (id: string | null) => string | null;
  onClose: () => void;
}) {
  const cardRef = useRef<HTMLDivElement>(null);
  useDismiss(onClose, cardRef);
  return (
    <div className="modal-overlay">
      <div ref={cardRef} className="modal info-modal" role="dialog" aria-modal="true" aria-label={`Info for ${name}`}>
        <div className="modal-header">
          <div className="modal-title">{name}</div>
          <button className="modal-close" onClick={onClose} aria-label="Close">
            <CloseIcon />
          </button>
        </div>
        <div className="info-body">
          <Fact label="Created" at={facts?.created ?? null} by={nameOf(facts?.createdBy ?? null)} />
          <Fact label="Edited" at={facts?.edited ?? null} by={nameOf(facts?.editedBy ?? null)} />
        </div>
      </div>
    </div>
  );
}
