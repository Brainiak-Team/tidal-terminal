import { describe, expect, it } from "vitest";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import Database from "better-sqlite3";
import { collectExchanges, nanoSection } from "../../server/nanometrics.ts";
import { Metrics } from "../../server/metrics.ts";
import { openDb } from "../../server/state.ts";
import { open } from "../../server/sessions.ts";
import { makeSession } from "../fixtures/sessions.ts";
import { tempHome } from "./helpers.ts";

const user = (seq: number) => JSON.stringify({ type: "user", message: { content: `<message id="${seq}" from="x">t</message>` } });
const turn = (id: string, u: Record<string, number>) => JSON.stringify({ type: "assistant", message: { id, usage: u } });
const agents = [{ id: "alleniak", glyph: "al", chat: "c1", group: "ag-1" }, { id: "regalis", glyph: "re", chat: "c2", group: "ag-2" }];
const FROM = Date.parse("2026-12-14T00:00:00.000Z"), TO = Date.parse("2026-12-21T00:00:00.000Z");

function fixture(home: string) {
  const a = makeSession(home, "sessions/ag-1/sess-a");
  a.inbound("m1", { at: "2026-12-18T10:00:00.000Z", channel: "slack" });        // seq 1
  a.inbound("m2", { at: "2026-12-19T10:00:00.000Z", channel: "ghostly" });      // seq 2
  a.inbound("old", { at: "2026-12-01T10:00:00.000Z", channel: "slack" });       // seq 3, outside the week
  a.reply("r1", "m1", { at: "2026-12-18T10:00:30.000Z" });
  a.continuation("claude-1");
  a.close();
  const b = makeSession(home, "sessions/ag-2/sess-b");
  b.inbound("n1", { at: "2026-12-19T11:00:00.000Z", channel: "slack" });
  b.close();
  const tdir = join(home, "claude", "ag-1", "projects", "-workspace-agent");
  mkdirSync(tdir, { recursive: true });
  writeFileSync(join(tdir, "claude-1.jsonl"), [
    user(1), turn("x1", { input_tokens: 10, cache_creation_input_tokens: 20, cache_read_input_tokens: 300, output_tokens: 4 }),
    user(2), turn("x2", { input_tokens: 1, cache_read_input_tokens: 100, output_tokens: 1 }),
  ].join("\n"));
}

describe("NanoClaw metrics (0.4.0 P1 D7, D10, D11)", () => {
  it("collects every channel and agent in the period, tokens by seq", () => {
    const t = tempHome();
    try {
      fixture(t.home);
      const ex = collectExchanges(agents, join(t.home, "sessions"), join(t.home, "claude"), FROM, TO);
      expect(ex.map((e) => [e.agent, e.channel, e.tokens?.total ?? null])).toEqual([
        ["alleniak", "slack", 334], ["alleniak", "ghostly", 102], ["regalis", "slack", null],
      ]);
    } finally { t.done(); }
  });

  it("T11: weekly note lists every channel; tokens with cache reads apart; usage per day by channel and agent", () => {
    const t = tempHome();
    try {
      fixture(t.home);
      const db = openDb(join(t.home, "tidal.db"));
      const file = new Metrics(db).writeWeeklyNote(join(t.home, "notes"), TO, null, nanoSection(agents, join(t.home, "sessions"), join(t.home, "claude")));
      const note = readFileSync(file, "utf8");
      expect(note).toContain("| ghostly | alleniak | 1 | 0 | 102 | 100 | — · — |");
      expect(note).toContain("| slack | alleniak | 1 | 1 | 334 | 300 | 30.0 s · 30.0 s |");
      expect(note).toContain("| slack | regalis | 1 | 0 | — | — | — · — |");
      expect(note).toContain("| 2026-12-18 | slack | alleniak | 1 |");
      expect(note).toContain("| 2026-12-19 | ghostly | alleniak | 1 |");
      expect(note).toContain("| 2026-12-19 | slack | regalis | 1 |");
      expect(note).not.toContain("2026-12-01");
      db.close();
    } finally { t.done(); }
  });

  it("T12: databases open read-only; a write attempt fails", () => {
    const t = tempHome();
    try {
      makeSession(t.home, "s").close();
      const db = open(join(t.home, "s", "inbound.db"));
      expect(() => db.prepare("INSERT INTO delivered (message_out_id, delivered_at) VALUES ('x', 'y')").run()).toThrow();
      db.close();
      const raw = new Database(join(t.home, "s", "inbound.db"), { readonly: true });
      expect((raw.prepare("SELECT COUNT(*) AS n FROM delivered").get() as { n: number }).n).toBe(0);
      raw.close();
    } finally { t.done(); }
  });
});
