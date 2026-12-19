import { readdirSync, readFileSync, statSync } from "node:fs";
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

/** The transcript `<id>.jsonl` under `root` (up to `depth` levels), or null. */
export function findTranscript(root: string, id: string, depth = 4): string | null {
  const name = `${id}.jsonl`;
  const walk = (dir: string, left: number): string | null => {
    let names: string[];
    try { names = readdirSync(dir); } catch { return null; }
    if (names.includes(name)) return join(dir, name);
    if (!left) return null;
    for (const n of names) {
      const p = join(dir, n);
      try { if (!statSync(p).isDirectory()) continue; } catch { continue; }
      const hit = walk(p, left - 1);
      if (hit) return hit;
    }
    return null;
  };
  return walk(root, depth);
}

export function readTranscript(file: string): Map<number, Tokens> {
  return tokensBySeq(readFileSync(file, "utf8"));
}
