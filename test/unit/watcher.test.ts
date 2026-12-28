import { describe, expect, it } from "vitest";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ProjectStore } from "../../server/projects.ts";
import { ObsidianWatcher, type Timers } from "../../server/watcher.ts";
import { tempHome, until } from "./helpers.ts";

/** A fake clock: timers fire only when `advance` passes them. */
function fakeTimers() {
  let now = 0;
  const pending = new Map<number, { at: number; fn: () => void }>();
  let id = 0;
  const timers: Timers = {
    set: (fn, ms) => { pending.set(++id, { at: now + ms, fn }); return id; },
    clear: (h) => { pending.delete(h as number); },
  };
  const advance = (ms: number) => {
    now += ms;
    for (const [k, t] of [...pending]) if (t.at <= now) { pending.delete(k); t.fn(); }
  };
  return { timers, advance };
}

function setup() {
  const t = tempHome();
  const store = new ProjectStore(join(t.home, "Tidal Projects"));
  store.init();
  store.create("Demo");
  const clock = fakeTimers();
  const w = new ObsidianWatcher(store, { idleMs: 300_000, timers: clock.timers });
  return { store, w, clock, done: t.done };
}

const authors = (s: ProjectStore) => s.git(["log", "--format=%an|%s"]).trim().split("\n");

describe("Obsidian watcher (0.4.0 P1 D6)", () => {
  it("T5: commits as Obsidian after 5 quiet minutes; further edits restart the timer", () => {
    const { store, w, clock, done } = setup();
    try {
      writeFileSync(join(store.root, "Demo", "note.md"), "one");
      w.changed();
      clock.advance(240_000);
      writeFileSync(join(store.root, "Demo", "note.md"), "two");
      w.changed();
      clock.advance(240_000);
      expect(store.dirty()).toEqual(["Demo/note.md"]);
      clock.advance(60_000);
      expect(store.dirty()).toEqual([]);
      expect(authors(store)[0]).toBe("Obsidian|Obsidian edits (1 file)");
    } finally { done(); }
  });

  it("T5: server commits leave nothing for the timer; holds put a due commit off", async () => {
    const { store, w, clock, done } = setup();
    try {
      w.changed();
      store.create("Second");
      clock.advance(300_000);
      expect(authors(store)[0]).toBe("Tidal Terminal|New project: Second");
      writeFileSync(join(store.root, "Demo", "a.md"), "a");
      w.changed();
      await w.hold(() => {
        clock.advance(300_000);
        expect(store.dirty()).toEqual(["Demo/a.md"]);
      });
      expect(store.dirty()).toEqual([]);
    } finally { done(); }
  });

  it("1.0.0 item 4: commits one project's edits now; its parent's, its child's and others' wait for the timer", () => {
    const { store, w, clock, done } = setup();
    try {
      store.create("Child", { parent: "Demo" });
      store.create("Other");
      for (const p of ["Demo/[a].md", "Demo/Child/b.md", "Other/c.md"]) writeFileSync(join(store.root, p), "x");
      w.changed();
      expect(w.commitFor(["Demo"])).toEqual(["Demo/[a].md"]);
      expect(authors(store)[0]).toBe("Obsidian|Obsidian edits (1 file)");
      expect(store.dirty().sort()).toEqual(["Demo/Child/b.md", "Other/c.md"]);
      expect(w.commitFor(["Demo"])).toEqual([]);
      expect(w.commitFor(["Child"])).toEqual(["Demo/Child/b.md"]);
      clock.advance(300_000);
      expect(store.dirty()).toEqual([]);
    } finally { done(); }
  });

  it("1.0.0 item 3: a project made on disk is announced at once, not with the commit", () => {
    const { store, w, clock, done } = setup();
    let told = 0;
    w.onProjects = () => { told++; };
    try {
      w.start();
      writeFileSync(join(store.root, "Demo", "note.md"), "x");
      w.changed();
      clock.advance(500);
      expect(told).toBe(0);
      mkdirSync(join(store.root, "New"));
      writeFileSync(join(store.root, "New", "_project.md"), "---\nname: New\ncreated: 2026-12-27\n---\n");
      w.changed();
      clock.advance(500);
      expect([told, store.dirty().length]).toEqual([1, 2]);
    } finally { w.stop(); done(); }
  });

  it("sees real file changes through fs.watch", async () => {
    const t = tempHome();
    const store = new ProjectStore(join(t.home, "P"));
    store.init();
    const w = new ObsidianWatcher(store, { idleMs: 200 });
    try {
      w.start();
      await new Promise((r) => setTimeout(r, 100));
      writeFileSync(join(store.root, "x.md"), "x");
      await until(() => store.dirty().length === 0 && authors(store)[0].startsWith("Obsidian"), 5000, "Obsidian commit");
    } finally { w.stop(); t.done(); }
  });
});
