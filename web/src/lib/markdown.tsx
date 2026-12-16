import { Fragment, type ReactNode } from "react";

/**
 * The Markdown agents write in chat, rendered as React elements: never as HTML, so nothing in a message can run.
 * Blocks: paragraphs, fenced code, lists, quotes, headings (shown as a strong line). Inline: code, bold, italic,
 * strike, links (http and https only) and bare URLs.
 */
export function Markdown({ text }: { text: string }) {
  return <>{blocks(text)}</>;
}

const SAFE_URL = /^https?:\/\/[^\s<>"']+$/i;

function blocks(text: string): ReactNode[] {
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  const out: ReactNode[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    const fence = /^\s*```/.exec(line);
    if (fence) {
      const body: string[] = [];
      i++;
      while (i < lines.length && !/^\s*```/.test(lines[i])) body.push(lines[i++]);
      i++;
      out.push(<pre key={out.length} className="md-code"><code>{body.join("\n")}</code></pre>);
      continue;
    }
    if (!line.trim()) { i++; continue; }
    const heading = /^\s{0,3}#{1,6}\s+(.*)$/.exec(line);
    if (heading) { out.push(<p key={out.length} className="md-h">{inline(heading[1])}</p>); i++; continue; }
    if (/^\s*>/.test(line)) {
      const body: string[] = [];
      while (i < lines.length && /^\s*>/.test(lines[i])) body.push(lines[i++].replace(/^\s*>\s?/, ""));
      out.push(<blockquote key={out.length}>{blocks(body.join("\n"))}</blockquote>);
      continue;
    }
    const bullet = /^\s*([-*•])\s+/;
    const number = /^\s*(\d{1,3})[.)]\s+/;
    if (bullet.test(line) || number.test(line)) {
      const ordered = !bullet.test(line);
      const re = ordered ? number : bullet;
      const items: string[] = [];
      while (i < lines.length && re.test(lines[i])) {
        let item = lines[i++].replace(re, "");
        while (i < lines.length && /^\s{2,}\S/.test(lines[i]) && !bullet.test(lines[i]) && !number.test(lines[i])) item += "\n" + lines[i++].trim();
        items.push(item);
      }
      const children = items.map((t, k) => <li key={k}>{withBreaks(t)}</li>);
      out.push(ordered ? <ol key={out.length}>{children}</ol> : <ul key={out.length}>{children}</ul>);
      continue;
    }
    const para: string[] = [];
    while (i < lines.length && lines[i].trim() && !/^\s*(```|>|[-*•]\s|\d{1,3}[.)]\s|#{1,6}\s)/.test(lines[i])) para.push(lines[i++]);
    if (!para.length) para.push(lines[i++]);
    out.push(<p key={out.length}>{withBreaks(para.join("\n"))}</p>);
  }
  return out;
}

function withBreaks(text: string): ReactNode[] {
  return text.split("\n").map((l, k) => <Fragment key={k}>{k > 0 && <br />}{inline(l)}</Fragment>);
}

// Earliest match wins; code first so nothing inside backticks is read as emphasis.
const INLINE = /(`+)([^`]+?)\1|\*\*(.+?)\*\*|__(.+?)__|~~(.+?)~~|(?<![\w*])\*(?!\s)(.+?)(?<!\s)\*(?!\w)|(?<![\w_])_(?!\s)(.+?)(?<!\s)_(?!\w)|\[([^\]]+)\]\(([^)\s]+)\)|(https?:\/\/[^\s<>"')\]]+[^\s<>"')\].,;:!?])/;

export function inline(text: string): ReactNode[] {
  const out: ReactNode[] = [];
  let rest = text;
  while (rest) {
    const m = INLINE.exec(rest);
    if (!m) { out.push(rest); break; }
    if (m.index) out.push(rest.slice(0, m.index));
    const k = out.length;
    if (m[2] !== undefined) out.push(<code key={k}>{m[2]}</code>);
    else if (m[3] !== undefined || m[4] !== undefined) out.push(<strong key={k}>{inline(m[3] ?? m[4])}</strong>);
    else if (m[5] !== undefined) out.push(<s key={k}>{inline(m[5])}</s>);
    else if (m[6] !== undefined || m[7] !== undefined) out.push(<em key={k}>{inline(m[6] ?? m[7])}</em>);
    else if (m[8] !== undefined) out.push(SAFE_URL.test(m[9]) ? <a key={k} href={m[9]} target="_blank" rel="noopener noreferrer nofollow">{inline(m[8])}</a> : m[0]);
    else out.push(<a key={k} href={m[10]} target="_blank" rel="noopener noreferrer nofollow">{m[10]}</a>);
    rest = rest.slice(m.index + m[0].length);
  }
  return out;
}
