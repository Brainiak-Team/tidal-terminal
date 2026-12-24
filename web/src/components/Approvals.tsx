import { useEffect, useState } from "react";
import { api, type ApprovalItem, type MergeView } from "../lib/api.ts";
import { projectLabel } from "../../../server/panel-path.ts";

/** 0.4.0 P5: the global Approvals tab (D2): grouped by agent, project filter, conflicts first (D4). */
export function Approvals({ items, project: initial = "", onItems, onClose, onError }: { items: ApprovalItem[]; project?: string; onItems: (i: ApprovalItem[]) => void; onClose: () => void; onError: (e: string) => void }) {
  const [project, setProject] = useState(initial);
  const [conflict, setConflict] = useState<{ item: ApprovalItem; path: string } | null>(null);
  const run = async (fn: () => Promise<{ items: ApprovalItem[] }>) => { try { onItems((await fn()).items); return true; } catch (e) { onError((e as Error).message); return false; } };
  const shown = items.filter((i) => !project || i.project === project);
  const agents = [...new Set(shown.map((i) => i.agent))];
  const projects = [...new Set(items.map((i) => i.project))];
  if (conflict) return <ConflictView {...conflict} onBack={() => setConflict(null)} run={run} onError={onError} />;
  return (
    <div className="approvals" role="dialog" aria-label="Approvals" data-testid="approvals">
      <div className="ap-top">
        <span className="label">Approvals</span>
        <select value={project} onChange={(e) => setProject(e.target.value)} aria-label="Project filter" data-testid="ap-filter">
          <option value="">All projects</option>
          {projects.map((p) => <option key={p}>{p}</option>)}
        </select>
        <button className="link" onClick={onClose}>Close</button>
      </div>
      {!shown.length && <p className="muted">Nothing waiting.</p>}
      {agents.map((agent) => {
        const mine = shown.filter((i) => i.agent === agent);
        const plain = mine.filter((i) => i.kind === "approval");
        return (
          <section key={agent} className="ap-agent" data-testid={`ap-agent-${agent}`}>
            <div className="ap-head">
              <b>{agent}</b> <span className="muted">{mine.length}</span>
              {plain.length > 0 && (
                <button className="link" data-testid={`ap-all-${agent}`} onClick={() => {
                  // D6: one confirmation; conflicts are never included.
                  if (confirm(`Approve ${plain.length} item${plain.length === 1 ? "" : "s"} from ${agent}${project ? ` in ${project}` : ""}? Conflicts are not included.`)) void run(() => api.approveAll(agent, project || undefined));
                }}>Approve all</button>
              )}
            </div>
            {mine.map((i) => <Item key={i.id} item={i} run={run} onConflict={(path) => setConflict({ item: i, path })} />)}
          </section>
        );
      })}
    </div>
  );
}

function Item({ item, run, onConflict }: { item: ApprovalItem; run: (fn: () => Promise<{ items: ApprovalItem[] }>) => Promise<boolean>; onConflict: (path: string) => void }) {
  const [picked, setPicked] = useState<string[]>(item.files.map((f) => f.path));
  const [reason, setReason] = useState("");
  const conflict = item.kind === "conflict";
  return (
    <div className={`ap-item${conflict ? " conflict" : ""}`} data-testid={`ap-item-${item.id}`}>
      <div className="ap-meta">{conflict ? "⚠ Conflict" : item.reason === "ignore-file" ? "Ignore list" : "Turn"} · {projectLabel(item.project)} · {new Date(item.at).toLocaleString()}</div>
      <ul>
        {item.files.map((f) => (
          <li key={f.path}>
            {conflict ? <button className="link" data-testid="ap-resolve" onClick={() => onConflict(f.path)}>{f.path}</button> : (
              <label><input type="checkbox" checked={picked.includes(f.path)} onChange={(e) => setPicked((p) => (e.target.checked ? [...p, f.path] : p.filter((x) => x !== f.path)))} /> {f.path}{f.proposed === null ? " (deleted)" : f.base === null ? " (new)" : ""}</label>
            )}
          </li>
        ))}
      </ul>
      {!conflict && (
        <div className="ap-actions">
          <input placeholder="Reason (optional)" value={reason} maxLength={200} onChange={(e) => setReason(e.target.value)} data-testid="ap-reason" />
          <button disabled={!picked.length} data-testid="ap-approve" onClick={() => void run(() => api.approve(item.id, picked.length === item.files.length ? undefined : picked, reason))}>
            {picked.length === item.files.length ? "Approve" : `Approve ${picked.length}`}
          </button>
          <button className="danger" data-testid="ap-reject" onClick={() => void run(() => api.reject(item.id, reason))}>Reject</button>
        </div>
      )}
    </div>
  );
}

/** B4: three columns, "Use this", an editable Result, saved and committed under Mainiak's name. */
function ConflictView({ item, path, onBack, run, onError }: { item: ApprovalItem; path: string; onBack: () => void; run: (fn: () => Promise<{ items: ApprovalItem[] }>) => Promise<boolean>; onError: (e: string) => void }) {
  const [failed, setFailed] = useState<string | null>(null);
  const [view, setView] = useState<MergeView | null>(null);
  const [result, setResult] = useState("");
  useEffect(() => { api.approvalFile(item.id, path).then((v) => { setView(v); setResult(v.merged); }, (e) => { const m = `Could not load this conflict: ${(e as Error).message}`; setFailed(m); onError(m); }); }, [item.id, path]);
  const cols: Array<[string, keyof MergeView]> = [[item.agent, "mine"], ["Last synced", "base"], ["Project now", "theirs"]];
  return (
    <div className="approvals conflict-view" role="dialog" aria-label={`Conflict ${path}`} data-testid="conflict-view">
      <div className="ap-top"><span className="label">Conflict · {path}</span><button className="link" onClick={onBack}>Back</button></div>
      {failed && !view && <p className="muted" data-testid="cv-error">{failed}</p>}
      {view && (
        <>
          <div className="cv-cols">
            {cols.map(([label, key]) => (
              <div key={key} className="cv-col" data-testid={`cv-${key}`}>
                <div className="ap-head"><b>{label}</b><button className="link" onClick={() => setResult(String(view[key]))}>Use this</button></div>
                <pre>{String(view[key])}</pre>
              </div>
            ))}
          </div>
          <label className="label">Result{!view.clean && " (merge markers left where both changed)"}</label>
          <textarea value={result} onChange={(e) => setResult(e.target.value)} rows={10} data-testid="cv-result" />
          <button data-testid="cv-save" onClick={() => void run(() => api.resolve(item.id, path, result)).then((ok) => ok && onBack())}>Save result and commit</button>
        </>
      )}
    </div>
  );
}
