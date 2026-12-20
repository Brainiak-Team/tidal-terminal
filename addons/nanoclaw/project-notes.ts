/**
 * NanoClaw agent-runner add-on (0.4.0 P2 D8). Not part of the Tidal Terminal server: the host installs it in the
 * agent runner (host brief, P2 B7), where it runs before each prompt, the same way the plan-usage line is prefixed.
 *
 * Tidal Terminal appends one JSON line per note to `<mirror>/.tidal/notes.jsonl` (mounted at
 * `/workspace/extra/projects/.tidal/notes.jsonl`). This takes the notes, empties the file, and returns the prompt with a
 * short prefix. No notes, no file, or an unreadable file: the prompt goes through unchanged (fail open).
 */
import { readFileSync, writeFileSync } from "node:fs";

export const NOTES_PATH = "/workspace/extra/projects/.tidal/notes.jsonl";

export function takeNotes(file: string = NOTES_PATH): string[] {
  let raw: string;
  try { raw = readFileSync(file, "utf8"); } catch { return []; }
  if (!raw.trim()) return [];
  try { writeFileSync(file, ""); } catch { return []; }
  const out: string[] = [];
  for (const line of raw.split("\n")) {
    if (!line.trim()) continue;
    try { const n = JSON.parse(line) as { text?: unknown }; if (typeof n.text === "string") out.push(n.text); } catch { /* skip a torn line */ }
  }
  return out;
}

export function withProjectNotes(prompt: string, file: string = NOTES_PATH): string {
  const notes = takeNotes(file);
  if (!notes.length) return prompt;
  return `[Projects — ${notes.map((n) => n.replace(/\s+/g, " ")).join(" · ")} (see /workspace/extra/projects/_access.md)]\n\n${prompt}`;
}
