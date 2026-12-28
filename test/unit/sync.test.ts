import { describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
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

  it("1.0.0 item 4: says whose copy is behind, while an agent works and after a failed sync", async () => {
    const t = tempHome();
    const store = new ProjectStore(join(t.home, "P"));
    store.init();
    store.create("TT", { body: "x" });
    const db = openDb(":memory:");
    const switches = new SwitchStore(db, () => store.list());
    const mirrors = new Mirrors(join(t.home, "m"), db, store, switches);
    const status = new FakeStatus();
    const d = new SyncDriver(mirrors, switches, status, () => ["regalis", "picta"], { timers: { every: () => 1, cancel: () => {} } });
    let told = 0;
    d.onBehind = () => { told++; };
    const edit = (text: string) => { writeFileSync(join(store.root, "TT", "b.md"), text); store.commitAll("b", OBSIDIAN_AUTHOR); };
    try {
      d.start();
      switches.add("TT", "regalis");
      switches.set("TT", "regalis", "direct");
      await tick();
      expect(d.behind()).toEqual({});
      status.set("regalis", true);
      await d.outsideCommit();
      expect(d.behind()).toEqual({}); // Working, but nothing new to give it.
      edit("one");
      await d.outsideCommit();
      expect([d.behind(), told]).toEqual([{ regalis: "working" }, 1]);
      status.set("regalis", false);
      await tick();
      expect([d.behind(), told]).toEqual([{}, 2]);
      const real = mirrors.outside.bind(mirrors);
      mirrors.outside = () => { throw new Error("disk full"); };
      edit("two");
      await d.outsideCommit();
      expect(d.behind()).toEqual({ regalis: "failed" });
      mirrors.outside = real;
      await d.outsideCommit();
      expect([d.behind(), readFileSync(join(mirrors.dir("regalis"), "TT/b.md"), "utf8")]).toEqual([{}, "two"]);
      d.stop();
    } finally { execFileSync("chmod", ["-R", "u+w", t.home]); rmSync(t.home, { recursive: true, force: true }); }
  });

  it("takes finished panel slots in while the agent works, and nothing else (0.5.2)", async () => {
    const t = tempHome();
    const store = new ProjectStore(join(t.home, "P"));
    store.init();
    store.create("TT", { body: "x" });
    const db = openDb(":memory:");
    const switches = new SwitchStore(db, () => store.list());
    const mirrors = new Mirrors(join(t.home, "m"), db, store, switches);
    const status = new FakeStatus();
    const locked = new Set<string>();
    mirrors.slotLocked = (_p, file) => locked.has(file);
    const d = new SyncDriver(mirrors, switches, status, () => ["regalis"], { timers: { every: () => 1, cancel: () => {} } });
    const inMirror = (p: string) => join(mirrors.dir("regalis"), "TT", p);
    const inRepo = (p: string) => { const f = join(store.root, "TT", p); return existsSync(f) ? readFileSync(f, "utf8") : null; };
    const put = (p: string, text: string, age = 5) => { writeFileSync(inMirror(p), text); const at = Date.now() / 1000 - age; utimesSync(inMirror(p), at, at); };
    try {
      d.start();
      switches.add("TT", "regalis");
      switches.set("TT", "regalis", "approval");
      await tick();
      mkdirSync(inMirror("panel"));
      put("panel/work.md", "one");
      await d.slots();
      expect(inRepo("panel/work.md")).toBeNull(); // Idle: not this pass's business.
      status.set("regalis", true);
      put("notes.md", "n");
      put("panel/fresh.md", "half", -60); // Just written, however slow the machine is.
      locked.add("held.md");
      put("panel/held.md", "h");
      await d.slots();
      expect([inRepo("panel/work.md"), inRepo("panel/fresh.md"), inRepo("panel/held.md"), inRepo("notes.md")]).toEqual(["one", null, null, null]);
      expect(store.git(["log", "-1", "--format=%an"]).trim()).toBe("regalis");
      const head = () => store.git(["rev-parse", "HEAD"]).trim();
      const at = head();
      await d.slots();
      expect(head()).toBe(at); // Nothing new, no commit.
      put("panel/work.md", "two");
      await d.slots();
      expect(inRepo("panel/work.md")).toBe("two");
      // Changed on both sides: left for the turn end, which raises the conflict once.
      writeFileSync(join(store.root, "TT/panel/work.md"), "his");
      store.commitAll("his", OBSIDIAN_AUTHOR);
      put("panel/work.md", "three");
      await d.slots();
      expect([inRepo("panel/work.md"), mirrors.items("regalis").length]).toEqual(["his", 0]);
      // A switch that tightened mid-turn: nothing more comes in.
      switches.set("TT", "regalis", "readonly");
      await d.slots();
      expect(inRepo("panel/fresh.md")).toBeNull();
      d.stop();
    } finally { execFileSync("chmod", ["-R", "u+w", t.home]); rmSync(t.home, { recursive: true, force: true }); }
  });
});
