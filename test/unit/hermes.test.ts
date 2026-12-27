import { afterEach, describe, expect, it } from "vitest";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { nanoAgents, resolveConfig } from "../../server/config.ts";
import { HERMES_POLL_MS, HERMES_STALE_MS, HermesStatus, PLUGIN_FILE, processAlive, readHermes, SplitStatus, STATE_FILE } from "../../server/hermes.ts";
import { FakeStatus } from "../../server/standing.ts";
import { tempHome } from "./helpers.ts";

const NOW = Date.parse("2026-12-27T07:00:00Z");
const cleanups: Array<() => void> = [];
afterEach(() => { while (cleanups.length) cleanups.pop()!(); });

function home() {
  const t = tempHome();
  cleanups.push(t.done);
  const put = (file: string, data: object) => { const f = join(t.home, file); mkdirSync(dirname(f), { recursive: true }); writeFileSync(f, JSON.stringify(data)); };
  return {
    dir: t.home,
    gateway: (over: object = {}) => put(STATE_FILE, { pid: 41, start_time: 7, gateway_state: "running", active_agents: 0, updated_at: new Date(NOW).toISOString(), platforms: { ghostly: { state: "connected" } }, ...over }),
    plugin: (over: object = {}) => put(PLUGIN_FILE, { pid: 41, working: 0, failures: 0, stopped: false, undelivered: false, gate: true, ...over }),
  };
}
const look = (dir: string, now = NOW, alive = true) => {
  const s = readHermes(dir, now, () => alive);
  return s.down ? "down" : s.blocked ? "blocked" : s.working ? "working" : "idle";
};

describe("Hermes status (0.5.2)", () => {
  it("is down without a live, fresh, connected gateway", () => {
    const h = home();
    expect(look(h.dir)).toBe("down");
    h.gateway();
    expect(look(h.dir)).toBe("idle");
    expect(look(h.dir, NOW, false)).toBe("down");
    expect(look(h.dir, NOW + HERMES_STALE_MS + 1)).toBe("down");
    h.gateway({ gateway_state: "stopped" }); expect(look(h.dir)).toBe("down");
    h.gateway({ platforms: { ghostly: { state: "disconnected" } } }); expect(look(h.dir)).toBe("down");
    h.gateway({ platforms: {} }); expect(look(h.dir)).toBe("down");
    h.gateway({ updated_at: "?" }); expect(look(h.dir)).toBe("down");
    writeFileSync(join(h.dir, STATE_FILE), "{half"); expect(look(h.dir)).toBe("down");
  });

  it("works by the plugin's count, or Hermes's own without the plugin's file", () => {
    const h = home();
    h.gateway({ active_agents: 1 }); expect(look(h.dir)).toBe("working");
    h.plugin(); expect(look(h.dir)).toBe("idle");
    h.plugin({ working: 2 }); expect(look(h.dir)).toBe("working");
    h.plugin({ working: 2, pid: 40 }); h.gateway(); expect(look(h.dir)).toBe("idle");
  });

  it("is blocked after two failed calls, one hopeless one, an undelivered message, or without its gate", () => {
    const h = home();
    h.gateway();
    h.plugin({ failures: 1 }); expect(look(h.dir)).toBe("idle");
    for (const bad of [{ failures: 2 }, { failures: 1, stopped: true }, { undelivered: true }, { gate: false }]) {
      h.plugin({ working: 1, ...bad }); expect(look(h.dir)).toBe("blocked");
    }
    h.gateway({ platforms: { ghostly: { state: "disconnected" } } });
    h.plugin({ gate: false }); expect(look(h.dir)).toBe("blocked");
    h.plugin({ failures: 5 }); expect(look(h.dir)).toBe("down");
  });

  it("tells a live process from a gone or reused id", () => {
    expect(processAlive(process.pid)).toBe(true);
    expect(processAlive(2 ** 22 + 1)).toBe(false);
    const stat = readFileSync("/proc/self/stat", "utf8");
    const start = Number(stat.slice(stat.lastIndexOf(")") + 2).split(" ")[19]);
    expect([processAlive(process.pid, start), processAlive(process.pid, start + 1)]).toEqual([true, false]);
  });

  it("polls only while a client is connected, and splits agents by where they run", () => {
    const h = home();
    h.gateway();
    let tick: (() => void) | null = null;
    const timers = { every: (fn: () => void, ms: number) => { expect(ms).toBe(HERMES_POLL_MS); tick = fn; return 1; }, cancel: () => { tick = null; } };
    const hermes = new HermesStatus([{ id: "alleniak", glyph: "al", chat: "c1" }, { id: "kaempferi", glyph: "ka", chat: "c2", hermes: h.dir }], { timers, now: () => NOW, alive: () => true });
    const nano = new FakeStatus();
    const split = new SplitStatus(nano, hermes);
    let changes = 0;
    split.on("change", () => changes++);
    expect(split.down("kaempferi")).toBe(false);
    split.watch(1);
    expect([changes, nano.watchers, split.down("kaempferi"), split.asleep("kaempferi")]).toEqual([1, 1, false, false]);
    h.plugin({ working: 1 }); tick!();
    expect([changes, split.working("kaempferi"), split.working("alleniak")]).toEqual([2, true, false]);
    tick!(); expect(changes).toBe(2);
    nano.set("alleniak", true); nano.set("kaempferi", true, "down");
    expect([changes, split.working("alleniak"), split.down("kaempferi")]).toEqual([4, true, false]);
    split.watch(-1);
    expect(tick).toBeNull();
  });

  it("is set by the agent's Hermes folder, which no NanoClaw agent has", () => {
    const make = (over: object) => resolveConfig({ allowedLogin: "x@example.com", ghostly: { bin: "g", home: "g", identities: [{ id: "work", profile: "work" }] }, standing: { identity: "work", agents: [{ id: "alleniak", glyph: "al", chat: "c1", group: "g1" }, { id: "kaempferi", glyph: "ka", chat: "c2", ...over }] } }, "/base").standing.agents;
    const agents = make({ hermes: ".hermes" });
    expect(agents[1].hermes).toBe("/base/.hermes");
    expect(nanoAgents(agents).map((a) => a.id)).toEqual(["alleniak"]);
    expect(() => make({ hermes: "" })).toThrow(/hermes/);
    expect(() => make({ hermes: "/h", group: "g" })).toThrow(/not both/);
  });
});
