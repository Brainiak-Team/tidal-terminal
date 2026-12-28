import { useEffect, useState } from "react";
import { api, type ChangedFile, type FileChangeView, type ProjectChange } from "../lib/api.ts";
import { projectLabel } from "../../../server/panel-path.ts";
import { DiffView } from "./DiffView.tsx";
import { Window } from "./Window.tsx";

const nameOf = (path: string) => path.split("/").at(-1) ?? path;
const WHO = { you: "You", obsidian: "You, in Obsidian", tidal: "Tidal" } as const;
const SAID = { added: "new", changed: "", deleted: "deleted", moved: "moved" } as const;
const clock = (at: number) => new Date(at).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
const startOf = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();

export function dayLabel(at: number, now = Date.now()): string {
  const d = new Date(at), days = Math.round((startOf(new Date(now)) - startOf(d)) / 86_400_000);
  if (days === 0) return "Today";
  if (days === 1) return "Yesterday";
  return d.toLocaleDateString([], { weekday: "long", month: "long", day: "numeric", ...(d.getFullYear() === new Date(now).getFullYear() ? {} : { year: "numeric" }) });
}
const namesOf = (files: ChangedFile[]) => files.slice(0, 3).map((f) => nameOf(f.path)).join(", ") + (files.length > 3 ? ` and ${files.length - 3} more` : "");

/** 1.0.0 item 26: who changed what in this project, and when. Reading only; restoring stays in the Files tab. */
export function History({ project, onClose }: { project: string; onClose: () => void }) {
  const [log, setLog] = useState<{ changes: ProjectChange[]; more: boolean; waiting: boolean } | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const load = async (skip: number) => {
    setBusy(true);
    try {
      const next = await api.projectHistory(project, skip);
      // A commit made since the first page shifts the rest by one: none is shown twice.
      setLog((l) => (skip && l ? { ...next, waiting: l.waiting, changes: [...l.changes, ...next.changes.filter((c) => !l.changes.some((x) => x.commit === c.commit))] } : next));
      setFailed(null);
    } catch (e) { setFailed((e as Error).message); }
    setBusy(false);
  };
  useEffect(() => { void load(0); }, [project]);
  const days: Array<{ label: string; changes: ProjectChange[] }> = [];
  for (const c of log?.changes ?? []) {
    const label = dayLabel(c.at);
    if (days.at(-1)?.label === label) days.at(-1)!.changes.push(c); else days.push({ label, changes: [c] });
  }
  return (
    <Window title={`History of ${projectLabel(project)}`} wide className="approvals history" testId="history" onClose={onClose}>
      {!log && !failed && <p className="muted">Loading the history…</p>}
      {log?.waiting && <p className="muted" data-testid="hi-waiting">There are newer edits. They appear here within a few minutes, once they are recorded.</p>}
      {log && !log.changes.length && <p className="muted">Nothing is recorded yet.</p>}
      {days.map((d) => (
        <section key={d.label} className="ap-agent">
          <h3 className="hi-day">{d.label}</h3>
          {d.changes.map((c) => <Change key={c.commit} project={project} change={c} open={open === c.commit} onOpen={() => setOpen((o) => (o === c.commit ? null : c.commit))} />)}
        </section>
      ))}
      {failed && <p className="ph-error">Could not load the history: {failed}</p>}
      {(log?.more || failed) && <button className="hi-more" disabled={busy} onClick={() => void load(log?.changes.length ?? 0)} data-testid="hi-more">{busy ? "Loading…" : failed ? "Try again" : "Show older"}</button>}
    </Window>
  );
}

function Change({ project, change: c, open, onOpen }: { project: string; change: ProjectChange; open: boolean; onOpen: () => void }) {
  return (
    <div className={`ap-item${open ? " open" : ""}`} data-testid="hi-item">
      <button className="ap-row" aria-expanded={open} onClick={onOpen} data-testid="hi-open">
        <span className="ap-name"><b>{c.who === "agent" ? c.by : WHO[c.who]}</b><span className="ap-meta">{namesOf(c.files)}</span></span>
        <time className="ap-meta" dateTime={new Date(c.at).toISOString()}>{clock(c.at)}</time>
        <svg className={`chev${open ? " open" : ""}`} viewBox="0 0 16 16" aria-hidden="true"><path d="M6 4l4 4-4 4" /></svg>
      </button>
      {open && <div className="ap-open">
        {c.who === "tidal" && <p className="muted hi-why">{c.message}</p>}
        {c.files.map((f, i) => <File key={f.repo} project={project} commit={c.commit} file={f} start={i < 5} />)}
      </div>}
    </div>
  );
}

/** The first few files load by themselves; the rest of a big change load when asked for. */
function File({ project, commit, file: f, start }: { project: string; commit: string; file: ChangedFile; start: boolean }) {
  const [wanted, setWanted] = useState(start);
  const [view, setView] = useState<FileChangeView | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  useEffect(() => {
    if (!wanted) return;
    let on = true;
    api.projectChange(project, commit, f.repo).then((v) => on && setView(v), (e: Error) => on && setFailed(e.message));
    return () => { on = false; };
  }, [wanted, project, commit, f.repo]);
  return (
    <section className="ap-file" data-testid="hi-file">
      <div className="ap-path"><span>{f.from ? `${f.from} → ${f.path}` : f.path}</span>{SAID[f.kind] && <em className={f.kind === "deleted" ? "del" : f.kind === "added" ? "add" : ""}>{SAID[f.kind]}</em>}</div>
      {!wanted ? <button className="df-fold" onClick={() => setWanted(true)}>Show the change</button>
        : failed ? <p className="ph-error">Could not load this change: {failed}</p>
        : !view ? <p className="muted">Loading the change…</p>
        : view.binary ? <p className="muted">Not a text file, or too long, so its changes cannot be shown here.</p>
        : <DiffView from={view.before ?? ""} to={view.after ?? ""} />}
    </section>
  );
}
