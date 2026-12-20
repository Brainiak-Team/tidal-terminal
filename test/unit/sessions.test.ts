import { describe, expect, it } from "vitest";
import { readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { isWorking, SessionReader } from "../../server/sessions.ts";
import { makeSession } from "../fixtures/sessions.ts";
import { tempHome } from "./helpers.ts";

const NOW = Date.parse("2026-12-19T16:00:00.000Z");

describe("NanoClaw session reader (0.4.0 P1 D8, D10, D12)", () => {
  it("finds session folders at any depth", () => {
    const t = tempHome();
    try {
      makeSession(t.home, "ag-1/sess-a").close();
      makeSession(t.home, "ag-2/sess-b").close();
      expect(new SessionReader(t.home).sessions()).toEqual(["ag-1/sess-a", "ag-2/sess-b"]);
      expect(new SessionReader(join(t.home, "missing")).sessions()).toEqual([]);
    } finally { t.done(); }
  });

  it("D12: working from claims, due messages, a tool in flight, or a 20 s heartbeat", () => {
    const t = tempHome();
    try {
      const s = makeSession(t.home, "s");
      const r = new SessionReader(t.home);
      s.inbound("old", { status: "completed" }); s.ack("old", "completed");
      s.heartbeat(NOW - 60_000);
      expect(isWorking(r.snapshot("s", NOW), NOW)).toBe(false);

      s.heartbeat(NOW - 15_000);
      expect(isWorking(r.snapshot("s", NOW), NOW)).toBe(true);
      s.heartbeat(NOW - 25_000);
      expect(isWorking(r.snapshot("s", NOW), NOW)).toBe(false);

      s.tool("Bash");
      expect(r.snapshot("s", NOW).tool).toBe("Bash");
      expect(isWorking(r.snapshot("s", NOW), NOW)).toBe(true);
      s.tool(null);

      s.inbound("later", { after: "2026-12-19T17:00:00.000Z" });
      s.inbound("context", { trigger: 0 });
      expect(r.snapshot("s", NOW)).toMatchObject({ due: 0, claimed: 0 });
      s.inbound("now");
      expect(r.snapshot("s", NOW)).toMatchObject({ due: 1 });
      s.ack("now", "processing");
      expect(r.snapshot("s", NOW)).toMatchObject({ due: 0, claimed: 1 });
      expect(isWorking(r.snapshot("s", NOW), NOW)).toBe(true);
      s.close();
    } finally { t.done(); }
  });

  it("D12 tail ends with the reply: a delivery after the last heartbeat turns the light off; a mid-turn send does not", () => {
    const t = tempHome();
    try {
      const s = makeSession(t.home, "s");
      const r = new SessionReader(t.home);
      s.inbound("m", { status: "completed" }); s.ack("m", "completed");
      // Mid-turn acknowledgment, then more model events: still working.
      s.reply("o1", "m", { at: new Date(NOW - 10_000).toISOString() });
      s.heartbeat(NOW - 5_000);
      expect(isWorking(r.snapshot("s", NOW), NOW)).toBe(true);
      // Final reply delivered after the last heartbeat: idle at once, not 20 s later.
      s.reply("o2", "m", { at: new Date(NOW - 4_000).toISOString() });
      expect(r.snapshot("s", NOW).lastDelivered).toBe(NOW - 4_000);
      expect(isWorking(r.snapshot("s", NOW), NOW)).toBe(false);
      s.close();
    } finally { t.done(); }
  });

  it("D9 blockage inputs: retries from the 2nd failure, undelivered since the last good delivery", () => {
    const t = tempHome();
    try {
      const s = makeSession(t.home, "s");
      const r = new SessionReader(t.home);
      s.inbound("a", { tries: 1 });
      s.inbound("b", { tries: 2 });
      expect(r.snapshot("s", NOW)).toMatchObject({ due: 2, retrying: 1 });
      s.reply("o1", "a", { at: "2026-12-19T15:01:00.000Z", status: "failed" });
      s.reply("o2", "a", { at: "2026-12-19T15:02:00.000Z" });
      expect(r.snapshot("s", NOW).undelivered).toBe(0);
      s.reply("o3", "b", { at: "2026-12-19T15:03:00.000Z", status: "failed" });
      expect(r.snapshot("s", NOW).undelivered).toBe(1);
      s.close();
    } finally { t.done(); }
  });

  it("D10: exchanges carry channel, arrival and first delivered reply", () => {
    const t = tempHome();
    try {
      const s = makeSession(t.home, "s");
      s.inbound("m1", { at: "2026-12-19T15:00:00.000Z", channel: "slack" });
      s.inbound("m2", { at: "2026-12-19T15:10:00.000Z", channel: "ghostly" });
      s.inbound("ctx", { at: "2026-12-19T15:11:00.000Z", trigger: 0 });
      s.inbound("sys", { at: "2026-12-19T15:12:00.000Z", kind: "system" });
      s.reply("r2", "m1", { at: "2026-12-19T15:00:30.000Z" });
      s.reply("r1", "m1", { at: "2026-12-19T15:00:20.000Z" });
      s.reply("r3", "m2", { at: "2026-12-19T15:10:09.000Z", status: "failed" });
      const ex = new SessionReader(t.home).exchanges("s", "2026-12-19T00:00:00.000Z");
      expect(ex.map((e) => [e.id, e.channel, e.repliedAt])).toEqual([
        ["m1", "slack", "2026-12-19T15:00:20.000Z"],
        ["m2", "ghostly", null],
      ]);
      s.close();
    } finally { t.done(); }
  });

  it("T12: read-only. Files unchanged, no content or secret columns in any query", () => {
    const t = tempHome();
    try {
      const s = makeSession(t.home, "s");
      s.inbound("m1"); s.reply("r1", "m1", { at: "2026-12-19T15:00:20.000Z" });
      s.close();
      const files = ["inbound.db", "outbound.db"].map((f) => join(t.home, "s", f));
      const before = files.map((f) => [statSync(f).mtimeMs, readFileSync(f).toString("hex")]);
      const r = new SessionReader(t.home);
      r.snapshot("s", NOW); r.exchanges("s", ""); expect(Object.keys(r.layout("s"))).toContain("inbound.db:messages_in");
      expect(files.map((f) => [statSync(f).mtimeMs, readFileSync(f).toString("hex")])).toEqual(before);
      const src = readFileSync(resolve(import.meta.dirname, "../../server/sessions.ts"), "utf8");
      expect(src).not.toMatch(/SELECT \*/i);
      expect(src).not.toMatch(/\bcontent\b\s*(,|FROM)|password|token|secret/i);
    } finally { t.done(); }
  });
});
