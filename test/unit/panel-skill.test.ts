import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
import { parseSlot } from "../../server/panel.js";

test("every example in the panel skill draws, and all nine kinds are shown", () => {
  const md = readFileSync(new URL("../../addons/nanoclaw/skills/tidal-panel/SKILL.md", import.meta.url), "utf8");
  const kinds = [...md.matchAll(/```markdown\n([\s\S]*?)```/g)].map((m) => {
    const r = parseSlot(m[1]);
    if (!r.ok) throw new Error(`${r.error}\n${m[1]}`);
    return r.body.kind;
  });
  expect(new Set(kinds).size).toBe(9);
});
