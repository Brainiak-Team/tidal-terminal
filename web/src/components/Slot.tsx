import { type CSSProperties } from "react";
import type { LightState, SlotBody } from "../../../server/panel.ts";
import type { PageView } from "../../../server/previews.ts";
import { Markdown } from "../lib/markdown.tsx";
import { inSlot, Pages } from "./Previews.tsx";

/** One slot's drawing (0.5.0). Everything is a React element built from checked data; slot text never becomes HTML. */
export function Slot({ body, pages, onTick }: { body: SlotBody; pages: PageView[]; onTick: (index: number, text: string, done: boolean) => void }) {
  if (isEmpty(body)) return <p className="muted">nothing here yet</p>;
  switch (body.kind) {
    case "list": return <ul className="sl-list">{body.items.map((t, i) => <li key={i}><Markdown text={t} /></li>)}</ul>;
    case "checklist": return (
      <ul className="sl-check">{body.items.map((it, i) => (
        <li key={i}><button role="checkbox" aria-checked={it.done} className={it.done ? "done" : ""} onClick={() => onTick(i, it.text, !it.done)}>
          <span className={`cb${it.done ? " on" : ""}`} aria-hidden="true" /><span>{it.text}</span>
        </button></li>
      ))}</ul>
    );
    case "note": return <div className="sl-note"><Markdown text={body.text} /></div>;
    case "fields": return <dl className="sl-fields">{body.rows.map((r, i) => <div key={i}><dt>{r.label}</dt><dd>{r.value}</dd></div>)}</dl>;
    case "links": return <ul className="sl-links">{body.links.map((l, i) => <li key={i}><span aria-hidden="true">→ </span><a href={l.url} target="_blank" rel="noopener noreferrer">{l.text}</a></li>)}</ul>;
    case "meter": return <Meter body={body} />;
    case "lights": return <ul className="sl-lights">{body.lights.map((l, i) => <li key={i}><Light state={l.state} /><span>{l.name}</span></li>)}</ul>;
    case "timeline": return <Timeline points={body.points} />;
    case "compare": return (
      <div className="sl-scroll"><table className="sl-compare">
        <thead><tr><th><span className="sr">Option</span></th>{body.criteria.map((c, i) => <th key={i} scope="col">{c}</th>)}</tr></thead>
        <tbody>{body.rows.map((r, i) => (
          <tr key={i} className={r.best ? "best" : ""}><th scope="row">{r.option}{r.best && <span className="sr"> (strongest)</span>}</th>
            {r.scores.map((s, k) => <td key={k}><span className="dots" role="img" aria-label={`${s} of 3`}>{[1, 2, 3].map((n) => <i key={n} className={n <= s ? "on" : ""} />)}</span></td>)}</tr>
        ))}</tbody>
      </table></div>
    );
    case "preview": {
      const missing = body.pages.filter((n) => !pages.some((p) => p.page === n));
      return <>
        <Pages pages={inSlot(body, pages)} />
        {missing.map((n) => <p key={n} className="muted">{n}: no finished page yet</p>)}
        {!body.pages.length && !pages.length && <p className="muted">no finished page yet</p>}
      </>;
    }
  }
}

function isEmpty(b: SlotBody): boolean {
  switch (b.kind) {
    case "list": case "checklist": return !b.items.length;
    case "note": return !b.text;
    case "fields": case "compare": return !b.rows.length;
    case "links": return !b.links.length;
    case "lights": return !b.lights.length;
    case "timeline": return !b.points.length;
    case "meter": case "preview": return false;
  }
}

/** `$` and other symbols lead the number; words follow it. */
function amount(n: number, unit: string): string {
  const v = n.toLocaleString("en-US", { maximumFractionDigits: 2 });
  if (!unit) return v;
  return /^[^\w%\s]+$/.test(unit) ? `${unit}${v}` : unit === "%" ? `${v}%` : `${v} ${unit}`;
}

function Meter({ body }: { body: Extract<SlotBody, { kind: "meter" }> }) {
  const change = body.change && <span className="muted">{/^\+/.test(body.change) ? "▲ " : /^[-−]/.test(body.change) ? "▼ " : ""}{body.change}</span>;
  if (body.target === null) return <div className="sl-count"><b>{amount(body.value, body.unit)}</b>{change}</div>;
  const pct = Math.max(0, Math.min(100, (body.value / body.target) * 100));
  const text = `${amount(body.value, body.unit)} of ${amount(body.target, body.unit)}`;
  return (
    <div className="sl-meter">
      <div className="amt">{text}</div>
      <div className="track" role="meter" aria-valuemin={0} aria-valuemax={body.target} aria-valuenow={body.value} aria-valuetext={text}><i style={{ width: `${pct}%` }} /></div>
      {change}
    </div>
  );
}

const LIGHT_TEXT: Record<LightState, string> = { done: "done", half: "in progress", blocked: "blocked", none: "not started" };

/** Fixed fills, told apart by shape as well as colour (D21): solid, half, crossed, hollow. */
export function Light({ state }: { state: LightState }) {
  return (
    <svg className={`lt ${state}`} viewBox="0 0 22 22" role="img" aria-label={LIGHT_TEXT[state]}>
      {state === "done" && <circle cx="11" cy="11" r="9" fill="currentColor" />}
      {state === "half" && <><circle cx="11" cy="11" r="9" fill="currentColor" opacity=".18" /><path d="M11 2a9 9 0 0 1 0 18z" fill="currentColor" /></>}
      {state === "blocked" && <><rect x="2.5" y="2.5" width="17" height="17" rx="4" fill="currentColor" opacity=".25" /><path d="M7 7l8 8M15 7l-8 8" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" /></>}
      {state === "none" && <circle cx="11" cy="11" r="8" fill="none" stroke="currentColor" strokeWidth="2.2" />}
    </svg>
  );
}

const DAY = 86_400_000;
const day = (d: string) => Date.parse(`${d}T00:00:00Z`);
const short = (d: string) => new Date(day(d)).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });

/**
 * True time spacing: the gap between two points grows with the days between them. A vertical axis, so labels never
 * collide at any panel width; each gap keeps a floor so close dates stay readable.
 */
export function Timeline({ points, now = Date.now() }: { points: Array<{ date: string; label: string }>; now?: number }) {
  const local = new Date(now);
  const today = Date.UTC(local.getFullYear(), local.getMonth(), local.getDate());
  type Row = { at: number; label: string | null; date: string };
  const rows: Row[] = points.map((p) => ({ at: day(p.date), label: p.label, date: short(p.date) }));
  const k = rows.findIndex((r) => r.at > today);
  rows.splice(k < 0 ? rows.length : k, 0, { at: today, label: null, date: "today" });
  const span = Math.max(DAY, rows.at(-1)!.at - rows[0].at);
  return (
    <ol className="sl-time">{rows.map((r, i) => {
      const gap = i ? Math.round(((r.at - rows[i - 1].at) / span) * 120) : 0;
      const style = { "--gap": `${gap}px` } as CSSProperties;
      return r.label === null
        ? <li key={i} className="today" style={style}><i /><span>today</span></li>
        : <li key={i} className={r.at <= today ? "past" : "future"} style={style}><i /><span>{r.label}</span><time>{r.date}</time></li>;
    })}</ol>
  );
}
