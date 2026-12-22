import { createContext, useContext, type ReactNode } from "react";
import { inline } from "./markdown.tsx";

/**
 * A markdown document in the dashboard theme (PRD D33, base layer): tables as grids, callouts as panels, boxes that tick.
 * React elements only, never HTML. `base` is the file line the text starts at, so a tick names the line it changes.
 */
export type TickLine = (line: number, text: string, done: boolean) => void;
const Tick = createContext<TickLine | undefined>(undefined);

export function Doc({ text, base = 0, onTick }: { text: string; base?: number; onTick?: TickLine }) {
  return <Tick.Provider value={onTick}><div className="doc">{blocks(text.replace(/\r/g, "").split("\n"), base)}</div></Tick.Provider>;
}

/** Obsidian links read as their label: the page has no vault to open them in. */
const plain = (t: string) => t.replace(/!?\[\[([^\]|]*)(?:\\?\|([^\]]+))?\]\]/g, (_, target: string, label?: string) => label ?? target.replace(/^#\^?/, "")).replace(/\s\^[\w-]+$/, "");
/** A line may end in a block id (`^q1`): it is not shown, but it is where a decision's link lands. */
export const text = (t: string): ReactNode => {
  const id = /\s\^([\w-]+)$/.exec(t)?.[1];
  return id ? <span data-anchor={id}>{inline(plain(t))}</span> : inline(plain(t));
};
export const cells = (l: string) => l.trim().replace(/^\|/, "").replace(/(?<!\\)\|$/, "").split(/(?<!\\)\|/).map((c) => c.trim().replace(/\\\|/g, "|"));

const FENCE = /^\s*(```+|~~~+)/, HEAD = /^(#{1,6})\s+(.*?)\s*#*$/, ITEM = /^(\s*)(?:[-*+]|(\d{1,3})[.)])\s+(.*)$/, BOX = /^\[([ xX])\]\s+(.*?)\s*$/;
const RULE = /^\s*(-{3,}|\*{3,}|_{3,})\s*$/, ANCHOR = /^\s*\^([\w-]+)\s*$/, DIVIDER = /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/;

/** The rule the server reads fences by: the same character, at least as long, nothing after it. */
const closes = (l: string, open: string) => { const m = /^\s*(```+|~~~+)\s*$/.exec(l); return !!m && m[1].startsWith(open); };

function blocks(lines: string[], base: number): ReactNode[] {
  const out: ReactNode[] = [];
  const push = (n: (key: number) => ReactNode) => out.push(n(out.length));
  let i = 0;
  while (i < lines.length) {
    const l = lines[i];
    const fence = FENCE.exec(l);
    if (fence) {
      const from = ++i;
      while (i < lines.length && !closes(lines[i], fence[1])) i++;
      const code = lines.slice(from, i++).join("\n");
      push((k) => <pre key={k} className="md-code"><code>{code}</code></pre>);
      continue;
    }
    if (!l.trim()) { i++; continue; }
    const anchor = ANCHOR.exec(l);
    if (anchor) { push((k) => <i key={k} data-anchor={anchor[1]} />); i++; continue; }
    if (RULE.test(l)) { push((k) => <hr key={k} />); i++; continue; }
    const h = HEAD.exec(l);
    if (h) {
      const Tag = `h${Math.min(6, Math.max(3, h[1].length))}` as "h3";
      push((k) => <Tag key={k}>{text(h[2])}</Tag>); i++; continue;
    }
    if (/^\s*>/.test(l)) {
      const from = i;
      while (i < lines.length && /^\s*>/.test(lines[i])) i++;
      const inner = lines.slice(from, i).map((x) => x.replace(/^\s*>\s?/, ""));
      const call = /^\[!([\w-]+)\][+-]?\s*(.*)$/.exec(inner[0]);
      push((k) => call
        ? <section key={k} className="callout"><b>{call[2] ? text(call[2]) : call[1]}</b>{blocks(inner.slice(1), base + from + 1)}</section>
        : <blockquote key={k}>{blocks(inner, base + from)}</blockquote>);
      continue;
    }
    if (l.includes("|") && DIVIDER.test(lines[i + 1] ?? "") && lines[i + 1].includes("|")) {
      const head = cells(l);
      i += 2;
      const from = i;
      while (i < lines.length && lines[i].includes("|") && lines[i].trim()) i++;
      const rows = lines.slice(from, i).map(cells);
      push((k) => (
        <div key={k} className="doc-grid"><table>
          {head.some(Boolean) && <thead><tr>{head.map((c, n) => <th key={n}>{text(c)}</th>)}</tr></thead>}
          <tbody>{rows.map((r, n) => <tr key={n}>{r.map((c, x) => <td key={x}>{text(c)}</td>)}</tr>)}</tbody>
        </table></div>
      ));
      continue;
    }
    if (ITEM.test(l)) {
      const from = i;
      while (i < lines.length && (ITEM.test(lines[i]) || (/^\s+\S/.test(lines[i]) && !FENCE.test(lines[i])))) i++;
      push((k) => <ul key={k} className="doc-list">{items(lines.slice(from, i), base + from)}</ul>);
      continue;
    }
    const from = i++;
    while (i < lines.length && lines[i].trim() && !FENCE.test(lines[i]) && !HEAD.test(lines[i]) && !ITEM.test(lines[i]) && !/^\s*>/.test(lines[i]) && !ANCHOR.test(lines[i]) && !(lines[i].includes("|") && DIVIDER.test(lines[i + 1] ?? "") && lines[i + 1]?.includes("|"))) i++;
    const para = lines.slice(from, i).join(" ");
    push((k) => <p key={k}>{text(para)}</p>);
  }
  return out;
}

/** One flat list; depth is an indent, so a box keeps its file line whatever it is nested in. */
function items(lines: string[], base: number): ReactNode[] {
  const out: Array<{ depth: number; mark: string; body: string; raw: string; line: number }> = [];
  lines.forEach((l, n) => {
    const m = ITEM.exec(l);
    if (m) out.push({ depth: Math.min(4, Math.floor(m[1].replace(/\t/g, "  ").length / 2)), mark: m[2] ? `${m[2]}.` : "–", body: m[3], raw: m[3], line: base + n });
    else out[out.length - 1].body += ` ${l.trim()}`;
  });
  return out.map((it, k) => <Item key={k} {...it} />);
}

/** `raw` is the first line alone: the server checks a tick against that line, not against text that continues below it. */
function Item({ depth, mark, body, raw, line }: { depth: number; mark: string; body: string; raw: string; line: number }) {
  const onTick = useContext(Tick);
  const box = BOX.exec(body);
  const style = depth ? { marginLeft: depth * 18 } : undefined;
  if (!box) return <li style={style}><span className="mk" aria-hidden="true">{mark}</span><span>{text(body)}</span></li>;
  const done = box[1] !== " ";
  return (
    <li style={style} className={done ? "done" : ""}>
      <button role="checkbox" aria-checked={done} aria-label={plain(box[2])} disabled={!onTick || !BOX.test(raw)} className={`cb${done ? " on" : ""}`} onClick={() => onTick?.(line, BOX.exec(raw)![2], !done)} />
      <span>{text(box[2])}</span>
    </li>
  );
}
