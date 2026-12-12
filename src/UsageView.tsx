// Cloudflare usage: what the domain's Cloudflare account used, as
// Cloudflare's analytics count it, against what its plan allows
// (cloud-worker/src/usage.ts). The superadmin's and the owners' (`usage.see`),
// opened from the Cloud panel on a Mac and in a browser. Asked when it opens
// and when Refresh is pressed, never on a timer: each look is one request.
//
// The database leads: D1's rows written are the allowance a workspace comes
// nearest. The allowances are the account's — every worker, database and
// bucket on it shares them — so each chart is the account's, with this
// domain's part in the accent and the rest in grey.
//
// The words are usageWords.ts's; the iPhone draws the same (UsageView.swift).

import { useCallback, useEffect, useRef, useState } from "react";
import type { UsageAnswer } from "../cloud-worker/src/wire";
import type { CloudUsage } from "./backend";
import type { CloudStatus } from "./cloud";
import { useDismiss } from "./dismiss";
import {
  DAILY,
  RANGES,
  allowanceOf,
  allowanceWords,
  bucketMeters,
  count,
  cpuNote,
  cpuSummary,
  cutOffWords,
  dailySummary,
  databaseWords,
  level,
  ms,
  othersCount,
  percent,
  scale,
  slots,
  type DailyKey,
  type HourName,
  type Range,
  type Slot,
} from "./usageWords";

function CloseIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" aria-hidden>
      <line x1="5" y1="5" x2="19" y2="19" />
      <line x1="19" y1="5" x2="5" y2="19" />
    </svg>
  );
}

const errText = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/* ---------- The charts' geometry (an SVG drawn at this size, scaled to fit) ---------- */

const W = 680;
const H = 150;
const LEFT = 44;
const TOP = 16;
const BOTTOM = 20;
const PLOT_H = H - TOP - BOTTOM;
/** A column's most: thin marks, the rest of the slot is air. */
const BAR = 14;
/** The surface between a column's two parts. */
const GAP = 2;

/** A column whose top corners are rounded and whose foot sits square on the baseline. */
function topRounded(x: number, y: number, w: number, h: number, r = 4): string {
  const k = Math.max(0, Math.min(r, h, w / 2));
  return `M${x},${y + h}V${y + k}Q${x},${y} ${x + k},${y}H${x + w - k}Q${x + w},${y} ${x + w},${y + k}V${y + h}Z`;
}

const full = (n: number): string => Math.round(n).toLocaleString("en-US");

/** An hour's start, in this computer's time: "5:30 AM". */
const hourName: HourName = (at) => new Date(at).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });

/** Where the pointer is over a chart: the day's index, and where across. */
type Hover = { i: number; left: number } | null;

function useHover(days: number, plotLeft: number, plotW: number) {
  const [hover, setHover] = useState<Hover>(null);
  const onMove = useCallback(
    (e: React.MouseEvent<SVGSVGElement>) => {
      const box = e.currentTarget.getBoundingClientRect();
      const x = ((e.clientX - box.left) / box.width) * W;
      const i = Math.floor(((x - plotLeft) / plotW) * days);
      if (i < 0 || i >= days) return setHover(null);
      setHover({ i, left: ((plotLeft + (i + 0.5) * (plotW / days)) / W) * 100 });
    },
    [days, plotLeft, plotW],
  );
  return { hover, onMove, onLeave: () => setHover(null) };
}

/** Where a tooltip stands over the day it is about: centred, or kept inside
 *  the chart near either end. */
const tipStyle = (left: number): React.CSSProperties => ({
  left: `${left}%`,
  transform: `translate(${left > 75 ? "-100%" : left < 25 ? "0" : "-50%"}, -100%)`,
});

function XLabels({ columns, plotLeft, plotW }: { columns: Slot[]; plotLeft: number; plotW: number }) {
  const slot = plotW / columns.length;
  const at = [0, Math.floor(columns.length / 2), columns.length - 1];
  return (
    <>
      {at.map((i) => (
        <text
          key={i}
          className="usage-axis"
          x={plotLeft + (i + 0.5) * slot}
          y={H - 5}
          textAnchor={i === 0 ? "start" : i === columns.length - 1 ? "end" : "middle"}
        >
          {columns[i].label}
        </text>
      ))}
    </>
  );
}

function Grid({ ticks, y, plotLeft, plotRight, say }: { ticks: number[]; y: (v: number) => number; plotLeft: number; plotRight: number; say: (v: number) => string }) {
  return (
    <>
      {ticks.map((t) => (
        <g key={t}>
          <line className="usage-grid" x1={plotLeft} x2={plotRight} y1={y(t)} y2={y(t)} />
          <text className="usage-axis" x={plotLeft - 6} y={y(t) + 3.5} textAnchor="end">
            {say(t)}
          </text>
        </g>
      ))}
    </>
  );
}

/** A limit across the plot, under nothing: its name and number at its end. */
function Limit({ y, label, plotLeft, plotRight }: { y: number; label: string; plotLeft: number; plotRight: number }) {
  return (
    <>
      <line className="usage-limit" x1={plotLeft} x2={plotRight} y1={y} y2={y} />
      <text className="usage-limit-label" x={plotRight} y={y - 4} textAnchor="end">
        {label}
      </text>
    </>
  );
}

/** A measure counted a day or an hour: a column each, this domain's part at
 *  its foot and the rest of the account's above it, against the day's
 *  allowance when the columns are days. */
function DayColumns({ answer, which, domain, range }: { answer: UsageAnswer; which: DailyKey; domain: string; range: Range }) {
  const days = slots(answer, range, hourName);
  const allowance = allowanceOf(answer, which);
  const daily = allowance.per === "day" && range !== "day" ? allowance.amount : null;
  const others = othersCount(days, which);
  const right = W - 8;
  const plotW = right - LEFT;
  const slot = plotW / days.length;
  const bar = Math.min(BAR, slot - 4);
  const top = Math.max(daily ?? 0, ...days.map((d) => d[which].account));
  const { max, ticks } = scale(top);
  const y = (v: number) => TOP + PLOT_H - (v / max) * PLOT_H;
  const { hover, onMove, onLeave } = useHover(days.length, LEFT, plotW);
  const shown = hover ? days[hover.i] : null;
  const summary = dailySummary(answer, which, range, hourName);
  const label = `${DAILY[which].title} ${range === "day" ? "an hour, the last 24 hours" : `a day, the last ${days.length} days`}. ${summary}.`;

  return (
    <div className="usage-chart">
      <div className="usage-chart-head">
        <span className="usage-chart-title">{DAILY[which].title}</span>
        <span className="usage-chart-sum">{summary}</span>
      </div>
      {others && (
        <div className="usage-legend" aria-hidden>
          <span className="usage-key usage-key--domain" /> {domain}
          <span className="usage-key usage-key--rest" /> the rest of the account
        </div>
      )}
      <div className="usage-plot">
        <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={label} onMouseMove={onMove} onMouseLeave={onLeave}>
          <Grid ticks={ticks} y={y} plotLeft={LEFT} plotRight={right} say={count} />
          {days.map((d, i) => {
            const x = LEFT + i * slot + (slot - bar) / 2;
            const own = d[which].domain;
            const rest = Math.max(0, d[which].account - own);
            const ownH = (own / max) * PLOT_H;
            const restH = Math.max(0, (rest / max) * PLOT_H - (own > 0 ? GAP : 0));
            const base = TOP + PLOT_H;
            const dim = hover && hover.i !== i ? " is-dim" : "";
            return (
              <g key={d.key} className={`usage-col${dim}`}>
                {own > 0 && <path className="usage-domain" d={topRounded(x, base - ownH, bar, ownH, rest > 0 ? 0 : 4)} />}
                {rest > 0 && restH > 0 && <path className="usage-rest" d={topRounded(x, base - ownH - (own > 0 ? GAP : 0) - restH, bar, restH)} />}
              </g>
            );
          })}
          {daily !== null && <Limit y={y(daily)} label={allowanceWords(allowance)} plotLeft={LEFT} plotRight={right} />}
          <XLabels columns={days} plotLeft={LEFT} plotW={plotW} />
        </svg>
        {shown && hover && (
          <div className="usage-tip" style={tipStyle(hover.left)} role="status">
            <div className="usage-tip-day">
              {shown.label}
              {shown.now ? ", so far" : ""}
            </div>
            <div>
              {full(shown[which].account)} {DAILY[which].unit}
            </div>
            {daily !== null && (
              <div className="usage-tip-part">
                {percent(shown[which].account, daily)} of {allowanceWords(allowance)}
              </div>
            )}
            {others && (
              <div className="usage-tip-part">
                {domain}: {full(shown[which].domain)}
              </div>
            )}
            {which === "requests" && shown.cutOff > 0 && <div className="usage-tip-warn">{full(shown.cutOff)} cut off by Cloudflare</div>}
          </div>
        )}
      </div>
    </div>
  );
}

/** CPU a request took, a day: the median and the slowest 1%, against the
 *  most one may take. */
function CpuLines({ answer, range }: { answer: UsageAnswer; range: Range }) {
  const days = slots(answer, range, hourName);
  const summary = cpuSummary(answer, range, hourName);
  const limit = answer.allowances.cpuMs;
  const right = W - 92;
  const plotW = right - LEFT;
  const slot = plotW / days.length;
  const top = Math.max(limit ?? 0, ...days.map((d) => d.cpuSlowest ?? 0));
  const { max, ticks } = scale(top);
  const y = (v: number) => TOP + PLOT_H - (v / max) * PLOT_H;
  const xOf = (i: number) => LEFT + (i + 0.5) * slot;
  const { hover, onMove, onLeave } = useHover(days.length, LEFT, plotW);
  const shown = hover ? days[hover.i] : null;

  const path = (pick: (d: Slot) => number | null): string => {
    let d = "";
    let pen = false;
    days.forEach((day, i) => {
      const v = pick(day);
      if (v === null) {
        pen = false;
        return;
      }
      d += `${pen ? "L" : "M"}${xOf(i).toFixed(1)},${y(v).toFixed(1)}`;
      pen = true;
    });
    return d;
  };
  const lastOf = (pick: (d: Slot) => number | null) => {
    for (let i = days.length - 1; i >= 0; i--) {
      const v = pick(days[i]);
      if (v !== null) return { i, v };
    }
    return null;
  };
  const series = [
    { name: "slowest 1%", cls: "usage-line-slow", pick: (d: Slot) => d.cpuSlowest },
    { name: "median", cls: "usage-line-median", pick: (d: Slot) => d.cpuMedian },
  ];
  const ends = series.map((s) => ({ ...s, end: lastOf(s.pick) }));
  // End labels kept apart: the slowest above, the median below.
  const [slowEnd, medianEnd] = ends;
  const slowY = slowEnd.end ? y(slowEnd.end.v) : 0;
  const medianY = medianEnd.end ? Math.max(y(medianEnd.end.v), slowY + 14) : 0;

  return (
    <div className="usage-chart">
      <div className="usage-chart-head">
        <span className="usage-chart-title">CPU per request</span>
        <span className="usage-chart-sum">{summary}</span>
      </div>
      <div className="usage-plot">
        <svg
          viewBox={`0 0 ${W} ${H}`}
          role="img"
          aria-label={`CPU per request of the worker, ${range === "day" ? "an hour" : "a day"}: the median and the slowest 1%. ${summary}.`}
          onMouseMove={onMove}
          onMouseLeave={onLeave}
        >
          <Grid ticks={ticks} y={y} plotLeft={LEFT} plotRight={right} say={(v) => `${v} ms`} />
          {limit !== null && <Limit y={y(limit)} label={`${limit} ms`} plotLeft={LEFT} plotRight={right} />}
          {hover && <line className="usage-cross" x1={xOf(hover.i)} x2={xOf(hover.i)} y1={TOP} y2={TOP + PLOT_H} />}
          {ends.map((s) => (
            <g key={s.name}>
              <path className={`usage-line ${s.cls}`} d={path(s.pick)} />
              {s.end && <circle className={`usage-dot ${s.cls}`} cx={xOf(s.end.i)} cy={y(s.end.v)} r={4} />}
            </g>
          ))}
          {slowEnd.end && (
            <text className="usage-end-label" x={xOf(slowEnd.end.i) + 10} y={slowY + 3.5}>
              slowest 1%
            </text>
          )}
          {medianEnd.end && (
            <text className="usage-end-label" x={xOf(medianEnd.end.i) + 10} y={medianY + 3.5}>
              median
            </text>
          )}
          <XLabels columns={days} plotLeft={LEFT} plotW={plotW} />
        </svg>
        {shown && hover && (
          <div className="usage-tip" style={tipStyle(hover.left)} role="status">
            <div className="usage-tip-day">{shown.label}</div>
            {shown.cpuMedian === null || shown.cpuSlowest === null ? (
              <div>No requests</div>
            ) : (
              <>
                <div>Median {ms(shown.cpuMedian)}</div>
                <div>Slowest 1% {ms(shown.cpuSlowest)}</div>
              </>
            )}
            {shown.cutOff > 0 && <div className="usage-tip-warn">{full(shown.cutOff)} cut off by Cloudflare</div>}
          </div>
        )}
      </div>
      {cpuNote(answer) && <p className="cloud-hint">{cpuNote(answer)}</p>}
    </div>
  );
}

/** A ratio against its allowance: a bar on a track, filled by how near. */
function MeterRow({ title, value, of, line, note }: { title: string; value: number; of: number; line: string; note: string | null }) {
  const width = of > 0 ? Math.min(100, (value / of) * 100) : 0;
  return (
    <div className="usage-meter" role="meter" aria-label={title} aria-valuemin={0} aria-valuemax={of} aria-valuenow={value} aria-valuetext={line}>
      <div className="usage-meter-head">
        <span className="usage-meter-title">{title}</span>
        <span className="usage-meter-line">{line}</span>
      </div>
      <div className={`usage-meter-track is-${level(value, of)}`}>
        <span style={{ width: `${Math.max(width, value > 0 ? 0.6 : 0)}%` }} />
      </div>
      {note && <div className="usage-meter-note">{note}</div>}
    </div>
  );
}

/** Every number by day or hour, newest first: what the charts draw, to read off. */
function Numbers({ answer, range }: { answer: UsageAnswer; range: Range }) {
  const both = (s: { domain: number; account: number }) => (s.account > s.domain ? `${full(s.domain)} · ${full(s.account)}` : full(s.account));
  return (
    <div className="usage-table-wrap">
      <table className="usage-table">
        <thead>
          <tr>
            <th scope="col">{range === "day" ? "Hour" : "Day (UTC)"}</th>
            <th scope="col">Rows written</th>
            <th scope="col">Rows read</th>
            <th scope="col">Requests</th>
            <th scope="col">Cut off</th>
            <th scope="col">CPU median</th>
            <th scope="col">CPU slowest 1%</th>
          </tr>
        </thead>
        <tbody>
          {slots(answer, range, hourName)
            .reverse()
            .map((d) => (
            <tr key={d.key}>
              <th scope="row">{d.label}</th>
              <td>{both(d.rowsWritten)}</td>
              <td>{both(d.rowsRead)}</td>
              <td>{both(d.requests)}</td>
              <td>{d.cutOff > 0 ? full(d.cutOff) : "—"}</td>
              <td>{d.cpuMedian === null ? "—" : ms(d.cpuMedian)}</td>
              <td>{d.cpuSlowest === null ? "—" : ms(d.cpuSlowest)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="cloud-hint">Where two numbers stand, the first is this domain’s and the second the whole account’s.</p>
    </div>
  );
}

export default function UsageView({ usage, cloud, onClose }: { usage: CloudUsage; cloud: CloudStatus; onClose: () => void }) {
  const [answer, setAnswer] = useState<UsageAnswer | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [asking, setAsking] = useState(false);
  const [view, setView] = useState<"charts" | "numbers">("charts");
  const [range, setRange] = useState<Range>("month");
  const cardRef = useRef<HTMLDivElement>(null);
  useDismiss(onClose, cardRef);

  const ask = useCallback(async () => {
    setAsking(true);
    setError(null);
    try {
      setAnswer(await usage.read(cloud.root));
    } catch (e) {
      setError(errText(e));
    } finally {
      setAsking(false);
    }
  }, [cloud.root, usage]);

  useEffect(() => {
    void ask();
  }, [ask]);

  const free = answer?.plan === "free";
  const db = answer ? databaseWords(answer) : null;
  const cutOffs = answer ? slots(answer, range, hourName).reduce((n, d) => n + d.cutOff, 0) : 0;

  return (
    <div className="modal-overlay">
      <div ref={cardRef} className="modal cloud-modal cloud-modal--wide usage-modal" role="dialog" aria-modal="true" aria-label="Cloudflare usage">
        <div className="modal-header">
          <div className="modal-title">Cloudflare usage</div>
          <button className="modal-close" onClick={onClose} aria-label="Close">
            <CloseIcon />
          </button>
        </div>
        <div className="cloud-body" data-testid="usage-view">
          <div className="usage-top">
            <p className="cloud-hint">
              Cloudflare’s own counts for the whole account {cloud.domain} is on, since the plan’s allowances are the account’s.
              Days are UTC: {free ? "the daily allowances start again at midnight UTC" : "the month’s allowances start again on the 1st"}.
              {answer &&
                ` As of ${new Date(answer.at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}; Cloudflare’s counts run a few minutes behind.`}
            </p>
            <div className="usage-actions">
              <div className="view-toggle" role="radiogroup" aria-label="How far back" data-testid="usage-range">
                {RANGES.map((r) => (
                  <button
                    key={r.key}
                    role="radio"
                    aria-checked={range === r.key}
                    className={`view-toggle-seg ${range === r.key ? "is-active" : ""}`}
                    onClick={() => setRange(r.key)}
                    disabled={!answer}
                  >
                    {r.label}
                  </button>
                ))}
              </div>
              <div className="view-toggle" role="radiogroup" aria-label="Show">
                {(["charts", "numbers"] as const).map((v) => (
                  <button
                    key={v}
                    role="radio"
                    aria-checked={view === v}
                    className={`view-toggle-seg ${view === v ? "is-active" : ""}`}
                    onClick={() => setView(v)}
                    disabled={!answer}
                  >
                    {v === "charts" ? "Charts" : "Numbers"}
                  </button>
                ))}
              </div>
              <button className="modal-btn" data-testid="usage-refresh" disabled={asking} onClick={() => void ask()}>
                {asking ? "Asking…" : "Refresh"}
              </button>
            </div>
          </div>

          {error && (
            <p className="cloud-hint cloud-warn" data-testid="usage-error">
              {error}
            </p>
          )}
          {!answer && !error && <p className="cloud-hint">Asking Cloudflare…</p>}

          {answer && view === "numbers" && <Numbers answer={answer} range={range} />}
          {answer && view === "charts" && (
            <>
              <section className="usage-section usage-section--lead" aria-label="Database">
                <div className="cloud-section-label">Database (D1)</div>
                <DayColumns answer={answer} which="rowsWritten" domain={cloud.domain} range={range} />
                <DayColumns answer={answer} which="rowsRead" domain={cloud.domain} range={range} />
                {db && (
                  <MeterRow title="Stored" value={answer.database.domain} of={answer.allowances.database} line={db.line} note={db.account} />
                )}
              </section>

              <section className="usage-section" aria-label="Requests">
                <div className="cloud-section-label">Worker</div>
                <DayColumns answer={answer} which="requests" domain={cloud.domain} range={range} />
                <p className={`cloud-hint ${cutOffs > 0 ? "cloud-warn" : ""}`} data-testid="usage-cut-offs">
                  {cutOffWords(answer, range, hourName)}
                </p>
                <CpuLines answer={answer} range={range} />
              </section>

              <section className="usage-section" aria-label="Files">
                <div className="cloud-section-label">Files (R2)</div>
                {bucketMeters(answer).map((m) => (
                  <MeterRow key={m.title} {...m} />
                ))}
              </section>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
