import { useEffect, useState, type ReactNode } from "react";
import { api, ApiError, projectFileUrl, versionUrl, type DeletedList, type FileHistory, type FileVersion, type FileKind, type FileList, type ProjectFile } from "../lib/api.ts";
import { Doc } from "../lib/doc.tsx";
import { AudioPlayer, size } from "./Message.tsx";

/** The most text the viewer draws, in bytes. */
const MAX_TEXT = 1_000_000;
const TILES = 60;
const KINDS: Array<[FileKind, string]> = [["other", "files"], ["pdf", "PDFs"], ["image", "photos"], ["video", "videos"], ["audio", "audio"]];
const ICON: Record<string, ReactNode> = {
  other: <path d="M4 2h5l3 3v9H4zM9 2v3h3" />,
  pdf: <path d="M4 2h5l3 3v9H4zM6 8h4M6 11h4" />,
  image: <><path d="M2 3h12v10H2zM2 11l4-4 3 3 2-2 3 3" /><circle cx="11" cy="6" r=".8" /></>,
  video: <path d="M2 4h8v8H2zM10 7l4-2v6l-4-2" />,
  audio: <path d="M3 6v4M6 3v10M9 5v6M12 7v2" />,
};
const Icon = ({ kind }: { kind: FileKind }) => <svg className="fi" viewBox="0 0 16 16" aria-hidden="true">{ICON[kind] ?? ICON.other}</svg>;
const base = (path: string) => path.slice(path.lastIndexOf("/") + 1);
/** Everything that is not a document to read is an attachment (D37). */
const attached = (f: ProjectFile) => f.kind !== "markdown" && f.kind !== "text";

/** At the panel's foot: what the project holds, by kind. A press opens the Files tab. */
export function Shelf({ list, onOpen }: { list: FileList | null; onOpen: () => void }) {
  const files = list?.files.filter(attached) ?? [];
  if (!files.length) return null;
  const counts = KINDS.map(([kind, label]) => ({ kind, label, n: files.filter((f) => f.kind === kind).length })).filter((c) => c.n);
  return (
    <button className="shelf" onClick={onOpen} data-testid="shelf" aria-label={`Attachments: ${counts.map((c) => `${c.n} ${c.label}`).join(", ")}. Open the Files tab`}>
      <span className="label">Attachments</span>{counts.map((c) => <span key={c.kind} title={c.label}><Icon kind={c.kind} />{c.n}</span>)}
    </button>
  );
}

export function FilesTab({ project, list }: { project: string; list: FileList | null }) {
  const [path, setPath] = useState<string | null>(null);
  const [feed, setFeed] = useState(false);
  const [bin, setBin] = useState(false);
  if (!list) return <div className="pn-slots"><p className="empty label">loading</p></div>;
  const open = path === null ? null : list.files.find((f) => f.path === path);
  if (path !== null) return <Viewer key={path} project={project} path={path} file={open ?? null} deleted={bin} onBack={() => setPath(null)} />;
  if (bin) return <Deleted project={project} list={list} onPick={setPath} onBack={() => setBin(false)} />;
  const shelf = list.files.filter(attached).sort((a, b) => b.at - a.at);
  const folders = new Map<string, ProjectFile[]>();
  for (const f of list.files) { const dir = f.path.slice(0, Math.max(0, f.path.length - base(f.path).length - 1)); folders.set(dir, [...(folders.get(dir) ?? []), f]); }
  const url = (f: ProjectFile) => projectFileUrl(project, f.path, f.at);
  return (
    <div className="pn-slots files" data-testid="files">
      {shelf.length > 0 && <section aria-label="Attachments">
        <div className="fl-head"><span className="label">Attachments</span><button className="link" aria-pressed={feed} onClick={() => setFeed(!feed)}>{feed ? "Tiles" : "Expand"}</button></div>
        {feed
          ? <div className="feed" data-testid="feed">{shelf.slice(0, TILES).map((f) => <figure key={f.path}><Media file={f} url={url(f)} lazy /><figcaption><button className="link" onClick={() => setPath(f.path)}>{base(f.path)}</button><small className="muted">{size(f.size)}</small></figcaption></figure>)}</div>
          : <div className="tiles">{shelf.slice(0, TILES).map((f) => (
            <button key={f.path} onClick={() => setPath(f.path)} title={f.path} data-testid="tile">
              {f.kind === "image" ? <img src={url(f)} alt="" loading="lazy" /> : <span className="ph"><Icon kind={f.kind} /></span>}<small>{base(f.path)}</small>
            </button>
          ))}</div>}
        {shelf.length > TILES && <p className="muted">Newest {TILES} of {shelf.length}. The rest are in the list below.</p>}
      </section>}
      <section aria-label="All files"><div className="label">All files</div>
        {[...folders].sort(([a], [b]) => a.localeCompare(b)).map(([dir, files]) => (
          <div key={dir} className="fl-dir">{dir && <small className="muted">{dir}/</small>}
            {files.map((f) => <button key={f.path} className="fl-row" onClick={() => setPath(f.path)} data-testid="file"><Icon kind={f.kind} /><span>{base(f.path)}</span><small className="muted">{size(f.size)}</small></button>)}
          </div>
        ))}
        {!list.files.length && <p className="empty label">no files yet</p>}
        {list.more && <p className="muted">Only the first {list.files.length} files are listed.</p>}
      </section>
      <button className="fl-row" onClick={() => setBin(true)} data-testid="deleted-files"><span className="muted">Deleted files</span><small className="muted" aria-hidden="true">→</small></button>
    </div>
  );
}

/** Files that are gone but still in git. A press shows the last version, with Restore. */
function Deleted({ project, list, onPick, onBack }: { project: string; list: FileList; onPick: (path: string) => void; onBack: () => void }) {
  const [gone, setGone] = useState<DeletedList | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    let on = true;
    api.deletedFiles(project).then((d) => { if (on) { setGone(d); setError(""); } }, (e: Error) => { if (on) setError(e.message); });
    return () => { on = false; };
  }, [project, list]);
  return (
    <div className="pn-slots files" data-testid="deleted">
      <div className="fl-head"><button className="link" onClick={onBack} data-testid="deleted-back">← Files</button></div>
      <h3>Deleted files</h3>
      {error ? <p role="alert">{error}</p> : !gone ? <p className="muted">Loading…</p> : <div>
        {!gone.files.length && <p className="muted">Nothing deleted.</p>}
        {gone.files.map((f) => (
          <button key={f.path} className="fl-ver" onClick={() => onPick(f.path)} data-testid="deleted-file">
            <span>{f.path}</span><small className="muted">{f.at === null ? "Deleted in the last few minutes" : `Deleted ${new Date(f.at).toLocaleString()} · ${f.by}`}</small>
          </button>
        ))}
        {gone.more && <p className="muted">Only the last {gone.files.length} are listed.</p>}
      </div>}
    </div>
  );
}

/** Unsaved text, by file, so that leaving the editor (or the chat) does not lose it. Gone on a reload. */
const unsaved = new Map<string, { text: string; base: string }>();

function Viewer({ project, path, file, deleted, onBack }: { project: string; path: string; file: ProjectFile | null; /** Opened from the deleted files. */ deleted: boolean; onBack: () => void }) {
  const key = `${project}\n${path}`;
  const [mode, setMode] = useState<"read" | "edit" | "history">(deleted ? "history" : unsaved.has(key) ? "edit" : "read");
  const [restored, setRestored] = useState(false);
  const up = mode !== "history" || (deleted && !file); // a deleted file has nothing to go back to but the list
  const url = file && projectFileUrl(project, path, file.at);
  const read = () => setMode("read");
  return (
    <div className="pn-slots viewer" data-testid="viewer">
      <div className="fl-head">
        <button className="link" onClick={up ? onBack : read} data-testid="viewer-back">← {!up ? "File" : deleted ? "Deleted files" : "Files"}</button>
        {(mode === "read" || (mode === "edit" && !file)) && <span>
          {file?.kind === "text" && file.size <= MAX_TEXT && <button className="link" onClick={() => setMode("edit")} data-testid="file-edit">Edit</button>}
          <button className="link" onClick={() => setMode("history")} data-testid="file-history">History</button>
          {url && <><a className="link" href={url} target="_blank" rel="noopener">Open</a><a className="link" href={url} download={base(path)}>Download</a></>}
        </span>}
      </div>
      <h3>{base(path)}</h3>
      {mode === "history" ? <History project={project} path={path} at={file?.at ?? 0} last={deleted} onRestored={() => { setRestored(true); read(); }} />
        : !file || !url ? <p className="muted">{restored ? "Restored. Loading…" : "This file is gone. History can restore it."}</p>
        : mode === "edit" ? <Editor project={project} path={path} url={url} draftKey={key} onDone={read} />
        : <Contents file={file} url={url} />}
    </div>
  );
}

const Contents = ({ file, url }: { file: Pick<ProjectFile, "path" | "kind" | "size">; url: string }) =>
  file.kind === "image" || file.kind === "video" || file.kind === "audio" || file.kind === "pdf" ? <Media file={file} url={url} /> : <Text file={file} url={url} />;

const readText = async (url: string): Promise<string> => {
  const r = await fetch(url);
  if (!r.ok) throw new Error("This file cannot be read.");
  return (await r.text()).replace(/\r\n/g, "\n");
};

/** The plain-text editor for `.txt` (D37). If the file changed meanwhile, saving asks first; the other version stays in History. */
function Editor({ project, path, url, draftKey, onDone }: { project: string; path: string; url: string; draftKey: string; onDone: () => void }) {
  const [draft, setDraft] = useState(unsaved.get(draftKey) ?? null);
  const [error, setError] = useState("");
  const [over, setOver] = useState(false);
  const [busy, setBusy] = useState(false);
  const keep = (d: { text: string; base: string }) => { if (d.text === d.base) unsaved.delete(draftKey); else unsaved.set(draftKey, d); setDraft(d); };
  useEffect(() => {
    if (draft) return;
    let on = true;
    readText(url).then((t) => { if (on) setDraft({ text: t, base: t }); }, (e: Error) => { if (on) setError(e.message); });
    return () => { on = false; };
  }, []);
  const close = () => { unsaved.delete(draftKey); onDone(); };
  const save = async () => {
    if (!draft) return;
    setBusy(true);
    setError("");
    try { await api.writeFile(project, path, draft.text, draft.base); close(); } catch (e) {
      setError((e as Error).message);
      if (e instanceof ApiError && e.status === 409) {
        // Take the newer text as the base, so that a second press saves over exactly what is there now.
        const now = await readText(`${url}&now=${Date.now()}`).catch(() => null);
        if (now !== null) { keep({ text: draft.text, base: now }); setOver(true); }
      }
      setBusy(false);
    }
  };
  if (!draft) return <p className="muted">{error || "Loading…"}</p>;
  return (
    <div className="editor">
      <textarea aria-label={`Text of ${base(path)}`} value={draft.text} disabled={busy} onChange={(e) => keep({ ...draft, text: e.target.value })} data-testid="file-text" />
      {over ? <p role="alert" data-testid="file-changed">This file changed while you were editing. Save over it? The other version stays in History.</p> : error && <p role="alert">{error}</p>}
      <div className="fl-acts"><button className="primary" disabled={busy || draft.text === draft.base} onClick={() => void save()} data-testid="file-save">{over ? "Save over it" : "Save"}</button><button disabled={busy} onClick={close}>{draft.text === draft.base ? "Cancel" : "Discard changes"}</button></div>
    </div>
  );
}

/** Every commit that changed the file. Pick one to see it, then restore it; a restore is a new version on top. */
function History({ project, path, at, last, onRestored }: { project: string; path: string; at: number; /** Open on the newest version there is to see. */ last: boolean; onRestored: () => void }) {
  const [list, setList] = useState<FileHistory | null>(null);
  const [picked, setPicked] = useState<FileVersion | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let on = true;
    api.fileHistory(project, path).then((h) => { if (!on) return; setList(h); if (last && !list) setPicked(h.versions.find((v) => !v.gone) ?? null); }, (e: Error) => { if (on) setError(e.message); });
    return () => { on = false; };
  }, [project, path, at]);
  const restore = async (v: FileVersion) => {
    setBusy(true);
    setError("");
    try { await api.restoreFile(project, path, v.commit); onRestored(); } catch (e) { setError((e as Error).message); setBusy(false); }
  };
  if (!list) return <p className="muted">{error || "Loading…"}</p>;
  if (picked) {
    const url = versionUrl(project, path, picked.commit);
    return <>
      <div className="fl-head"><button className="link" onClick={() => { setPicked(null); setError(""); }} data-testid="versions-back">← Versions</button><small className="muted">{new Date(picked.at).toLocaleString()} · {picked.by}</small></div>
      {picked.current ? <p className="muted">This is what the file holds now.</p> : <div className="fl-acts"><button className="primary" disabled={busy} onClick={() => void restore(picked)} data-testid="restore">Restore this version</button></div>}
      {error && <p role="alert">{error}</p>}
      <Contents file={{ path, kind: list.kind, size: 0 }} url={url} />
    </>;
  }
  return (
    <div data-testid="versions">
      {!list.versions.length && <p className="muted">No history yet. It starts a moment after the file's first save.</p>}
      {list.versions.map((v) => (
        <button key={v.commit} className="fl-ver" disabled={v.gone} onClick={() => setPicked(v)} data-testid="version">
          <span>{new Date(v.at).toLocaleString()} · {v.by}{v.current && " · now"}</span><small className="muted">{v.gone ? "Deleted" : v.message}</small>
        </button>
      ))}
      {list.more && <p className="muted">Only the newest {list.versions.length} versions are listed.</p>}
    </div>
  );
}

function Media({ file, url, lazy = false }: { file: Pick<ProjectFile, "path" | "kind">; url: string; lazy?: boolean }) {
  const name = base(file.path);
  if (file.kind === "image") return <img src={url} alt={name} loading={lazy ? "lazy" : undefined} />;
  if (file.kind === "video") return <video src={url} controls playsInline preload="metadata" aria-label={name} />;
  if (file.kind === "audio") return <AudioPlayer url={url} name={name} />;
  if (file.kind === "pdf" && !lazy) return <iframe src={url} title={name} />;
  return <span className="ph"><Icon kind={file.kind} /></span>;
}

/** Markdown in the dashboard theme, `.txt` to read, anything else as it is. */
function Text({ file, url }: { file: Pick<ProjectFile, "kind" | "size">; url: string }) {
  const [text, setText] = useState<string | null>(null);
  const [error, setError] = useState(file.size > MAX_TEXT ? "Too large to show here." : "");
  useEffect(() => {
    if (file.size > MAX_TEXT) return;
    let on = true;
    fetch(url).then((r) => { if (!r.ok) throw new Error("This file cannot be read."); return r.text(); }).then((t) => {
      if (!on) return;
      if (t.includes("\0")) setError("Not a text file."); else if (t.length > MAX_TEXT) setError("Too large to show here."); else { setText(t); setError(""); }
    }, (e: Error) => { if (on) setError(e.message); });
    return () => { on = false; };
  }, [url]);
  if (error) return <p className="muted" data-testid="no-view">{error}</p>;
  if (text === null) return <p className="muted">Loading…</p>;
  if (file.kind === "markdown") return <Doc text={text.replace(/^\uFEFF?---\r?\n[\s\S]*?\r?\n---[ \t]*(\r?\n|$)/, "")} />;
  return file.kind === "text" ? <div className="reading">{text}</div> : <pre className="md-code src">{text}</pre>;
}
