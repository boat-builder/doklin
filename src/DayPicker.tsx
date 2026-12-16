// A date tag's picker: a field that takes the words a filter takes
// ("today", "friday", "dec 20", "2026-12-20": `dayNamed`, src/docDates.ts),
// and a month's calendar. Enter in the field, or a day pressed, picks it;
// the day is given as a date tag's line holds it, "2026-12-20".
//
// In the calendar ← → ↑ ↓ move a day or a week, Page Up and Page Down a
// month, and Enter or Space picks. A past day looks like any other: a date
// may be for something other than a deadline.

import { useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { MONTHS, WEEKDAYS, dateWords, dayNamed, dayOfIso, isoDay, plus, weekdayOf, type Day } from "./docDates";

const same = (a: Day, b: Day | null) => b !== null && a.year === b.year && a.month === b.month && a.day === b.day;

/** The first day of a week where this Mac or browser is: Sunday 0. */
function weekStart(): number {
  try {
    const locale = new Intl.Locale(navigator.language) as Intl.Locale & {
      getWeekInfo?: () => { firstDay: number };
      weekInfo?: { firstDay: number };
    };
    const first = (locale.getWeekInfo?.() ?? locale.weekInfo)?.firstDay;
    return first === undefined ? 0 : first % 7;
  } catch {
    return 0;
  }
}

/** The weeks of a month, each seven days or blanks, starting on `start`. */
function weeksOf(year: number, month: number, start: number): (Day | null)[][] {
  const first = { year, month, day: 1 };
  const length = new Date(year, month, 0).getDate();
  const lead = (weekdayOf(first) - start + 7) % 7;
  const cells: (Day | null)[] = [...Array<null>(lead).fill(null)];
  for (let d = 1; d <= length; d += 1) cells.push({ year, month, day: d });
  while (cells.length % 7 !== 0) cells.push(null);
  const weeks: (Day | null)[][] = [];
  for (let i = 0; i < cells.length; i += 7) weeks.push(cells.slice(i, i + 7));
  return weeks;
}

/** The same day of the month `by` months on, or that month's last. */
function monthOn(d: Day, by: number): Day {
  const at = new Date(d.year, d.month - 1 + by, 1);
  const year = at.getFullYear();
  const month = at.getMonth() + 1;
  return { year, month, day: Math.min(d.day, new Date(year, month, 0).getDate()) };
}

export function DayPicker({
  value,
  today,
  onPick,
}: {
  /** The note's day, as its line holds it, or null. */
  value: string | null;
  today: Day;
  onPick: (day: string) => void;
}) {
  const held = value === null ? null : dayOfIso(value);
  const [words, setWords] = useState("");
  const named = words.trim() === "" ? null : dayNamed(words, today);
  // The day the calendar's keys are on, and so the month it shows.
  const [at, setAt] = useState<Day>(held ?? today);
  const [keyed, setKeyed] = useState(false);
  const gridRef = useRef<HTMLDivElement>(null);
  const start = useMemo(weekStart, []);
  const shown = named ?? at;
  const weeks = weeksOf(shown.year, shown.month, start);

  // A day reached by a key takes the focus.
  useLayoutEffect(() => {
    if (!keyed) return;
    gridRef.current?.querySelector<HTMLButtonElement>("button[tabindex='0']")?.focus();
  }, [at, keyed]);

  const type = (text: string) => {
    setWords(text);
    const day = text.trim() === "" ? null : dayNamed(text, today);
    if (day) setAt(day);
  };

  const gridKeys = (e: KeyboardEvent<HTMLDivElement>) => {
    const by: Record<string, () => Day> = {
      ArrowLeft: () => plus(at, -1),
      ArrowRight: () => plus(at, 1),
      ArrowUp: () => plus(at, -7),
      ArrowDown: () => plus(at, 7),
      PageUp: () => monthOn(at, -1),
      PageDown: () => monthOn(at, 1),
    };
    const next = by[e.key];
    if (!next) return;
    e.preventDefault();
    e.stopPropagation();
    setWords("");
    setKeyed(true);
    setAt(next());
  };

  const turn = (by: number) => {
    setWords("");
    setKeyed(false);
    setAt(monthOn(shown, by));
  };

  const heads = Array.from({ length: 7 }, (_, i) => WEEKDAYS[(start + i) % 7]);
  return (
    <div className="day-picker" data-own-keys data-testid="day-picker">
      <input
        className="modal-field-input day-picker-words"
        data-testid="day-picker-words"
        aria-label="A day, in words"
        placeholder="Today, friday, dec 20…"
        value={words}
        spellCheck={false}
        onChange={(e) => type(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && named) {
            e.preventDefault();
            onPick(isoDay(named));
          }
          if (e.key === "ArrowDown") {
            e.preventDefault();
            setKeyed(true);
            gridRef.current?.querySelector<HTMLButtonElement>("button[tabindex='0']")?.focus();
          }
        }}
      />
      <div className="day-picker-said" aria-live="polite">
        {words.trim() === "" ? " " : named ? `${WEEKDAYS[weekdayOf(named)]}, ${dateWords(named)}` : "No day in that: try “dec 20” or 2026-12-20."}
      </div>
      <div className="day-picker-head">
        <button className="day-picker-turn" aria-label="The month before" onClick={() => turn(-1)}>
          ‹
        </button>
        <span className="day-picker-month">
          {MONTHS[shown.month - 1]} {shown.year}
        </span>
        <button className="day-picker-turn" aria-label="The month after" onClick={() => turn(1)}>
          ›
        </button>
      </div>
      <div className="day-picker-grid" role="grid" aria-label={`${MONTHS[shown.month - 1]} ${shown.year}`} ref={gridRef} onKeyDown={gridKeys}>
        <div className="day-picker-week" role="row">
          {heads.map((w) => (
            <span key={w} className="day-picker-weekday" role="columnheader" aria-label={w}>
              {w.slice(0, 2)}
            </span>
          ))}
        </div>
        {weeks.map((week, i) => (
          <div className="day-picker-week" role="row" key={i}>
            {week.map((d, j) =>
              d === null ? (
                <span key={j} role="gridcell" className="day-picker-blank" />
              ) : (
                <span key={j} role="gridcell" aria-selected={same(d, held)}>
                  <button
                    className={`day-picker-day ${same(d, held) ? "is-held" : ""} ${same(d, named) ? "is-named" : ""} ${same(d, today) ? "is-today" : ""}`}
                    data-testid={`day-${isoDay(d)}`}
                    tabIndex={same(d, at) ? 0 : -1}
                    aria-label={`${WEEKDAYS[weekdayOf(d)]}, ${dateWords(d)}`}
                    aria-current={same(d, today) ? "date" : undefined}
                    onClick={() => onPick(isoDay(d))}
                  >
                    {d.day}
                  </button>
                </span>
              ),
            )}
          </div>
        ))}
      </div>
    </div>
  );
}
