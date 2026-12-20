import { describe, expect, it } from "vitest";
import { appendFileSync, existsSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { takeNotes, withProjectNotes } from "../../addons/nanoclaw/project-notes.ts";
import { tempHome } from "./helpers.ts";

describe("agent-runner notes add-on (0.4.0 P2 D8)", () => {
  it("prefixes notes once, then passes prompts through; missing or torn files fail open", () => {
    const t = tempHome();
    try {
      const f = join(t.home, "notes.jsonl");
      expect(withProjectNotes("hi", f)).toBe("hi");
      writeFileSync(f, JSON.stringify({ at: 1, text: "Rejected: a" }) + "\n{torn\n" + JSON.stringify({ at: 2, text: "TT is Read-only" }) + "\n");
      expect(withProjectNotes("hi", f)).toBe("[Projects — Rejected: a · TT is Read-only (see /workspace/extra/projects/_access.md)]\n\nhi");
      expect(existsSync(f)).toBe(false);
      expect(readdirSync(t.home)).toEqual([]);
      expect(takeNotes(f)).toEqual([]);
    } finally { rmSync(t.home, { recursive: true, force: true }); }
  });

  it("a held note repeated across idle turns shows once", () => {
    const t = tempHome();
    try {
      const f = join(t.home, "notes.jsonl");
      const held = JSON.stringify({ at: 1, text: "Held: TT/a.md changed" }) + "\n";
      writeFileSync(f, held + held + JSON.stringify({ at: 2, text: "Rejected: b" }) + "\n" + held);
      expect(withProjectNotes("hi", f)).toBe("[Projects — Held: TT/a.md changed · Rejected: b (see /workspace/extra/projects/_access.md)]\n\nhi");
    } finally { rmSync(t.home, { recursive: true, force: true }); }
  });

  it("race: a note appended after the rename survives for the next prompt; a crash leftover is picked up", () => {
    const t = tempHome();
    try {
      const f = join(t.home, "notes.jsonl");
      writeFileSync(join(t.home, "notes.jsonl.taking-1-0-crash"), JSON.stringify({ at: 0, text: "old" }) + "\n");
      writeFileSync(f, JSON.stringify({ at: 1, text: "a" }) + "\n");
      expect(takeNotes(f)).toEqual(["old", "a"]);
      appendFileSync(f, JSON.stringify({ at: 2, text: "b" }) + "\n");
      expect(takeNotes(f)).toEqual(["b"]);
      expect(readdirSync(t.home)).toEqual([]);
    } finally { rmSync(t.home, { recursive: true, force: true }); }
  });
});
