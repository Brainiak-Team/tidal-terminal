import { useEffect, useState } from "react";
import type { SlotBody } from "../../../server/panel.ts";
import type { PageView } from "../../../server/previews.ts";
import { api, type PreviewList } from "../lib/api.ts";

const NONE: PageView[] = [];
const POLL_MS = 10_000;
const when = (at: number, long = false) => new Date(at).toLocaleString(undefined, long ? { dateStyle: "full", timeStyle: "medium" } : { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

/** 1.0.0 item 24: the project's finished pages, newest first, asked for again while the window is in view. */
export function usePages(project: string | null, rev: number): PageView[] {
  const [held, setHeld] = useState<{ project: string; list: PreviewList } | null>(null);
  useEffect(() => {
    if (!project) return;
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
  return held && held.project === project ? held.list.pages : NONE;
}

/** The pages a preview slot shows: those it names, in its order, or all of them. */
export function inSlot(body: Extract<SlotBody, { kind: "preview" }>, pages: PageView[]): PageView[] {
  return body.pages.length ? [...new Set(body.pages)].flatMap((n) => pages.filter((p) => p.page === n)) : pages;
}

/** Each button names a page and the time that version arrived, and opens it in a tab of its own. No page runs inside Tidal. */
export function Pages({ pages }: { pages: PageView[] }) {
  if (!pages.length) return null;
  return (
    <section className="previews" aria-label="Page previews" data-testid="previews">
      {pages.map((p) => (
        <a key={p.url} className="preview" href={p.url} target="_blank" rel="noopener noreferrer" title={`${p.page}, built ${when(p.builtAt, true)}`} data-testid="preview">
          <span className="pv-box"><i aria-hidden="true" /><em>View Page Preview</em></span>
          <span className="pv-text"><b>{p.page}</b><small>built {when(p.builtAt)}</small><small className="muted">{p.agent}</small></span>
        </a>
      ))}
    </section>
  );
}
