/**
 * NanoClaw agent-runner add-on (0.4.0 P2 D8). Not part of the Tidal Terminal server: the host installs it in the
 * agent runner (host brief, P2 B7), where it runs before each prompt, the same way the plan-usage line is prefixed.
 *
 * Tidal Terminal appends one JSON line per note to `<mirror>/.tidal/notes.jsonl` (mounted at
 * `/workspace/extra/projects/.tidal/notes.jsonl`). This takes the notes and returns the prompt with a short prefix.
 * No notes, no file, or an unreadable file: the prompt goes through unchanged (fail open). Matches the host copy
 * (NanoClaw ff8d1871).
 */
import { readdirSync, readFileSync, renameSync, unlinkSync } from "node:fs";
import { basename, dirname, join } from "node:path";

export const NOTES_PATH = "/workspace/extra/projects/.tidal/notes.jsonl";

/**
 * Takes the notes without losing any: the file is renamed to a private name first, then read and deleted. A note
 * appended after the rename starts a fresh notes file for the next prompt. Several sessions of one agent share the
 * mirror, so the private name is unique; a private file left by a crash is picked up next time.
 */
export function takeNotes(file: string = NOTES_PATH): string[] {
  const dir = dirname(file);
  const prefix = `${basename(file)}.taking-`;
  try { renameSync(file, join(dir, `${prefix}${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`)); } catch { /* no notes file: leftovers only */ }
  let names: string[];
  try { names = readdirSync(dir).filter((n) => n.startsWith(prefix)).sort(); } catch { return []; }
  const out: string[] = [];
  for (const name of names) {
    const taken = join(dir, name);
    let raw: string;
    try { raw = readFileSync(taken, "utf8"); unlinkSync(taken); } catch { continue; /* another session took it first */ }
    for (const line of raw.split("\n")) {
      if (!line.trim()) continue;
      try { const n = JSON.parse(line) as { text?: unknown }; if (typeof n.text === "string") out.push(n.text); } catch { /* skip a torn line */ }
    }
  }
  return out;
}

export function withProjectNotes(prompt: string, file: string = NOTES_PATH): string {
  // A repeating note (P5 D5 held files) can pile up while the agent is idle: show each text once.
  const notes = [...new Set(takeNotes(file).map((n) => n.replace(/\s+/g, " ")))];
  if (!notes.length) return prompt;
  return `[Projects — ${notes.join(" · ")} (see /workspace/extra/projects/_access.md)]\n\n${prompt}`;
}
