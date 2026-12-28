import { useEffect, useState } from "react";
import { api, type PreviewList } from "../lib/api.ts";

const POLL_MS = 10_000;
const when = (at: number, long = false) => new Date(at).toLocaleString(undefined, long ? { dateStyle: "full", timeStyle: "medium" } : { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

/**
 * 1.0.0 item 24: the agents' finished pages. Each button is the page itself, drawn small by this browser, with the time
 * that version arrived. The page has its own address and its frame is sandboxed, so it cannot reach Tidal.
 */
export function Previews({ project, rev }: { project: string; rev: number }) {
  const [held, setHeld] = useState<{ project: string; list: PreviewList } | null>(null);
  useEffect(() => {
    let on = true, timer: ReturnType<typeof setTimeout> | undefined;
    const load = () => {
      const next = (list?: PreviewList) => {
        if (!on) return;
        if (list) setHeld({ project, list });
        if (list?.on !== false) timer = setTimeout(tick, POLL_MS);
      };
      api.previews(project).then(next, () => next());
    };
    const tick = () => { if (document.hidden) timer = setTimeout(tick, POLL_MS); else load(); };
    load();
    return () => { on = false; clearTimeout(timer); };
  }, [project, rev]);
  const pages = held?.project === project ? held.list.pages : [];
  if (!pages.length) return null;
  return (
    <section className="previews" aria-label="Page previews" data-testid="previews">
      {pages.map((p) => (
        <a key={p.url} className="preview" href={p.url} target="_blank" rel="noopener noreferrer" title={`${p.page}, built ${when(p.builtAt, true)}`} data-testid="preview">
          <span className="pv-pic" aria-hidden="true"><iframe key={p.builtAt} src={p.url} title="" tabIndex={-1} loading="lazy" sandbox="allow-scripts allow-same-origin" /></span>
          <span className="pv-text"><b>{p.page}</b><small>built {when(p.builtAt)}</small><small className="muted">{p.agent}</small></span>
        </a>
      ))}
    </section>
  );
}
