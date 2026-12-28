import { useEffect, useRef, useState, type ReactNode } from "react";
import { api, type PanelView } from "../lib/api.ts";
import { Doc, text } from "../lib/doc.tsx";

const LATEST = 5;

/** The Fabrication panel (0.5.0 part 2, PRD Step 14): `spec.md` drawn as a dashboard. */
export function SpecPanel({ view, run, children }: { view: PanelView; run: (p: Promise<PanelView>) => void; children?: ReactNode }) {
  const f = view.fabrication!;
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
  const [raw, setRaw] = useState(false);
  const [all, setAll] = useState(false);
  const [goto, setGoto] = useState<string | null>(null);
  const body = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!goto) return;
    body.current?.querySelector(`[data-anchor="${CSS.escape(goto)}"]`)?.scrollIntoView({ block: "center" });
    setGoto(null);
  }, [goto]);
  const d = f.doc;
  if (!d || f.source === null) return <div className="pn-slots"><p className="muted">No spec to draw: spec.md is missing or cannot be read.</p>{children}</div>;
  const lines = f.source.split("\n");
  const key = (s: { number: string; title: string }) => `${s.number} ${s.title}`;
  const toggle = (k: string) => setOpen((o) => { const n = new Set(o); if (!n.delete(k)) n.add(k); return n; });
  const jump = (anchor: string) => {
    const at = lines.findIndex((l) => l.trimEnd().endsWith(`^${anchor}`));
    const s = d.sections.find((x) => at >= x.from && at < x.to);
    if (!s) return;
    setOpen((o) => new Set(o).add(key(s)));
    setGoto(anchor);
  };
  const shown = all ? d.decisions : d.decisions.slice(0, LATEST);
  return (
    <div className="pn-slots spec" ref={body} data-testid="spec">
      <div className="docid"><span className="tag">{f.label}</span>{d.version && <span className="muted">v{d.version.replace(/^v/, "")}</span>}<button className="link" aria-pressed={raw} onClick={() => setRaw(!raw)}>{raw ? "Dashboard" : "Source"}</button></div>
      {raw ? <pre className="md-code src">{f.source}</pre> : <>
        <section aria-label="Roadmap" data-testid="roadmap">
          <div className="label">Roadmap</div>
          {d.roadmap
            ? <ol className="road">{d.roadmap.map((s, i) => <li key={i} className={s.current ? "cur" : s.done ? "done" : ""} aria-current={s.current ? "step" : undefined} title={s.text}><i /><span>{text(s.text)}</span><span className="sr">{s.current ? " (current)" : s.done ? " (done)" : ""}</span></li>)}</ol>
            : <ol className="road"><li><i /><span>no roadmap</span></li></ol>}
        </section>
        {d.status.length > 0 && <section className="slot"><div className="label">Status</div><dl className="kv">{d.status.map((s, i) => <div key={i}><dt>{s.label}</dt><dd>{text(s.value)}</dd></div>)}</dl></section>}
        {d.sections.length > 0 && <section aria-label="Sections"><div className="label">Sections</div>{d.sections.map((s, i) => {
          const k = key(s), on = open.has(k);
          return (
            <article key={i} className={`sec${on ? " on" : ""}`} data-testid="section">
              <button aria-expanded={on} onClick={() => toggle(k)}><svg viewBox="0 0 16 16" aria-hidden="true"><path d="M6 4l4 4-4 4" /></svg>{s.number && <span className="n">{s.number}</span>}<b>{text(s.title)}</b><em>{s.meta}</em></button>
              {on && <Doc text={lines.slice(s.from + 1, s.to).join("\n")} base={s.from + 1} onTick={(line, t, done) => run(api.tickSpec(view.project, line, t, done))} />}
            </article>
          );
        })}</section>}
        {d.decisions.length > 0 && <section className="slot" data-testid="decisions"><div className="label">Decision log</div>
          <dl className="dl">{shown.map((x) => <div key={x.id}><dt>{x.id}</dt><dd>{text(x.text)}{x.source && <> {x.anchor ? <button className="link" onClick={() => jump(x.anchor!)}>{x.source}</button> : <small className="muted">{text(x.source)}</small>}</>}{x.date && <small className="muted"> {x.date}</small>}</dd></div>)}</dl>
          {d.decisions.length > LATEST && <button className="link" onClick={() => setAll(!all)}>{all ? "Latest only" : `All ${d.decisions.length}`}</button>}
        </section>}
      </>}
      {children}
    </div>
  );
}
