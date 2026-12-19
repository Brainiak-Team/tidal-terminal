import { describe, expect, it } from "vitest";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { findTranscript, readTranscript, tokensBySeq } from "../../server/tokens.ts";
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

  it("T11: finds the transcript by session id; reads it without changing it; keeps no text", () => {
    const t = tempHome();
    try {
      const dir = join(t.home, "projects", "-workspace-agent");
      mkdirSync(dir, { recursive: true });
      const f = join(dir, "abc.jsonl");
      writeFileSync(f, [user('<message id="1">secret words</message>'), turn("a", { output_tokens: 4 })].join("\n"));
      const before = readFileSync(f, "utf8");
      expect(findTranscript(t.home, "abc")).toBe(f);
      expect(findTranscript(t.home, "nope")).toBeNull();
      expect(JSON.stringify([...readTranscript(f)])).not.toContain("secret");
      expect(readFileSync(f, "utf8")).toBe(before);
      const src = readFileSync(resolve(import.meta.dirname, "../../server/tokens.ts"), "utf8");
      expect(src).not.toMatch(/writeFile|appendFile|password|secret/i);
    } finally { t.done(); }
  });
});
