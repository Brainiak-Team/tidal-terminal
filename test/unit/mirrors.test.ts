import { describe, expect, it } from "vitest";
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { Mirrors } from "../../server/mirrors.ts";
import { ProjectStore, OBSIDIAN_AUTHOR } from "../../server/projects.ts";
import { openDb } from "../../server/state.ts";
import { SwitchStore } from "../../server/switches.ts";
import { tempHome } from "./helpers.ts";

function setup() {
  const t = tempHome();
  const store = new ProjectStore(join(t.home, "Tidal Projects"), () => new Date("2026-12-19T15:00:00Z"));
  store.init();
  store.create("TT", { body: "Overview." });
  store.create("U", { parent: "TT" });
  writeFileSync(join(store.root, "TT", "plan.md"), "v1\n");
  store.commitAll("plan", OBSIDIAN_AUTHOR);
  const db = openDb(":memory:");
  const switches = new SwitchStore(db, () => store.list());
  const mirrors = new Mirrors(join(t.home, "mirrors"), db, store, switches);
  const notes: string[] = [];
  mirrors.onNote = (_a, text) => notes.push(text);
  const m = (agent: string, ...p: string[]) => join(mirrors.dir(agent), ...p);
  const log = () => store.git(["log", "--format=%an|%s"]).trim().split("\n");
  const outsideEdit = (path: string, text: string) => { writeFileSync(join(store.root, path), text); store.commitAll("outside", OBSIDIAN_AUTHOR); };
  return { t, store, switches, mirrors, notes, m, log, outsideEdit, done: () => { execFileSync("chmod", ["-R", "u+w", t.home]); rmSync(t.home, { recursive: true, force: true, maxRetries: 2 }); } };
}

/** Lets the test (same user as the server) write a locked file, as a slipped-through edit would. */
function force(path: string, text: string) {
  try { writeFileSync(path, text); } catch { chmodSync(path, 0o644); writeFileSync(path, text); }
}

describe("mirrors (0.4.0 P2 B2–B3)", () => {
  it("T1 (mirror): switched on, the project and its update copy into the mirror at the next sync", () => {
    const s = setup();
    try {
      s.switches.add("TT", "regalis");
      s.mirrors.outside("regalis");
      expect(readFileSync(s.m("regalis", "TT", "plan.md"), "utf8")).toBe("v1\n");
      expect(existsSync(s.m("regalis", "TT", "U", "_project.md"))).toBe(true);
      expect(existsSync(s.m("regalis", ".gitignore"))).toBe(false);
    } finally { s.done(); }
  });

  it("T3: Direct = one commit per turn under the agent's name; idle copy-out leaves unsynced edits alone", () => {
    const s = setup();
    try {
      s.switches.add("TT", "alleniak");
      s.switches.set("TT", "alleniak", "direct");
      s.mirrors.outside("alleniak");
      writeFileSync(s.m("alleniak", "TT", "plan.md"), "v2\n");
      writeFileSync(s.m("alleniak", "TT", "U", "notes.md"), "new\n");
      // Mid-turn, an outside change to another file is not copied (the driver only calls turnEnd/outside when idle).
      const r = s.mirrors.turnEnd("alleniak");
      expect(r.committed).toEqual(["TT/plan.md", "TT/U/notes.md"]);
      expect(s.log()[0]).toBe("alleniak|alleniak: 2 files");
      expect(readFileSync(join(s.store.root, "TT", "plan.md"), "utf8")).toBe("v2\n");
      expect(s.mirrors.turnEnd("alleniak").committed).toEqual([]);
      s.outsideEdit("TT/_project.md", "---\nname: \"TT\"\ncreated: 2026-12-19\n---\nEdited.\n");
      expect(s.mirrors.outside("alleniak").copiedOut).toEqual(["TT/_project.md"]);
      expect(readFileSync(s.m("alleniak", "TT", "_project.md"), "utf8")).toContain("Edited.");
    } finally { s.done(); }
  });

  it("T4: ignored files never sync in; a project .gitignore edit always waits for review, Direct included (D19)", () => {
    const s = setup();
    try {
      s.switches.add("TT", "picta");
      s.switches.set("TT", "picta", "direct");
      s.mirrors.outside("picta");
      mkdirSync(s.m("picta", "TT", "node_modules"));
      writeFileSync(s.m("picta", "TT", "node_modules", "x.js"), "x");
      writeFileSync(s.m("picta", "TT", ".DS_Store"), "x");
      writeFileSync(s.m("picta", "TT", ".gitignore"), "*.log\n");
      writeFileSync(s.m("picta", "TT", "run.log"), "x");
      const r = s.mirrors.turnEnd("picta");
      // The new rule is not in the repo yet, so run.log is an ordinary new file.
      expect(r.committed).toEqual(["TT/run.log"]);
      expect(r.queued).toHaveLength(1);
      expect(s.mirrors.items("picta")[0]).toMatchObject({ kind: "approval", reason: "ignore-file", project: "TT" });
      expect(s.mirrors.items("picta")[0].files.map((f) => f.path)).toEqual(["TT/.gitignore"]);
      expect(existsSync(join(s.store.root, "TT", ".gitignore"))).toBe(false);
      expect(existsSync(s.m("picta", "TT", "node_modules", "x.js"))).toBe(true);
      expect(s.mirrors.turnEnd("picta").queued).toEqual([]);
      s.switches.set("TT", "picta", "approval");
      writeFileSync(s.m("picta", "TT", ".gitignore"), "");
      s.mirrors.turnEnd("picta");
      expect(s.mirrors.items("picta").at(-1)!.files.map((f) => f.path)).toEqual(["TT/.gitignore"]);
    } finally { s.done(); }
  });

  it("T5: Approval = a queue item; edits stay and build up; rejection restores the files and sends a note", () => {
    const s = setup();
    try {
      s.switches.add("TT", "regalis");
      s.mirrors.outside("regalis");
      writeFileSync(s.m("regalis", "TT", "plan.md"), "v2\n");
      const r = s.mirrors.turnEnd("regalis");
      expect(r.committed).toEqual([]);
      expect(r.queued).toHaveLength(1);
      expect(s.mirrors.items("regalis")[0]).toMatchObject({ project: "TT", kind: "approval", reason: "approval", status: "open" });
      expect(readFileSync(s.m("regalis", "TT", "plan.md"), "utf8")).toBe("v2\n");
      expect(s.mirrors.turnEnd("regalis").queued).toEqual([]);
      writeFileSync(s.m("regalis", "TT", "plan.md"), "v3\n");
      expect(s.mirrors.turnEnd("regalis").queued).toHaveLength(1);
      // An outside change to the pending file becomes a conflict, not a copy.
      s.outsideEdit("TT/plan.md", "theirs\n");
      const o = s.mirrors.outside("regalis");
      expect(o.copiedOut).toEqual([]);
      expect(s.mirrors.items("regalis").at(-1)).toMatchObject({ kind: "conflict", reason: "outside" });
      s.mirrors.reject(1);
      s.mirrors.reject(2);
      s.mirrors.turnEnd("regalis");
      expect(readFileSync(s.m("regalis", "TT", "plan.md"), "utf8")).toBe("theirs\n");
      expect(s.notes.find((n) => n.startsWith("Rejected"))).toMatch(/^Rejected: .*TT\/plan.md/);
      expect(s.notes.at(-1)).toMatch(/^Held: TT\/plan.md/);
    } finally { s.done(); }
  });

  it("P5 T1–T4: approve chosen files under the agent's name, the rest stay open until rejected with a reason; moved files become conflicts", () => {
    const s = setup();
    try {
      s.switches.add("TT", "regalis");
      s.mirrors.outside("regalis");
      writeFileSync(s.m("regalis", "TT", "plan.md"), "v2\n");
      writeFileSync(s.m("regalis", "TT", "new.md"), "n\n");
      s.mirrors.turnEnd("regalis");
      const id = s.mirrors.items("regalis")[0].id;
      expect(s.mirrors.approve(id, ["TT/new.md"])).toEqual(["TT/new.md"]);
      expect(s.log()[0]).toBe("regalis|regalis: TT/new.md");
      expect(s.mirrors.items("regalis").map((i) => [i.status, i.files.map((f) => f.path)])).toEqual([["open", ["TT/plan.md"]], ["approved", ["TT/new.md"]]]);
      s.mirrors.turnEnd("regalis");
      expect(readFileSync(s.m("regalis", "TT", "plan.md"), "utf8")).toBe("v2\n"); // still the agent's version, still waiting
      expect(s.mirrors.items("regalis").filter((i) => i.status === "open").map((i) => i.id)).toEqual([id]);
      expect(() => s.mirrors.approve(id, [])).toThrow(/at least one/);
      s.mirrors.reject(id, "not the plan");
      s.mirrors.turnEnd("regalis");
      expect(readFileSync(s.m("regalis", "TT", "plan.md"), "utf8")).toBe("v1\n");
      expect(s.notes.at(-1)).toMatch(/Reason: not the plan$/);
      expect(() => s.mirrors.approve(id)).toThrow(/not open/);
      writeFileSync(s.m("regalis", "TT", "plan.md"), "mine\n");
      s.mirrors.turnEnd("regalis");
      writeFileSync(join(s.store.root, "TT", "plan.md"), "theirs\n");
      const next = s.mirrors.items("regalis").at(-1)!.id;
      expect(s.mirrors.approve(next)).toEqual([]);
      const c = s.mirrors.items("regalis").at(-1)!;
      expect(c).toMatchObject({ kind: "conflict", status: "open" });
      const m = s.mirrors.merge(c.id, "TT/plan.md");
      expect(m).toMatchObject({ base: "v1\n", mine: "mine\n", theirs: "theirs\n", theirsBy: null, chunks: [{ spot: true, base: "v1\n", mine: "mine\n", theirs: "theirs\n" }] });
      // 1.0.0 item 2: no markers saved, and an edit made while he was deciding is never overwritten.
      expect(() => s.mirrors.resolve(c.id, "TT/plan.md", Buffer.from("<<<<<<< regalis\nmine\n=======\ntheirs\n>>>>>>> project\n"), m.theirsBlob)).toThrow(/conflict markers/);
      writeFileSync(join(s.store.root, "TT", "plan.md"), "theirs, later\n");
      expect(() => s.mirrors.resolve(c.id, "TT/plan.md", Buffer.from("result\n"), m.theirsBlob)).toThrow(/changed while you were deciding/);
      s.mirrors.resolve(c.id, "TT/plan.md", Buffer.from("result\n"), s.mirrors.merge(c.id, "TT/plan.md").theirsBlob);
      expect(s.log()[0]).toBe("Mainiak|Resolve conflict: TT/plan.md");
      s.mirrors.outside("regalis");
      expect(readFileSync(s.m("regalis", "TT", "plan.md"), "utf8")).toBe("result\n");
    } finally { s.done(); }
  });

  it("T6: Read-only = files locked (write fails with a permission error); turn-end reset is the backstop", () => {
    const s = setup();
    try {
      s.switches.add("TT", "lignorum");
      s.switches.set("TT", "lignorum", "readonly");
      s.mirrors.outside("lignorum");
      const file = s.m("lignorum", "TT", "plan.md");
      expect(() => writeFileSync(file, "nope")).toThrow(/EACCES/);
      expect(() => writeFileSync(s.m("lignorum", "TT", "new.md"), "nope")).toThrow(/EACCES/);
      s.switches.clearTightened("lignorum", "TT");
      force(file, "slipped\n");
      const r = s.mirrors.turnEnd("lignorum");
      expect(r.reset).toEqual(["TT/plan.md"]);
      expect(readFileSync(file, "utf8")).toBe("v1\n");
      expect(s.notes.at(-1)).toMatch(/Read-only/);
      expect(statSync(file).mode & 0o222).toBe(0);
    } finally { s.done(); }
  });

  it("T7/T8: tightening with unsynced edits queues them; Off locks at the flip and clears the copy at turn end", () => {
    const s = setup();
    try {
      s.switches.add("TT", "crispatus");
      s.switches.set("TT", "crispatus", "direct");
      s.mirrors.outside("crispatus");
      writeFileSync(s.m("crispatus", "TT", "plan.md"), "before flip\n");
      s.switches.set("TT", "crispatus", "off");
      s.mirrors.lockNow("crispatus");
      expect(() => writeFileSync(s.m("crispatus", "TT", "plan.md"), "after")).toThrow(/EACCES/);
      const r = s.mirrors.turnEnd("crispatus");
      expect(r.committed).toEqual([]);
      expect(s.mirrors.items("crispatus")[0]).toMatchObject({ kind: "approval", reason: "tightened", project: "TT" });
      expect(r.cleared.sort()).toEqual(["TT", "U"]);
      expect(existsSync(s.m("crispatus", "TT"))).toBe(false);
      expect(s.switches.tightened("crispatus")).toEqual([]);
      // Loosening applies at the next sync.
      s.switches.set("TT", "crispatus", "direct");
      s.mirrors.outside("crispatus");
      writeFileSync(s.m("crispatus", "TT", "plan.md"), "after loosen\n");
      expect(s.mirrors.turnEnd("crispatus").committed).toEqual(["TT/plan.md"]);
    } finally { s.done(); }
  });

  it("a project folder deleted outside the app is cleared from the mirror at the next turn end (host result §3)", () => {
    const s = setup();
    try {
      s.switches.add("TT", "regalis");
      s.mirrors.outside("regalis");
      expect(existsSync(s.m("regalis", "TT", "U", "_project.md"))).toBe(true);
      writeFileSync(s.m("regalis", "mine.md"), "scratch\n");
      rmSync(join(s.store.root, "TT"), { recursive: true, force: true });
      s.store.commitAll("Obsidian edits", OBSIDIAN_AUTHOR);
      s.mirrors.turnEnd("regalis");
      expect(existsSync(s.m("regalis", "TT"))).toBe(false);
      expect(readFileSync(s.m("regalis", "mine.md"), "utf8")).toBe("scratch\n");
    } finally { s.done(); }
  });

  it("T10 (mirror): remove clears the copy after queuing edits; repo untouched; re-add restores a fresh copy", () => {
    const s = setup();
    try {
      s.switches.add("TT", "regalis");
      s.mirrors.outside("regalis");
      writeFileSync(s.m("regalis", "TT", "U", "draft.md"), "d\n");
      const head = s.store.head();
      s.switches.remove("TT", "regalis");
      const r = s.mirrors.turnEnd("regalis");
      expect(r.queued).toHaveLength(1);
      expect(r.cleared.sort()).toEqual(["TT", "U"]);
      expect(existsSync(s.m("regalis", "TT"))).toBe(false);
      expect(s.store.head()).toBe(head);
      s.switches.add("TT", "regalis");
      s.mirrors.outside("regalis");
      expect(readFileSync(s.m("regalis", "TT", "plan.md"), "utf8")).toBe("v1\n");
    } finally { s.done(); }
  });

  it("a Direct edit to a file the repo changed meanwhile becomes a conflict, not a commit", () => {
    const s = setup();
    try {
      s.switches.add("TT", "alleniak");
      s.switches.set("TT", "alleniak", "direct");
      s.mirrors.outside("alleniak");
      writeFileSync(s.m("alleniak", "TT", "plan.md"), "mine\n");
      s.outsideEdit("TT/plan.md", "theirs\n");
      const r = s.mirrors.turnEnd("alleniak");
      expect(r.committed).toEqual([]);
      expect(s.mirrors.items("alleniak")[0]).toMatchObject({ kind: "conflict" });
      expect(readFileSync(s.m("alleniak", "TT", "plan.md"), "utf8")).toBe("mine\n");
    } finally { s.done(); }
  });

  it("a Direct conflict on an uncommitted outside edit opens on the conflict screen straight away (0.4.0 host fix)", () => {
    const s = setup();
    try {
      s.switches.add("TT", "alleniak");
      s.switches.set("TT", "alleniak", "direct");
      s.mirrors.outside("alleniak");
      writeFileSync(s.m("alleniak", "TT", "plan.md"), "mine\n");
      // Obsidian saved the file but its batch commit has not run yet.
      writeFileSync(join(s.store.root, "TT/plan.md"), "theirs\n");
      s.mirrors.turnEnd("alleniak");
      const c = s.mirrors.items("alleniak")[0];
      expect(c).toMatchObject({ kind: "conflict" });
      expect(s.mirrors.merge(c.id, "TT/plan.md")).toMatchObject({ mine: "mine\n", theirs: "theirs\n" });
    } finally { s.done(); }
  });

  it("D8: _access.md lists held projects read-only; notes land in .tidal/notes.jsonl and never sync in", () => {
    const s = setup();
    try {
      s.switches.add("TT", "regalis");
      s.switches.set("TT", "regalis", "readonly");
      s.mirrors.outside("regalis");
      const access = s.m("regalis", "_access.md");
      expect(readFileSync(access, "utf8")).toMatch(/\| TT \| Read-only \|[\s\S]*\| TT\/U \| Read-only \|/);
      expect(statSync(access).mode & 0o222).toBe(0);
      expect(readFileSync(access, "utf8")).not.toMatch(/preview/i);
      s.mirrors.previews = true;
      s.mirrors.outside("regalis");
      expect(readFileSync(access, "utf8")).toContain("`.tidal/previews/<project folder>/<page name>/`");
      s.switches.clearTightened("regalis", "TT");
      force(s.m("regalis", "TT", "plan.md"), "x\n");
      mkdirSync(s.m("regalis", ".tidal", "previews", "TT", "Site"), { recursive: true });
      writeFileSync(s.m("regalis", ".tidal", "previews", "TT", "Site", "index.html"), "a page");
      s.mirrors.turnEnd("regalis");
      const lines = readFileSync(s.m("regalis", ".tidal", "notes.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
      expect(lines.at(-1).text).toMatch(/Read-only/);
      expect(s.mirrors.turnEnd("regalis").committed).toEqual([]);
      s.switches.set("TT", "regalis", "off");
      s.mirrors.turnEnd("regalis");
      expect(readFileSync(access, "utf8")).toContain("No projects are shared with you.");
    } finally { s.done(); }
  });
});
