import { describe, expect, it, vi } from "vitest";
import { MountSetup, type MountControl } from "../../server/setup.ts";
import { FakeStatus } from "../../server/standing.ts";
import { openDb } from "../../server/state.ts";

function fake() {
  const mounted = new Set<string>(["picta"]);
  const calls: string[] = [];
  const control: MountControl = {
    has: async (a) => mounted.has(a),
    request: async (a, dir) => { calls.push(`request ${a} ${dir}`); },
    restart: async (a) => { calls.push(`restart ${a}`); },
  };
  return { mounted, calls, control };
}
const tick = () => new Promise((r) => setTimeout(r, 0));

describe("mount setup (0.4.0 P2 D12, D13)", () => {
  it("first add requests the mount; approval then restart at turn end; restart now mid-turn; already mounted is ready at once", async () => {
    const f = fake();
    const status = new FakeStatus();
    const s = new MountSetup(openDb(":memory:"), f.control, status, (a) => `/m/${a}`);
    status.set("regalis", true);
    expect(await s.ensure("regalis")).toBe("requested");
    expect(s.settingUp("regalis")).toBe(true);
    f.mounted.add("regalis");
    await s.advanceAll();
    expect(s.state("regalis")).toBe("restart");
    expect(f.calls).toEqual(["request regalis /m/regalis"]);
    status.set("regalis", false);
    await tick(); await tick();
    expect(s.state("regalis")).toBe("ready");
    expect(f.calls.at(-1)).toBe("restart regalis");
    expect(await s.ensure("regalis")).toBe("ready");
    expect(await s.ensure("picta")).toBe("ready");
    // Mid-turn, approved: "+" again offers restart now.
    status.set("lignorum", true);
    await s.ensure("lignorum");
    f.mounted.add("lignorum");
    expect(await s.ensure("lignorum")).toBe("restart");
    await s.restartNow("lignorum");
    expect(s.state("lignorum")).toBe("ready");
    expect(f.calls).toEqual(["request regalis /m/regalis", "restart regalis", "request lignorum /m/lignorum", "restart lignorum"]);
    await expect(s.restartNow("lignorum")).rejects.toThrow(/no restart/);
  });

  it("0.5.1: a failed request goes out again by itself, 1:25 after the failure, once at a time", async () => {
    const f = fake();
    let down = true, clock = 0;
    const ask = f.control.request;
    f.control.request = async (a, dir) => { await ask(a, dir); if (down) throw new Error("no"); };
    const s = new MountSetup(openDb(":memory:"), f.control, new FakeStatus(), (a) => `/m/${a}`, () => clock);
    s.wanted = () => ["regalis"];
    await expect(s.ensure("regalis")).rejects.toThrow("no");
    await s.advanceAll();
    expect(f.calls).toHaveLength(1);
    down = false;
    clock += 84_000;
    await s.advanceAll();
    expect(f.calls).toHaveLength(1);
    clock += 1_000;
    await Promise.all([s.advanceAll(), s.advanceAll()]);
    expect(f.calls).toHaveLength(2);
    expect(s.state("regalis")).toBe("requested");
    s.wanted = () => [];
  });

  it("0.5.1: the next request needs no other event: its own timer sends it", async () => {
    vi.useFakeTimers();
    try {
      const f = fake();
      const ask = f.control.request;
      f.control.request = async (a, dir) => { await ask(a, dir); if (f.calls.length < 3) throw new Error("no"); };
      const s = new MountSetup(openDb(":memory:"), f.control, new FakeStatus(), (a) => `/m/${a}`);
      s.wanted = () => ["regalis"];
      await expect(s.ensure("regalis")).rejects.toThrow("no");
      await vi.advanceTimersByTimeAsync(84_000);
      expect(f.calls).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(1_000);
      expect(f.calls).toHaveLength(2);
      await vi.advanceTimersByTimeAsync(85_000);
      expect(f.calls).toHaveLength(3);
      expect(s.state("regalis")).toBe("requested");
    } finally { vi.useRealTimers(); }
  });
});
