// Who edited the document last, and when, above it: what a reader glances at
// to know whether something changed under them, and the way into its version
// history when something did. On a narrow window only its clock is left
// (App.css), which opens the same.

import { useEffect, useState } from "react";
import { agoOrDay } from "./cloud";
import type { Maker } from "./historyWords";
import { keys } from "./keys";

/** How often the line is read again: what it says is at most so stale. */
const TICK_MS = 20_000;

/** What the line says, as far as the document's facts go. */
export function lastEdit(at: number | null, by: Maker | null, now = Date.now()): string {
  if (at === null) return "Version history";
  const when = agoOrDay(at, now);
  return by === null ? `Edited ${when}` : `${by.me ? "You" : by.name} edited ${when}`;
}

export function ClockIcon({ size = 14 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="M3.5 12a8.5 8.5 0 1 0 2.6-6.1L3.5 8.3" />
      <path d="M3.5 3.8v4.5H8" />
      <path d="M12 7.5V12l3 2" />
    </svg>
  );
}

export default function EditedChip({
  at,
  by,
  open,
  onToggle,
}: {
  /** When it was last edited; null where nobody knows yet. */
  at: number | null;
  by: Maker | null;
  /** Its history is showing. */
  open: boolean;
  onToggle: () => void;
}) {
  const [, tick] = useState(0);
  useEffect(() => {
    const timer = window.setInterval(() => tick((n) => n + 1), TICK_MS);
    return () => window.clearInterval(timer);
  }, []);
  const words = lastEdit(at, by);
  return (
    <button
      className="live-chip is-publish edited-chip"
      data-testid="edited-chip"
      aria-expanded={open}
      aria-label={at === null ? words : `${words}. Version history`}
      title={`${words}${at === null ? "" : ". See every version"} (${keys("⌥⇧⌘H")})`}
      onClick={onToggle}
    >
      <ClockIcon />
      <span className="edited-chip-words">{words}</span>
    </button>
  );
}
