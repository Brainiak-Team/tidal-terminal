import { useMemo, useState } from "react";
import { counts, lineDiff, stretches, type Line } from "../lib/diff.ts";

const SIGN = { same: "", add: "+", del: "−" } as const;
const SAID = { same: "", add: "Added: ", del: "Removed: " } as const;

function Row({ line }: { line: Line }) {
  return (
    <div className={`df-line ${line.kind}`}>
      <span className="df-sign" aria-hidden="true">{SIGN[line.kind]}</span>
      <span className="df-text">{line.kind !== "same" && <span className="sr">{SAID[line.kind]}</span>}{line.parts ? line.parts.map((p, i) => (p.hot ? <mark key={i}>{p.text}</mark> : p.text)) : line.text || " "}</span>
    </div>
  );
}

/** What changed between two versions of a file: the changed parts, a few lines around each, the rest folded. */
export function DiffView({ from, to }: { from: string; to: string }) {
  const diff = useMemo(() => lineDiff(from, to), [from, to]);
  const parts = useMemo(() => stretches(diff), [diff]);
  const { added, removed } = counts(diff);
  const [full, setFull] = useState(false);
  const [opened, setOpened] = useState<ReadonlySet<number>>(new Set());
  const folds = parts.some((p) => p.fold);
  if (!added && !removed) return <p className="muted df-none">Nothing in the text changed.</p>;
  return (
    <div className="df" data-testid="diff">
      <div className="df-top">
        <span className="df-count"><b className="add">+{added}</b> <b className="del">−{removed}</b> <span className="muted">{added + removed === 1 ? "line" : "lines"}</span></span>
        {folds && <button className="small" aria-pressed={full} onClick={() => { setFull((f) => !f); setOpened(new Set()); }} data-testid="diff-full">{full ? "Only the changes" : "Full document"}</button>}
      </div>
      <div className="df-body">
        {parts.map((p, i) => (p.fold && !full && !opened.has(i)
          ? <button key={i} className="df-fold" onClick={() => setOpened((s) => new Set(s).add(i))} data-testid="diff-fold">{p.lines.length} unchanged lines</button>
          : p.lines.map((l, k) => <Row key={`${i}.${k}`} line={l} />)))}
      </div>
    </div>
  );
}
