import { describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Mirrors } from "../../server/mirrors.ts";
import { OBSIDIAN_AUTHOR, ProjectStore } from "../../server/projects.ts";
import { FakeStatus } from "../../server/standing.ts";
import { openDb } from "../../server/state.ts";
import { SwitchStore } from "../../server/switches.ts";
import { SyncDriver } from "../../server/sync.ts";
import { tempHome } from "./helpers.ts";

const tick = () => new Promise((r) => setTimeout(r, 0));

describe("sync driver (0.4.0 P2 D3, D6, D15)", () => {
  it("turn end syncs; idle copy-out on outside commits; a flip locks a working agent at once; sweep catches stray edits", async () => {
    const t = tempHome();
    const store = new ProjectStore(join(t.home, "P"), () => new Date("2026-12-19T15:00:00Z"));
    store.init();
    store.create("TT", { body: "x" });
    const db = openDb(":memory:");
    const switches = new SwitchStore(db, () => store.list());
    const mirrors = new Mirrors(join(t.home, "m"), db, store, switches);
    const status = new FakeStatus();
    let sweeps: (() => void) | null = null;
    const d = new SyncDriver(mirrors, switches, status, () => ["regalis", "picta"], { timers: { every: (fn) => { sweeps = fn; return 1; }, cancel: () => { sweeps = null; } } });
    const f = (a: string, p: string) => join(mirrors.dir(a), "TT", p);
    try {
      d.start();
      expect(status.watchers).toBe(1);
      switches.add("TT", "regalis");
      switches.set("TT", "regalis", "direct");
      await tick();
      expect(readFileSync(f("regalis", "_project.md"), "utf8")).toContain("x");
      expect(existsSync(mirrors.dir("picta"))).toBe(false);
      // A turn: edits during work, sync when the light goes off.
      status.set("regalis", true);
      writeFileSync(f("regalis", "a.md"), "a\n");
      status.set("regalis", false);
      await tick();
      expect(store.git(["log", "-1", "--format=%an"]).trim()).toBe("regalis");
      // Outside commit while idle: copies out at once.
      writeFileSync(join(store.root, "TT", "b.md"), "b\n");
      store.commitAll("b", OBSIDIAN_AUTHOR);
      await d.outsideCommit();
      expect(readFileSync(f("regalis", "b.md"), "utf8")).toBe("b\n");
      // Working + flip to Read-only: locked now.
      status.set("regalis", true);
      switches.set("TT", "regalis", "readonly");
      expect(() => writeFileSync(f("regalis", "a.md"), "no")).toThrow(/EACCES/);
      status.set("regalis", false);
      await tick();
      // D15 sweep: a stray idle edit is reset.
      execFileSync("chmod", ["u+w", f("regalis", "a.md")]);
      writeFileSync(f("regalis", "a.md"), "stray\n");
      sweeps!();
      await tick();
      expect(readFileSync(f("regalis", "a.md"), "utf8")).toBe("a\n");
      d.stop();
      expect(status.watchers).toBe(0);
      expect(sweeps).toBeNull();
    } finally { execFileSync("chmod", ["-R", "u+w", t.home]); rmSync(t.home, { recursive: true, force: true }); }
  });
});
