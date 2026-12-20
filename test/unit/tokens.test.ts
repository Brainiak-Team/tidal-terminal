import { describe, expect, it } from "vitest";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { findGroupTranscripts, findTranscripts, readTranscripts, tokensBySeq } from "../../server/tokens.ts";
import { tempHome } from "./helpers.ts";

const user = (text: string) => JSON.stringify({ type: "user", message: { content: text } });
const turn = (id: string, u: Record<string, number>) => JSON.stringify({ type: "assistant", message: { id, usage: u } });

describe("Token reader (0.4.0 P1 D7, D10)", () => {
  it("T10: four-part sum per exchange, cache reads apart, streamed turns once", () => {
    const jsonl = [
      user('<message id="7" from="x">hi</message>'),
      turn("m1", { input_tokens: 10, cache_creation_input_tokens: 100, cache_read_input_tokens: 1000, output_tokens: 5 }),
      turn("m1", { input_tokens: 10, cache_creation_input_tokens: 100, cache_read_input_tokens: 1000, output_tokens: 5 }),
      JSON.stringify({ type: "user", message: { content: [{ type: "tool_result" }] } }),
      turn("m2", { input_tokens: 1, cache_read_input_tokens: 2000, output_tokens: 9 }),
      "not json",
      user("no message tag"),
      turn("m3", { input_tokens: 999 }),
      user('<message id="8" from="y">yo</message>'),
      turn("m4", { output_tokens: 3 }),
    ].join("\n");
    const t = tokensBySeq(jsonl);
    expect(t.get(7)).toEqual({ total: 1115 + 2010, cacheRead: 3000 });
    expect(t.get(8)).toEqual({ total: 3, cacheRead: 0 });
    expect(t.size).toBe(2);
  });

  it("D16: finds the transcript and its rotated copies by session id; reads without changing; keeps no text", () => {
    const t = tempHome();
    try {
      const dir = join(t.home, "projects", "-workspace-agent");
      mkdirSync(dir, { recursive: true });
      const f = join(dir, "abc.jsonl");
      writeFileSync(f, [user('<message id="1">secret words</message>'), turn("a", { output_tokens: 4 })].join("\n"));
      const rot = join(dir, "abc.jsonl.rotated-1");
      writeFileSync(rot, [user('<message id="1">x</message>'), turn("z", { output_tokens: 6 })].join("\n"));
      const before = readFileSync(f, "utf8");
      expect(findTranscripts(t.home, "abc")).toEqual([rot, f]);
      expect(findTranscripts(t.home, "nope")).toEqual([]);
      expect(findGroupTranscripts(t.home, "g1", "abc")).toEqual([rot, f]);
      const g = join(t.home, "g1", ".claude-shared", "projects", "-workspace-agent");
      mkdirSync(g, { recursive: true });
      writeFileSync(join(g, "abc.jsonl"), "");
      expect(findGroupTranscripts(t.home, "g1", "abc")).toEqual([join(g, "abc.jsonl")]);
      const got = readTranscripts([rot, f]);
      expect(got.get(1)).toEqual({ total: 10, cacheRead: 0 });
      expect(JSON.stringify([...got])).not.toContain("secret");
      expect(readFileSync(f, "utf8")).toBe(before);
      const src = readFileSync(resolve(import.meta.dirname, "../../server/tokens.ts"), "utf8");
      expect(src).not.toMatch(/writeFile|appendFile|password|secret/i);
    } finally { t.done(); }
  });
});
