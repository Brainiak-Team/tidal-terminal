import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { Metrics, renderNote, summarise } from "../../server/metrics.ts";
import { openDb } from "../../server/state.ts";
import { tempHome } from "./helpers.ts";

describe("metrics", () => {
  it("pairs each out with the next in of the same chat", () => {
    const m = new Metrics(openDb(":memory:"));
    const t0 = 1_000_000;
    m.log({ at: t0, channel: "tidal", identity: "a", kind: "out", exchange: "c1" });
    m.log({ at: t0 + 100, channel: "tidal", identity: "a", kind: "delivered", exchange: "c1" });
    m.log({ at: t0 + 500, channel: "tidal", identity: "a", kind: "out", exchange: "c2" });
    m.log({ at: t0 + 2000, channel: "tidal", identity: "a", kind: "in", exchange: "c1" });
    m.log({ at: t0 + 2500, channel: "tidal", identity: "a", kind: "in", exchange: "c1" }); // unprompted: no exchange
    m.log({ at: t0 + 3000, channel: "tidal", identity: "a", kind: "failed", exchange: "c2", ok: false });
    m.log({ at: t0 + 4000, channel: "tidal", identity: "a", kind: "daemon-down" });
    m.log({ at: t0 + 6500, channel: "tidal", identity: "a", kind: "in", exchange: "c2" });
    m.log({ at: t0, channel: "slack", identity: "a", kind: "out", exchange: "s" });
    const [slack, tidal] = m.summary(0, t0 + 10_000);
    expect(slack).toMatchObject({ channel: "slack", exchanges: 0, sent: 1 });
    expect(tidal).toMatchObject({ channel: "tidal", exchanges: 2, sent: 2, delivered: 1, failed: 1, reliability: 0.5, daemonDowns: 1, medianReplyMs: 6000, tokensPerExchange: null });
  });

  it("summarises nothing as nothing and renders a note", () => {
    expect(summarise([])).toEqual([]);
    expect(renderNote([], 0, 7 * 86400_000)).toContain("(no events)");
  });

  it("writes the weekly note to its folder", () => {
    const t = tempHome();
    try {
      const m = new Metrics(openDb(":memory:"));
      const now = Date.UTC(2026, 11, 15);
      m.log({ at: now - 1000, channel: "tidal", identity: "a", kind: "out", exchange: "c" });
      m.log({ at: now - 400, channel: "tidal", identity: "a", kind: "in", exchange: "c" });
      const file = m.writeWeeklyNote(t.home, now);
      expect(file).toMatch(/week to 2026-12-15\.md$/);
      expect(readFileSync(file, "utf8")).toContain("| tidal | 1 | 1 · 0 · 1 | — | — | 0.6 s · 0.6 s | 0 · — | 0 | — |");
    } finally { t.done(); }
  });
});
