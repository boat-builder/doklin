// The Cloud window's Cloudflare usage page (CloudPanel.tsx), for the
// superadmin and the owners (`usage.see`): the Cloudflare plan the domain
// paces sync for — the superadmin's to change, everybody else's to read —
// today's requests as the domain counts them, and what the account used, as
// Cloudflare's analytics count it, against what its plan allows
// (cloud-worker/src/usage.ts). Asked when the page first opens, never on a
// timer: each look is one request.
//
// The database leads: D1's rows written are the allowance a workspace comes
// nearest. The allowances are the account's — every worker, database and
// bucket on it shares them — so each chart is the account's, with this
// domain's part in the accent and the rest in grey. What the Drive holds, by
// section and by person, is the Drive storage page's.
//
// The words are usageWords.ts's; the iPhone draws the same (UsageView.swift).

import { useCallback, useEffect, useState } from "react";
import type { UsageAnswer, UsageDay } from "../cloud-worker/src/wire";
import type { CloudUsage } from "./backend";
import { backend } from "./backend";
import { mayOn, planName, planNote, usageLine, type CloudPlan, type CloudStatus } from "./cloud";
import {
  DAILY,
  allowanceOf,
  allowanceWords,
  bucketMeters,
  count,
  cpuNote,
  cpuSummary,
  cutOffWords,
  dailySummary,
  databaseWords,
  dayName,
  level,
  ms,
  othersCount,
  percent,
  scale,
  todayOf,
  type DailyKey,
} from "./usageWords";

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

function XLabels({ days, plotLeft, plotW, today }: { days: UsageDay[]; plotLeft: number; plotW: number; today: string }) {
  const slot = plotW / days.length;
  const at = [0, Math.floor(days.length / 2), days.length - 1];
  return (
    <>
      {at.map((i) => (
        <text
          key={i}
          className="usage-axis"
          x={plotLeft + (i + 0.5) * slot}
          y={H - 5}
          textAnchor={i === 0 ? "start" : i === days.length - 1 ? "end" : "middle"}
        >
          {dayName(days[i].day, today)}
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

/** A measure counted a day: a column a day, this domain's part at its foot
 *  and the rest of the account's above it, against the day's allowance. */
function DayColumns({ answer, which, domain }: { answer: UsageAnswer; which: DailyKey; domain: string }) {
  const days = answer.days;
  const today = todayOf(answer).day;
  const allowance = allowanceOf(answer, which);
  const daily = allowance.per === "day" ? allowance.amount : null;
  const others = othersCount(answer, which);
  const right = W - 8;
  const plotW = right - LEFT;
  const slot = plotW / days.length;
  const bar = Math.min(BAR, slot - 4);
  const top = Math.max(daily ?? 0, ...days.map((d) => d[which].account));
  const { max, ticks } = scale(top);
  const y = (v: number) => TOP + PLOT_H - (v / max) * PLOT_H;
  const { hover, onMove, onLeave } = useHover(days.length, LEFT, plotW);
  const shown = hover ? days[hover.i] : null;
  const label = `${DAILY[which].title} a day, the last ${days.length} days. ${dailySummary(answer, which)}.`;

  return (
    <div className="usage-chart">
      <div className="usage-chart-head">
        <span className="usage-chart-title">{DAILY[which].title}</span>
        <span className="usage-chart-sum">{dailySummary(answer, which)}</span>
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
              <g key={d.day} className={`usage-col${dim}`}>
                {own > 0 && <path className="usage-domain" d={topRounded(x, base - ownH, bar, ownH, rest > 0 ? 0 : 4)} />}
                {rest > 0 && restH > 0 && <path className="usage-rest" d={topRounded(x, base - ownH - (own > 0 ? GAP : 0) - restH, bar, restH)} />}
              </g>
            );
          })}
          {daily !== null && <Limit y={y(daily)} label={allowanceWords(allowance)} plotLeft={LEFT} plotRight={right} />}
          <XLabels days={days} plotLeft={LEFT} plotW={plotW} today={today} />
        </svg>
        {shown && hover && (
          <div className="usage-tip" style={tipStyle(hover.left)} role="status">
            <div className="usage-tip-day">
              {dayName(shown.day, today)}
              {shown.day === today ? ", so far" : ""}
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
function CpuLines({ answer }: { answer: UsageAnswer }) {
  const days = answer.days;
  const today = todayOf(answer).day;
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

  const path = (pick: (d: UsageDay) => number | null): string => {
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
  const lastOf = (pick: (d: UsageDay) => number | null) => {
    for (let i = days.length - 1; i >= 0; i--) {
      const v = pick(days[i]);
      if (v !== null) return { i, v };
    }
    return null;
  };
  const series = [
    { name: "slowest 1%", cls: "usage-line-slow", pick: (d: UsageDay) => d.cpuSlowest },
    { name: "median", cls: "usage-line-median", pick: (d: UsageDay) => d.cpuMedian },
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
        <span className="usage-chart-sum">{cpuSummary(answer)}</span>
      </div>
      <div className="usage-plot">
        <svg
          viewBox={`0 0 ${W} ${H}`}
          role="img"
          aria-label={`CPU per request of the worker, a day: the median and the slowest 1%. ${cpuSummary(answer)}.`}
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
          <XLabels days={days} plotLeft={LEFT} plotW={plotW} today={today} />
        </svg>
        {shown && hover && (
          <div className="usage-tip" style={tipStyle(hover.left)} role="status">
            <div className="usage-tip-day">{dayName(shown.day, today)}</div>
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

/** What changing the plan does, said before it is changed. The iPhone asks
 *  with the same words (ios/DoklinKit/Sources/DoklinKit/Models/Limits.swift)
 *  — change both. */
const PLAN_CONFIRM: Record<CloudPlan, string> = {
  paid: "Doklin stops pacing sync for Cloudflare’s free daily requests. Choose this only once the account is on Workers Paid, or Cloudflare stops every request once today’s are used up.",
  free: "Doklin paces sync to stay inside Cloudflare’s free daily requests: big changes may wait until the next day.",
};

/** The plan the domain paces sync for, and today's requests as it counts
 *  them: there before Cloudflare has answered, and without it. */
function Plan({ cloud }: { cloud: CloudStatus }) {
  const { domain, device } = backend;
  // Only the superadmin says the account moved, from a backend that keeps
  // the domain up; everybody else reads it.
  const manages = domain != null && mayOn(cloud, "workspace.manage");
  const plan = cloud.usage.plan;
  const [ask, setAsk] = useState<CloudPlan | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const change = async (to: CloudPlan) => {
    setBusy(true);
    setError(null);
    try {
      await domain?.setPlan(cloud.root, to);
      setAsk(null);
    } catch (e) {
      setError(errText(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="cloud-card" data-testid="plan-card">
      {(manages || plan) && (
        <div className="cloud-plan-row" data-testid="plan-row">
          <span className="cloud-card-title">Cloudflare plan</span>
          {manages ? (
            <div className="view-toggle" role="radiogroup" aria-label="Cloudflare plan">
              {(["free", "paid"] as const).map((p) => (
                <button
                  key={p}
                  role="radio"
                  aria-checked={plan === p}
                  className={`view-toggle-seg ${plan === p ? "is-active" : ""}`}
                  data-testid={`plan-${p}`}
                  disabled={busy}
                  onClick={() => setAsk(p === plan ? null : p)}
                >
                  {planName(p)}
                </button>
              ))}
            </div>
          ) : (
            plan && (
              <span className="cloud-plan-value" data-testid="plan-value">
                {planName(plan)}
              </span>
            )
          )}
        </div>
      )}
      {manages && ask && ask !== plan ? (
        <span className="cloud-inline-confirm" data-testid="plan-confirm">
          <span className="cloud-hint">{PLAN_CONFIRM[ask]}</span>
          <button className="modal-btn is-primary" data-testid="plan-yes" disabled={busy} onClick={() => void change(ask)}>
            Switch to {planName(ask)}
          </button>
          <button className="modal-btn" disabled={busy} onClick={() => setAsk(null)}>
            Cancel
          </button>
        </span>
      ) : (
        <p className="cloud-hint">{planNote(plan)}</p>
      )}
      <p className="cloud-hint cloud-hint--strong" data-testid="usage-line">
        {usageLine(cloud.usage, device)}
      </p>
      {error && <div className="modal-error">{error}</div>}
    </div>
  );
}

export default function UsageView({
  usage,
  cloud,
  onDrive,
}: {
  usage: CloudUsage;
  cloud: CloudStatus;
  /** The Drive storage page, where the window has one for this person. */
  onDrive: (() => void) | null;
}) {
  const [answer, setAnswer] = useState<UsageAnswer | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    usage.read(cloud.root).then(
      (a) => live && setAnswer(a),
      (e: unknown) => live && setError(errText(e)),
    );
    return () => {
      live = false;
    };
  }, [cloud.root, usage]);

  const free = answer?.plan === "free";
  const db = answer ? databaseWords(answer) : null;
  const cutOffs = answer ? answer.days.reduce((n, d) => n + d.cutOff, 0) : 0;

  return (
    <div className="usage-page" data-testid="usage-view">
      <Plan cloud={cloud} />

      <p className="cloud-hint">
        Cloudflare’s own counts for the whole account {cloud.domain} is on, since the plan’s allowances are the account’s.
        Days are UTC: {free ? "the daily allowances start again at midnight UTC" : "the month’s allowances start again on the 1st"}.
        {answer &&
          ` As of ${new Date(answer.at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}; Cloudflare’s counts run a few minutes behind.`}
      </p>

      {error && (
        <p className="cloud-hint cloud-warn" data-testid="usage-error">
          {error}
        </p>
      )}
      {!answer && !error && <p className="cloud-hint">Asking Cloudflare…</p>}

      {answer && (
        <>
          <section className="usage-section usage-section--lead" aria-label="Database">
            <div className="cloud-section-label">Database (D1)</div>
            <DayColumns answer={answer} which="rowsWritten" domain={cloud.domain} />
            <DayColumns answer={answer} which="rowsRead" domain={cloud.domain} />
            {db && <MeterRow title="Stored" value={answer.database.domain} of={answer.allowances.database} line={db.line} note={db.account} />}
          </section>

          <section className="usage-section" aria-label="Requests">
            <div className="cloud-section-label">Worker</div>
            <DayColumns answer={answer} which="requests" domain={cloud.domain} />
            <p className={`cloud-hint ${cutOffs > 0 ? "cloud-warn" : ""}`} data-testid="usage-cut-offs">
              {cutOffWords(answer)}
            </p>
            <CpuLines answer={answer} />
          </section>

          <section className="usage-section" aria-label="Files">
            <div className="cloud-section-label">Files (R2)</div>
            {bucketMeters(answer).map((m) => (
              <MeterRow key={m.title} {...m} />
            ))}
            {onDrive && (
              <p className="cloud-hint">
                What the Drive holds, by section and by who uploaded, is under{" "}
                <button className="cloud-link" data-testid="usage-to-drive" onClick={onDrive}>
                  Drive storage
                </button>
                .
              </p>
            )}
          </section>
        </>
      )}
    </div>
  );
}
