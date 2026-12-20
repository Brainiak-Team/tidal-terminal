import { describe, expect, it } from "vitest";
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
});
