import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

/**
 * Token reader (0.4.0 P1 D7, D10): per inbound message, the tokens of every model turn it triggered, read from the
 * agent's Claude transcript (JSON lines), read-only. A prompt names its messages as `<message id="SEQ" …>`; every
 * assistant turn after it, up to the next prompt, counts for the first message in it. Streamed turns repeat one
 * message id: each counts once. Only usage figures are read; message text is never kept.
 */

export interface Tokens {
  /** Fresh input + cache writes + cache reads + output, summed over the turns (D7). */
  total: number;
  /** Cache reads alone, its own column (D7). */
  cacheRead: number;
}

interface Usage { input_tokens?: number; cache_creation_input_tokens?: number; cache_read_input_tokens?: number; output_tokens?: number }
interface Entry { type?: string; message?: { id?: string; content?: unknown; usage?: Usage } }

const MESSAGE_ID = /<message id="(\d+)"/;

/** Tokens per inbound message seq, from one transcript's text. */
export function tokensBySeq(jsonl: string): Map<number, Tokens> {
  const out = new Map<number, Tokens>();
  let current: number | null = null;
  const turns = new Map<string, { seq: number; usage: Usage }>();
  for (const line of jsonl.split("\n")) {
    if (!line.trim()) continue;
    let e: Entry;
    try { e = JSON.parse(line) as Entry; } catch { continue; }
    if (e.type === "user" && typeof e.message?.content === "string") {
      const m = MESSAGE_ID.exec(e.message.content);
      current = m ? Number(m[1]) : null;
    } else if (e.type === "assistant" && current !== null && e.message?.usage) {
      turns.set(e.message.id ?? `${turns.size}`, { seq: current, usage: e.message.usage });
    }
  }
  for (const { seq, usage: u } of turns.values()) {
    const t = out.get(seq) ?? { total: 0, cacheRead: 0 };
    const read = u.cache_read_input_tokens ?? 0;
    t.total += (u.input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0) + read + (u.output_tokens ?? 0);
    t.cacheRead += read;
    out.set(seq, t);
  }
  return out;
}

/**
 * The transcript files of one Claude session under `root` (up to `depth` levels): `<id>.jsonl` and its rotated
 * copies `<id>.jsonl.rotated-*` (D16), oldest first. Empty when none is found.
 */
export function findTranscripts(root: string, id: string, depth = 6): string[] {
  const name = `${id}.jsonl`;
  const walk = (dir: string, left: number): string[] => {
    let names: string[];
    try { names = readdirSync(dir); } catch { return []; }
    const hits = names.filter((n) => n === name || n.startsWith(`${name}.rotated`)).sort((a, b) => (a === name ? 1 : b === name ? -1 : a.localeCompare(b)));
    if (hits.length) return hits.map((n) => join(dir, n));
    if (!left) return [];
    for (const n of names) {
      const p = join(dir, n);
      try { if (!statSync(p).isDirectory()) continue; } catch { continue; }
      const found = walk(p, left - 1);
      if (found.length) return found;
    }
    return [];
  };
  return walk(root, depth);
}

/** Tokens per seq over several transcript files; a seq seen in more than one file sums. */
export function readTranscripts(files: string[]): Map<number, Tokens> {
  const out = new Map<number, Tokens>();
  for (const f of files) {
    let text: string;
    try { text = readFileSync(f, "utf8"); } catch { continue; }
    for (const [seq, t] of tokensBySeq(text)) {
      const was = out.get(seq);
      out.set(seq, was ? { total: was.total + t.total, cacheRead: was.cacheRead + t.cacheRead } : t);
    }
  }
  return out;
}

/** Improvement A: looks only in the group's own Claude projects folder (<root>/<group>/.claude-shared/projects); walks the whole root only when that folder holds nothing (dev and test layouts). */
export function findGroupTranscripts(root: string, group: string, id: string): string[] {
  const scoped = join(root, group, ".claude-shared", "projects");
  const found = existsSync(scoped) ? findTranscripts(scoped, id, 2) : [];
  return found.length ? found : findTranscripts(root, id);
}
