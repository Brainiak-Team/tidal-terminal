import { useEffect, useState } from "react";
import { Window } from "./Window.tsx";
import { api, type HeaderProject, type PanelView } from "../lib/api.ts";
import { BUILDS, LEAD, specLabel, type Build, type Category } from "../../../server/spec-doc.ts";

/** Promote to Fabrication (PRD Step 15): Mainiak only, undone from the same menu (1.0.0 item 19). */
export function Promote({ project, header, onClose, onError }: { project: string; header?: HeaderProject; onClose: () => void; onError: (e: string) => void }) {
  const [view, setView] = useState<PanelView | null>(null);
  const [build, setBuild] = useState<Build | null>(null);
  const [category, setCategory] = useState<Category | "">("");
  const [skip, setSkip] = useState<ReadonlySet<string>>(new Set());
  const [busy, setBusy] = useState(false);
  useEffect(() => { api.panel(project).then(setView, (e: Error) => onError(e.message)); }, [project]);
  const files = view ? [...view.slots.map((s) => ({ file: s.file, title: s.title, kind: s.body?.kind ?? "cannot be drawn" })), ...view.over.map((f) => ({ file: f, title: f.replace(/\.md$/i, ""), kind: "waiting for room" }))] : [];
  const go = async () => {
    if (busy || !category) return;
    setBusy(true);
    try { await api.promote(project, category, files.map((f) => f.file).filter((f) => !skip.has(f))); onClose(); } catch (e) { onError((e as Error).message); setBusy(false); }
  };
  const leadOn = header?.switches.some((s) => s.agent === LEAD && s.state !== "off");
  return (
    <Window title={`Promote ${project}`} className="projects-panel" testId="project-dialog" kind="promote" onClose={onClose} actions={<>
      <button onClick={onClose}>Cancel</button>
      <button className="primary" disabled={!category || !view || busy} onClick={() => void go()} data-testid="promote-go">{busy ? "Working…" : "Promote"}</button>
    </>}>
      <p>The project becomes "{category ? specLabel(category) : "…"}" with {LEAD} as lead. Existing chats keep their owners. The standard panel is replaced by the spec dashboard. Ticked slots go into the spec as "Carried from panel"; {LEAD} folds them in during intake, then removes the section. You can undo this later from the same menu.</p>
      {!leadOn && <p className="muted">{LEAD} is not switched on for this project. Use ⚙ to add the agent.</p>}
      <label>Panel type<select disabled><option>Fabrication Protocol</option></select></label>
      <fieldset className="builds"><legend>Build</legend>{(Object.keys(BUILDS) as Build[]).map((b) => (
        <label key={b}><input type="radio" name="build" checked={build === b} onChange={() => { setBuild(b); setCategory(""); }} data-testid={`promote-${b}`} />{b} build</label>
      ))}</fieldset>
      {build && <label>Category<select value={category} onChange={(e) => setCategory(e.target.value as Category)} data-testid="promote-category"><option value="" disabled>Choose one</option>{BUILDS[build].map((c) => <option key={c}>{c}</option>)}</select></label>}
      {files.length > 0 && <fieldset className="carry"><legend>Slots to carry into the spec</legend>{files.map((f) => (
        <label key={f.file}><input type="checkbox" checked={!skip.has(f.file)} onChange={() => setSkip((s) => { const n = new Set(s); if (!n.delete(f.file)) n.add(f.file); return n; })} /><span>{f.title}</span><small className="muted">{f.kind}</small></label>
      ))}</fieldset>}
    </Window>
  );
}
