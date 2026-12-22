import { useEffect, useState, type ReactNode } from "react";
import { projectFileUrl, type FileKind, type FileList, type ProjectFile } from "../lib/api.ts";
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
  if (!list) return <div className="pn-slots"><p className="empty label">loading</p></div>;
  const open = path === null ? null : list.files.find((f) => f.path === path);
  if (path !== null) return <Viewer key={path} project={project} path={path} file={open ?? null} onBack={() => setPath(null)} />;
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
    </div>
  );
}

function Viewer({ project, path, file, onBack }: { project: string; path: string; file: ProjectFile | null; onBack: () => void }) {
  const url = file && projectFileUrl(project, path, file.at);
  return (
    <div className="pn-slots viewer" data-testid="viewer">
      <div className="fl-head"><button className="link" onClick={onBack} data-testid="viewer-back">← Files</button>{url && <span><a className="link" href={url} target="_blank" rel="noopener">Open</a><a className="link" href={url} download={base(path)}>Download</a></span>}</div>
      <h3>{base(path)}</h3>
      {!file || !url ? <p className="muted">This file is gone.</p>
        : file.kind === "image" || file.kind === "video" || file.kind === "audio" || file.kind === "pdf" ? <Media file={file} url={url} />
        : <Text file={file} url={url} />}
    </div>
  );
}

function Media({ file, url, lazy = false }: { file: ProjectFile; url: string; lazy?: boolean }) {
  const name = base(file.path);
  if (file.kind === "image") return <img src={url} alt={name} loading={lazy ? "lazy" : undefined} />;
  if (file.kind === "video") return <video src={url} controls playsInline preload="metadata" aria-label={name} />;
  if (file.kind === "audio") return <AudioPlayer url={url} name={name} />;
  if (file.kind === "pdf" && !lazy) return <iframe src={url} title={name} />;
  return <span className="ph"><Icon kind={file.kind} /></span>;
}

/** Markdown in the dashboard theme, `.txt` to read, anything else as it is. Read-only. */
function Text({ file, url }: { file: ProjectFile; url: string }) {
  const [text, setText] = useState<string | null>(null);
  const [error, setError] = useState(file.size > MAX_TEXT ? "Too large to show here." : "");
  useEffect(() => {
    if (file.size > MAX_TEXT) return;
    let on = true;
    fetch(url).then((r) => { if (!r.ok) throw new Error("This file cannot be read."); return r.text(); }).then((t) => {
      if (!on) return;
      if (t.includes("\0")) setError("Not a text file."); else { setText(t); setError(""); }
    }, (e: Error) => { if (on) setError(e.message); });
    return () => { on = false; };
  }, [url]);
  if (error) return <p className="muted" data-testid="no-view">{error}</p>;
  if (text === null) return <p className="muted">Loading…</p>;
  if (file.kind === "markdown") return <Doc text={text.replace(/^\uFEFF?---\r?\n[\s\S]*?\r?\n---[ \t]*(\r?\n|$)/, "")} />;
  return file.kind === "text" ? <div className="reading">{text}</div> : <pre className="md-code src">{text}</pre>;
}
