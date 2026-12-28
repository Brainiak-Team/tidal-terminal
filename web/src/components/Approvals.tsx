import { useEffect, useMemo, useState } from "react";
import { api, type ApprovalItem, type MergeView } from "../lib/api.ts";
import { lineDiff } from "../lib/diff.ts";
import { joined, theirLabel, type Pick } from "../lib/conflict.ts";
import { projectLabel } from "../../../server/panel-path.ts";
import { DiffView } from "./DiffView.tsx";
import { Window } from "./Window.tsx";

type Run = (fn: () => Promise<{ items: ApprovalItem[] }>) => Promise<boolean>;
const nameOf = (path: string) => path.split("/").at(-1) ?? path;
const when = (at: number) => new Date(at).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

/** 0.4.0 P5, 1.0.0 items 1 and 2: what waits for Mainiak, by agent; a request opens to show exactly what it changes. */
export function Approvals({ items, project: initial = "", onItems, onClose, onError }: { items: ApprovalItem[]; project?: string; onItems: (i: ApprovalItem[]) => void; onClose: () => void; onError: (e: string) => void }) {
  const [project, setProject] = useState(initial);
  const [conflict, setConflict] = useState<{ item: ApprovalItem; path: string } | null>(null);
  const [all, setAll] = useState<{ agent: string; count: number } | null>(null);
  const run: Run = async (fn) => { try { onItems((await fn()).items); return true; } catch (e) { onError((e as Error).message); return false; } };
  const shown = items.filter((i) => !project || i.project === project);
  const [open, setOpen] = useState<number | null>(shown.length === 1 && shown[0].kind === "approval" ? shown[0].id : null);
  const agents = [...new Set(shown.map((i) => i.agent))];
  const projects = [...new Set(items.map((i) => i.project))];
  if (conflict) return <ConflictView {...conflict} onBack={() => setConflict(null)} onClose={onClose} run={run} />;
  return (
    <Window title="Approvals" wide className="approvals" testId="approvals" onClose={onClose}>
      {(projects.length > 1 || project) && (
        <label className="win-field">Project
          <select value={project} onChange={(e) => setProject(e.target.value)} data-testid="ap-filter">
            <option value="">All projects</option>
            {[...new Set([...projects, ...(project ? [project] : [])])].map((p) => <option key={p} value={p}>{projectLabel(p)}</option>)}
          </select>
        </label>
      )}
      {!shown.length && <p className="muted">Nothing is waiting for you.</p>}
      {agents.map((agent) => {
        const mine = shown.filter((i) => i.agent === agent);
        const plain = mine.filter((i) => i.kind === "approval").length;
        return (
          <section key={agent} className="ap-agent" data-testid={`ap-agent-${agent}`}>
            <div className="ap-head">
              <h3>{agent}</h3><span className="muted">{mine.length} waiting</span>
              {plain > 1 && <button className="small" data-testid={`ap-all-${agent}`} onClick={() => setAll({ agent, count: plain })}>Approve all</button>}
            </div>
            {mine.map((i) => <Item key={i.id} item={i} run={run} open={open === i.id} onOpen={() => setOpen((o) => (o === i.id ? null : i.id))} onConflict={(path) => setConflict({ item: i, path })} />)}
          </section>
        );
      })}
      {/* D6: one confirmation; conflicts are never included. */}
      {all && (
        <Window title={`Approve all from ${all.agent}?`} testId="ap-all-confirm" onClose={() => setAll(null)} actions={<>
          <button onClick={() => setAll(null)}>Cancel</button>
          <button className="primary" data-testid="ap-all-go" onClick={() => { const { agent } = all; setAll(null); void run(() => api.approveAll(agent, project || undefined)); }}>Approve {all.count}</button>
        </>}>
          <p>{all.count} requests{project ? ` in ${projectLabel(project)}` : ""} are saved to the project without opening each one. Conflicts are not included.</p>
        </Window>
      )}
    </Window>
  );
}

const Chevron = ({ open }: { open: boolean }) => <svg className={`chev${open ? " open" : ""}`} viewBox="0 0 16 16" aria-hidden="true"><path d="M6 4l4 4-4 4" /></svg>;

function Item({ item, run, open, onOpen, onConflict }: { item: ApprovalItem; run: Run; open: boolean; onOpen: () => void; onConflict: (path: string) => void }) {
  const [skip, setSkip] = useState<ReadonlySet<string>>(new Set());
  const files = item.files.map((f) => f.path).join("\n");
  useEffect(() => setSkip(new Set()), [files]); // after part of a request is approved, what is left starts ticked again
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const picked = item.files.map((f) => f.path).filter((p) => !skip.has(p));
  const meta = `${projectLabel(item.project)} · ${when(item.at)}`;
  const go = (fn: () => Promise<{ items: ApprovalItem[] }>) => { if (busy) return; setBusy(true); void run(fn).finally(() => setBusy(false)); };
  if (item.kind === "conflict") return (
    <div className="ap-item conflict" data-testid={`ap-item-${item.id}`}>
      {item.files.map((f) => (
        <button key={f.path} className="ap-row" data-testid="ap-resolve" onClick={() => onConflict(f.path)}>
          <span className="ap-name"><b>{nameOf(f.path)}</b><span className="ap-meta">Conflict · {meta}</span></span><span className="ap-go">Decide</span>
        </button>
      ))}
    </div>
  );
  return (
    <div className={`ap-item${open ? " open" : ""}`} data-testid={`ap-item-${item.id}`}>
      <button className="ap-row" aria-expanded={open} onClick={onOpen} data-testid="ap-open">
        <span className="ap-name"><b>{item.files.map((f) => nameOf(f.path)).join(", ")}</b><span className="ap-meta">{item.reason === "ignore-file" ? "Ignore list · " : ""}{meta}</span></span><Chevron open={open} />
      </button>
      {open && (
        <div className="ap-open">
          {item.files.map((f) => (
            <section key={f.path} className="ap-file" data-testid="ap-file">
              <div className="ap-path">
                {item.files.length > 1
                  ? <label><input type="checkbox" checked={!skip.has(f.path)} onChange={() => setSkip((s) => { const n = new Set(s); if (!n.delete(f.path)) n.add(f.path); return n; })} />{f.path}</label>
                  : <span>{f.path}</span>}
                {f.proposed === null ? <em className="del">deleted</em> : f.base === null ? <em className="add">new</em> : null}
              </div>
              <FileChange id={item.id} path={f.path} />
            </section>
          ))}
          <div className="ap-actions">
            <input placeholder="Reason for rejecting, if any" aria-label="Reason" value={reason} maxLength={200} onChange={(e) => setReason(e.target.value)} data-testid="ap-reason" />
            <button className="danger" disabled={busy} data-testid="ap-reject" onClick={() => go(() => api.reject(item.id, reason))}>Reject</button>
            <button className="primary" disabled={!picked.length || busy} data-testid="ap-approve" onClick={() => go(() => api.approve(item.id, picked.length === item.files.length ? undefined : picked))}>
              {picked.length === item.files.length ? "Approve" : `Approve ${picked.length} of ${item.files.length}`}
            </button>
          </div>
          {skip.size > 0 && <p className="muted ap-hint">Files you leave out stay here, waiting.</p>}
        </div>
      )}
    </div>
  );
}

function useMerge(id: number, path: string): { view: MergeView | null; failed: string | null } {
  const [state, set] = useState<{ view: MergeView | null; failed: string | null }>({ view: null, failed: null });
  useEffect(() => {
    let on = true;
    set({ view: null, failed: null });
    api.approvalFile(id, path).then((view) => on && set({ view, failed: null }), (e: Error) => on && set({ view: null, failed: e.message }));
    return () => { on = false; };
  }, [id, path]);
  return state;
}

function FileChange({ id, path }: { id: number; path: string }) {
  const { view, failed } = useMerge(id, path);
  if (failed) return <p className="ph-error">Could not load this change: {failed}</p>;
  if (!view) return <p className="muted">Loading the change…</p>;
  if (view.binary) return <p className="muted">Not a text file, so its changes cannot be shown here.</p>;
  return <DiffView from={view.base ?? ""} to={view.mine ?? ""} />;
}

/** One version of a spot, with what it changed marked. */
function Version({ base, text, gone }: { base: string; text: string; gone: string }) {
  const lines = useMemo(() => lineDiff(base, text).filter((l) => l.kind !== "del"), [base, text]);
  if (!text) return <span className="cv-gone">{gone}</span>;
  return <span className="cv-text">{lines.map((l, i) => <span key={i} className={`cv-line${l.kind === "add" ? " add" : ""}`}>{l.parts ? l.parts.map((p, k) => (p.hot ? <mark key={k}>{p.text}</mark> : p.text)) : l.text || " "}</span>)}</span>;
}

/** Text both sides agree on: a couple of lines beside each spot, the rest folded. */
function Agreed({ text, first, last }: { text: string; first: boolean; last: boolean }) {
  const [open, setOpen] = useState(false);
  const lines = text.replace(/\n$/, "").split("\n");
  const head = first ? 0 : 2, tail = last ? 0 : 2;
  const hidden = lines.length - head - tail;
  if (open || hidden < 3) return <div className="cv-same">{lines.join("\n")}</div>;
  return (
    <div className="cv-same">
      {head > 0 && <div>{lines.slice(0, head).join("\n")}</div>}
      <button className="df-fold" onClick={() => setOpen(true)}>{hidden} lines with nothing to decide</button>
      {tail > 0 && <div>{lines.slice(-tail).join("\n")}</div>}
    </div>
  );
}

/** Item 2: one card per spot where both sides changed the same text. Nothing is saved until every spot is decided. */
function ConflictView({ item, path, onBack, onClose, run }: { item: ApprovalItem; path: string; onBack: () => void; onClose: () => void; run: Run }) {
  const { view, failed } = useMerge(item.id, path);
  const [picks, setPicks] = useState<Record<number, Pick>>({});
  const [busy, setBusy] = useState(false);
  const chunks = view?.chunks ?? [];
  const spots = chunks.flatMap((c, i) => (c.spot ? [i] : []));
  const left = spots.filter((i) => !picks[i]).length;
  const whole = chunks[0]?.spot && chunks[0].whole ? picks[0] : undefined;
  const save = async () => {
    if (!view || left || busy) return;
    setBusy(true);
    const answer = whole && whole.from !== "own" ? { keep: whole.from } : { content: joined(chunks, picks) };
    if (await run(() => api.resolve(item.id, path, { ...answer, seen: view.theirsBlob }))) onBack();
    setBusy(false);
  };
  const theirs = theirLabel(item.agent, view?.theirsBy ?? null);
  return (
    <Window title={nameOf(path)} wide className="approvals conflict-view" testId="conflict-view" onClose={onClose} onBack={onBack} actions={view && <>
      <span className="win-note" role="status" data-testid="cv-left">{left ? `${left} of ${spots.length} still to decide` : spots.length ? "All decided" : ""}</span>
      <button className="primary" disabled={left > 0 || busy} onClick={() => void save()} data-testid="cv-save">{busy ? "Saving…" : "Save"}</button>
    </>}>
      {failed && <p className="ph-error" data-testid="cv-error">Could not load this conflict: {failed}</p>}
      {!view && !failed && <p className="muted">Loading both versions…</p>}
      {view && (spots.length
        ? <p className="cv-lead">{spots.length === 1 ? "One spot was" : `${spots.length} spots were`} changed on both sides. Choose what stays.</p>
        : <><p className="cv-lead">Both changes fit together, so there is nothing to choose. Saving adds this to the project:</p><DiffView from={view.theirs ?? ""} to={joined(chunks, {})} /></>)}
      {view && spots.length > 0 && chunks.map((c, i) => {
        if (!c.spot) return <Agreed key={i} text={c.text} first={i === 0} last={i === chunks.length - 1} />;
        const pick = picks[i];
        const set = (p: Pick) => setPicks((x) => ({ ...x, [i]: p }));
        const gone = (v: string | null) => (view.binary && v !== null ? "This version of the file (not text)" : c.whole && v === null ? "Deletes the file" : c.whole ? "An empty file" : "Removes this text");
        const option = (from: "mine" | "theirs" | "base", label: string) => (
          <button className={`cv-pick${pick?.from === from ? " on" : ""}`} role="radio" aria-checked={pick?.from === from} data-testid={`cv-${from}`} onClick={() => set({ from })}>
            <span className="cv-label"><i aria-hidden="true" />{label}</span>
            <Version base={from === "base" ? c[from] : c.base} text={c[from]} gone={gone(view[from])} />
          </button>
        );
        return (
          <div key={i} className={`cv-spot${pick ? " done" : ""}`} role="radiogroup" aria-label={`Spot ${spots.indexOf(i) + 1} of ${spots.length}`} data-testid="cv-spot">
            {option("mine", `${item.agent}'s change`)}
            {option("theirs", theirs)}
            <details className="cv-more"><summary>Unchanged</summary>{option("base", "Unchanged, as before both changes")}</details>
            {!view.binary && (pick?.from === "own"
              ? <label className="win-field">Your own wording<textarea rows={5} value={pick.text} onChange={(e) => set({ from: "own", text: e.target.value })} data-testid="cv-own" /></label>
              : <button className="link" onClick={() => set({ from: "own", text: pick ? c[pick.from] : c.mine + c.theirs })} data-testid="cv-write">Write my own</button>)}
          </div>
        );
      })}
    </Window>
  );
}
