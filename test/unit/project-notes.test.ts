import { describe, expect, it } from "vitest";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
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
      expect(readFileSync(f, "utf8")).toBe("");
      expect(takeNotes(f)).toEqual([]);
    } finally { rmSync(t.home, { recursive: true, force: true }); }
  });
});
