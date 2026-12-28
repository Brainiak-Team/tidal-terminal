import { describe, expect, it } from "vitest";
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { Mirrors } from "../../server/mirrors.ts";
import { PanelStore, parseSlot } from "../../server/panel.ts";
import { slotFile } from "../../server/panel-path.ts";
import { ProjectStore } from "../../server/projects.ts";
import { openDb } from "../../server/state.ts";
import { SwitchStore } from "../../server/switches.ts";
import { tempHome } from "./helpers.ts";

const slot = (kind: string, body: string, title = "Open questions") => `---\ntitle: ${title}\nkind: ${kind}\n---\n${body}\n`;
const body = (kind: string, text: string) => { const p = parseSlot(slot(kind, text)); if (!p.ok) throw new Error(p.error); return p.body; };
const error = (text: string) => { const p = parseSlot(text); return p.ok ? null : p.error; };

function setup() {
  const t = tempHome();
  const store = new ProjectStore(join(t.home, "Projects"), () => new Date("2026-12-21T12:00:00Z"));
  store.init();
  store.create("TT", { body: "# TT\n\nOne page for every agent." });
  const db = openDb(":memory:");
  const switches = new SwitchStore(db, () => store.list());
  let now = 1000;
  const mirrors = new Mirrors(join(t.home, "mirrors"), db, store, switches);
  const panel = new PanelStore(db, store, () => ++now);
  const notes: string[] = [];
  mirrors.slotLocked = (p, f) => panel.isLocked(p, f);
  mirrors.onCommit = (a, f) => panel.agentCommit(a, f);
  mirrors.onNote = (_a, text) => notes.push(text);
  panel.onNote = (a, text) => mirrors.note(a, text);
  panel.onWrite = () => void mirrors.outside("regalis");
  const agentWrites = (file: string, text: string, sync = true) => {
    const path = join(mirrors.dir("regalis"), "TT", file);
    mkdirSync(join(path, ".."), { recursive: true });
    writeFileSync(path, text);
    return sync ? mirrors.turnEnd("regalis") : null;
  };
  const repo = (file: string) => join(store.root, "TT", file);
  const join_ = (state: "direct" | "approval" | "readonly") => { switches.add("TT", "regalis"); switches.set("TT", "regalis", state); mirrors.turnEnd("regalis"); };
  return { t, store, db, switches, mirrors, panel, notes, agentWrites, repo, join: join_, done: () => { execFileSync("chmod", ["-R", "u+w", t.home]); rmSync(t.home, { recursive: true, force: true, maxRetries: 2 }); } };
}

describe("slot files (0.5.0)", () => {
  it("parses the nine kinds", () => {
    expect(body("list", "- one\n\n- two")).toEqual({ kind: "list", items: ["one", "two"] });
    expect(body("checklist", "- [ ] a\n- [x] b")).toEqual({ kind: "checklist", items: [{ text: "a", done: false }, { text: "b", done: true }] });
    expect(body("note", "Plain *text*.")).toEqual({ kind: "note", text: "Plain *text*." });
    expect(body("fields", "- Address: 12 Elm: rear")).toEqual({ kind: "fields", rows: [{ label: "Address", value: "12 Elm: rear" }] });
    expect(body("links", "- [Plan](https://example.com/a)")).toEqual({ kind: "links", links: [{ text: "Plan", url: "https://example.com/a" }] });
    expect(body("meter", "- value: 1,186\n- target: 3000\n- unit: $")).toEqual({ kind: "meter", value: 1186, target: 3000, unit: "$", change: null });
    expect(body("lights", "- Build: in progress\n- Test: Not started")).toEqual({ kind: "lights", lights: [{ name: "Build", state: "half" }, { name: "Test", state: "none" }] });
    expect(body("timeline", "- 2026-12-30: B\n- 2026-12-01: A")).toEqual({ kind: "timeline", points: [{ date: "2026-12-01", label: "A" }, { date: "2026-12-30", label: "B" }] });
    expect(body("compare", "| Option | Cost | Speed |\n|---|---|---|\n| A | 3 | 2 |\n| B | 1 | 2 |")).toEqual({ kind: "compare", criteria: ["Cost", "Speed"], rows: [{ option: "A", scores: [3, 2], best: true }, { option: "B", scores: [1, 2], best: false }] });
  });

  it("refuses what the set designs do not hold, with a reason", () => {
    expect(error("- no frontmatter")).toMatch(/frontmatter/);
    expect(error(slot("chart", ""))).toMatch(/kind must be one of/);
    expect(parseSlot(slot("preview", ""))).toMatchObject({ ok: true, body: { kind: "preview", pages: [] } });
    expect(parseSlot(slot("preview", "- Landing page\n- Other"))).toMatchObject({ ok: true, body: { kind: "preview", pages: ["Landing page", "Other"] } });
    expect(error(slot("preview", "Landing page"))).toMatch(/must start with/);
    expect(error(slot("list", "- a", "one two three four"))).toMatch(/three words/);
    expect(error(slot("list", "prose"))).toMatch(/start with "- "/);
    expect(error(slot("list", Array(13).fill("- x").join("\n")))).toMatch(/most is 12/);
    expect(error(slot("links", "- [x](javascript:alert(1))"))).toMatch(/must read/);
    expect(error(slot("lights", "- Build: green"))).toMatch(/must be done/);
    expect(error(slot("timeline", "- 2026-02-31: X"))).toMatch(/not a date/);
    expect(error(slot("meter", "- value: lots"))).toMatch(/must be a number/);
    expect(error(slot("compare", "| O | C |\n|---|---|\n| A | 4 |"))).toMatch(/not 1, 2 or 3/);
  });

  it("only a file directly in panel/ is a slot", () => {
    const p = { path: "TT/U" };
    expect(slotFile(p, "TT/U/panel/a.md")).toBe("a.md");
    for (const f of ["TT/panel/a.md", "TT/U/panel/x/a.md", "TT/U/panel/a.txt", "TT/U/panel/.a.md", "TT/U/a.md"]) expect(slotFile(p, f)).toBeNull();
  });
});

describe("panel rules (0.5.0)", () => {
  it("in Approval, slots commit at once and every other file still queues", () => {
    const s = setup();
    try {
      s.join("approval");
      s.agentWrites("notes.md", "x", false);
      s.agentWrites("panel/data.json", "{}", false);
      const r = s.agentWrites("panel/a.md", slot("list", "- one"))!;
      expect(r.committed).toEqual(["TT/panel/a.md"]);
      expect(s.mirrors.items("regalis").flatMap((i) => i.files.map((f) => f.path)).sort()).toEqual(["TT/notes.md", "TT/panel/data.json"]);
      const v = s.panel.view("TT");
      expect(v).toMatchObject({ limit: 5, purpose: "One page for every agent.", writing: { agent: "regalis" } });
      expect(v.slots[0]).toMatchObject({ file: "a.md", changed: true, updatedBy: "regalis", error: null });
    } finally { s.done(); }
  });

  it("Read-only still blocks slots; a locked slot survives edits and deletion in Direct and Approval", () => {
    const s = setup();
    try {
      s.join("direct");
      s.agentWrites("panel/a.md", slot("list", "- one"));
      s.panel.setFlags("TT", "a.md", { locked: true });
      for (const state of ["direct", "approval"] as const) {
        s.switches.set("TT", "regalis", state);
        s.mirrors.turnEnd("regalis");
        const mine = join(s.mirrors.dir("regalis"), "TT/panel/a.md");
        expect(s.agentWrites("panel/a.md", slot("list", "- two"))!.reset).toEqual(["TT/panel/a.md"]);
        rmSync(mine);
        s.mirrors.turnEnd("regalis");
        expect(readFileSync(mine, "utf8")).toContain("- one");
        expect(readFileSync(s.repo("panel/a.md"), "utf8")).toContain("- one");
      }
      expect(s.notes.some((n) => n.startsWith("Locked by Mainiak"))).toBe(true);
      s.panel.setFlags("TT", "a.md", { locked: false });
      s.switches.set("TT", "regalis", "readonly");
      s.mirrors.turnEnd("regalis");
      const mine = join(s.mirrors.dir("regalis"), "TT/panel/a.md");
      chmodSync(join(mine, ".."), 0o755); chmodSync(mine, 0o644);
      writeFileSync(mine, slot("list", "- three"));
      s.mirrors.turnEnd("regalis");
      expect(readFileSync(s.repo("panel/a.md"), "utf8")).toContain("- one");
    } finally { s.done(); }
  });

  it("five slots to start, raised to fifty at most; extra files are kept, not drawn, and the agent is told", () => {
    const s = setup();
    try {
      s.join("direct");
      for (let i = 1; i <= 6; i++) s.agentWrites(`panel/s${i}.md`, slot("list", `- ${i}`));
      expect(s.panel.view("TT")).toMatchObject({ over: ["s6.md"] });
      expect(s.notes.at(-1)).toMatch(/s6\.md is not shown/);
      for (const bad of [0, 51, 5.5, "9"]) expect(() => s.panel.setLimit("TT", bad)).toThrow(/1 to 50/);
      s.panel.setLimit("TT", 50);
      expect(s.panel.view("TT").slots).toHaveLength(6);
      for (let i = 2; i <= 6; i++) s.panel.setFlags("TT", `s${i}.md`, { featured: true });
      expect(() => s.panel.setFlags("TT", "s1.md", { featured: true })).toThrow(/up to 5/);
      expect(s.panel.view("TT").slots.map((x) => x.file)).toEqual(["s2.md", "s3.md", "s4.md", "s5.md", "s6.md", "s1.md"]);
    } finally { s.done(); }
  });

  it("an undrawable slot shows its reason and sends the agent a note; a linked file is never read", () => {
    const s = setup();
    try {
      s.join("direct");
      s.agentWrites("panel/a.md", slot("lights", "- Build: green"));
      expect(s.panel.view("TT").slots[0]).toMatchObject({ body: null, title: "Open questions" });
      expect(s.notes.at(-1)).toMatch(/a\.md cannot be drawn: "Build" must be done/);
      symlinkSync("/etc/hostname", s.repo("panel/link.md"));
      expect(s.panel.view("TT").slots).toHaveLength(1);
      expect(() => s.panel.clear("TT", "../_project.md")).toThrow(/gone/);
    } finally { s.done(); }
  });

  it("ticks, renames and clears as Mainiak, and the change reaches the agent's copy", () => {
    const s = setup();
    try {
      s.join("direct");
      s.agentWrites("panel/a.md", slot("checklist", "- [ ] one\n- [ ] two"));
      s.panel.tick("TT", "a.md", 1, "two", true);
      expect(() => s.panel.tick("TT", "a.md", 0, "two", true)).toThrow(/changed/);
      s.panel.retitle("TT", "a.md", "Next: $& steps");
      expect(s.panel.view("TT").slots[0]).toMatchObject({ title: "Next: $& steps", updatedBy: null, body: { items: [{ text: "one", done: false }, { text: "two", done: true }] } });
      expect(readFileSync(join(s.mirrors.dir("regalis"), "TT/panel/a.md"), "utf8")).toContain("- [x] two");
      s.panel.clear("TT", "a.md");
      expect(existsSync(s.repo("panel/a.md"))).toBe(false);
      expect(s.store.git(["log", "-1", "--format=%an|%s"]).trim()).toBe("Mainiak|Panel: clear a.md");
      // Written outside and not committed yet: git still keeps it.
      writeFileSync(s.repo("panel/new.md"), slot("list", "- fresh"));
      s.panel.clear("TT", "new.md");
      expect(s.store.git(["show", "HEAD~1:TT/panel/new.md"])).toContain("- fresh");
    } finally { s.done(); }
  });

  it("D75: his message clears the dots; the tenth quiet message reminds the agent once, and a slot change restarts the count", () => {
    const s = setup();
    try {
      s.join("direct");
      s.agentWrites("panel/a.md", slot("list", "- one"));
      s.panel.mainiakWrote("TT", "regalis", true);
      expect(s.panel.view("TT").slots[0].changed).toBe(false);
      for (let i = 0; i < 8; i++) s.panel.mainiakWrote("TT", "regalis", true);
      expect(s.notes).toEqual([]);
      s.agentWrites("panel/a.md", slot("list", "- two"));
      expect(s.panel.view("TT").slots[0].changed).toBe(true);
      for (let i = 0; i < 9; i++) s.panel.mainiakWrote("TT", "regalis", true);
      expect(s.notes).toEqual([]);
      for (let i = 0; i < 5; i++) s.panel.mainiakWrote("TT", "regalis", true);
      expect(s.notes).toHaveLength(1);
      expect(s.notes[0]).toMatch(/has not changed in 10 messages/);
      for (let i = 0; i < 12; i++) s.panel.mainiakWrote("TT", "regalis", false);
      expect(s.notes).toHaveLength(1);
    } finally { s.done(); }
  });

  it("an update named panel is a project, not its parent's slots", () => {
    const s = setup();
    try {
      s.store.create("panel", { parent: "TT" });
      writeFileSync(s.repo("panel/notes.md"), "# Notes\n");
      expect(s.panel.view("TT")).toMatchObject({ slots: [], over: [] });
      expect(() => s.panel.clear("TT", "notes.md")).toThrow(/gone/);
      s.panel.promote("TT", "Patch", []);
      expect(existsSync(s.repo("panel/notes.md"))).toBe(true);
      expect(existsSync(s.repo("panel/_project.md"))).toBe(true);
      s.panel.agentCommit("regalis", ["TT/panel/notes.md"]);
      expect(s.notes).toEqual([]);
    } finally { s.done(); }
  });

  it("the limit never hides a featured slot", () => {
    const s = setup();
    try {
      s.join("direct");
      for (const f of ["a.md", "b.md", "c.md"]) s.agentWrites(`panel/${f}`, slot("list", "- x"));
      s.panel.setFlags("TT", "c.md", { featured: true });
      s.panel.setLimit("TT", 2);
      expect(s.panel.view("TT").slots.map((x) => x.file)).toEqual(["c.md", "a.md"]);
      expect(s.panel.view("TT").over).toEqual(["b.md"]);
    } finally { s.done(); }
  });

  it("1.0.0 item 19: undoing a promotion brings the slots back, marks included, and keeps the spec", () => {
    const s = setup();
    try {
      s.join("direct");
      s.agentWrites("panel/a.md", slot("list", "- one"));
      s.agentWrites("panel/b.md", slot("note", "Two."));
      s.panel.setFlags("TT", "b.md", { featured: true, locked: true });
      expect(() => s.panel.demote("TT")).toThrow(/not promoted/);
      s.panel.promote("TT", "Patch", ["a.md"]);
      expect(s.panel.isLocked("TT", "b.md")).toBe(false);
      const spec = readFileSync(s.repo("spec.md"), "utf8");
      // Written while promoted, and the project renamed: neither loses anything.
      mkdirSync(s.repo("panel"), { recursive: true });
      writeFileSync(s.repo("panel/a.md"), slot("list", "- newer"));
      s.store.commitAll("a slot", { name: "regalis", email: "r@x" });
      s.store.rename("TT", "Tidal");
      for (const t of ["panel_slots", "panel_settings"]) s.db.prepare(`UPDATE ${t} SET project = 'Tidal'`).run();
      s.panel.demote("Tidal");
      const v = s.panel.view("Tidal");
      expect(v.fabrication).toBeNull();
      expect(v.slots.map((x) => [x.file, x.featured, x.locked])).toEqual([["b.md", true, true], ["a.md", false, false]]);
      const at = (f: string) => readFileSync(join(s.store.root, "Tidal", f), "utf8");
      expect(at("panel/b.md")).toBe(slot("note", "Two."));
      expect(at("panel/a.md")).toContain("- newer");
      expect(at("spec.md")).toBe(spec);
      expect(s.store.dirty()).toEqual([]);
      // Again, from the kept spec; and undone again.
      s.panel.promote("Tidal", "Platform", []);
      expect(at("spec.md")).toBe(spec);
      s.panel.demote("Tidal");
      expect(s.panel.view("Tidal").slots.map((x) => x.file)).toEqual(["b.md", "a.md"]);
    } finally { s.done(); }
  });

  it("a new project does not inherit an earlier one's promotion", () => {
    const s = setup();
    try {
      s.panel.promote("TT", "Patch", []);
      s.panel.forget("TT");
      expect(s.panel.view("TT")).toMatchObject({ limit: 5, fabrication: null });
    } finally { s.done(); }
  });
});

describe("standing chat panels (0.5.0 part 4)", () => {
  const own = (agent: string) => `_standing/${agent}/panel`;
  function standing() {
    const s = setup();
    s.panel.standing = () => ["regalis", "picta"];
    s.join("direct");
    s.switches.add("TT", "picta"); s.mirrors.turnEnd("picta");
    const write = (agent: string, path: string, text: string) => {
      const to = join(s.mirrors.dir(agent), path);
      mkdirSync(join(to, ".."), { recursive: true });
      writeFileSync(to, text);
      return s.mirrors.turnEnd(agent);
    };
    return { ...s, write };
  }

  it("a slot goes in at turn end, is drawn as that agent's panel, and reaches no other agent", () => {
    const s = standing();
    const path = `${own("regalis")}/questions.md`;
    expect(s.write("regalis", path, slot("list", "- one")).committed).toEqual([path]);
    expect(s.panel.view("standing:regalis").slots.map((x) => [x.file, x.changed])).toEqual([["questions.md", true]]);
    expect(s.panel.view("standing:picta").slots).toEqual([]);
    s.mirrors.turnEnd("picta");
    expect(existsSync(join(s.mirrors.dir("picta"), "_standing/regalis"))).toBe(false);
    // Mainiak's tick goes back out to the agent; another agent's folder of that name is not taken in.
    s.write("regalis", `${own("regalis")}/todo.md`, slot("checklist", "- [ ] a"));
    writeFileSync(join(s.store.root, own("regalis"), "todo.md"), slot("checklist", "- [x] a"));
    s.store.commitAll("Obsidian", { name: "Obsidian", email: "o@localhost" });
    s.mirrors.outside("regalis");
    expect(readFileSync(join(s.mirrors.dir("regalis"), own("regalis"), "todo.md"), "utf8")).toContain("[x] a");
    expect(s.write("picta", path, slot("list", "- forged")).committed).toEqual([]);
    expect(readFileSync(join(s.store.root, path), "utf8")).toContain("- one");
    s.done();
  });

  it("keeps slot files only, and tells the agent where", () => {
    const s = standing();
    for (const f of ["_standing/regalis/notes.md", "_standing/regalis/panel/a.txt", "_standing/x.md"]) expect(s.write("regalis", f, "x").committed, f).toEqual([]);
    expect(existsSync(join(s.store.root, "_standing"))).toBe(false);
    expect(readFileSync(join(s.mirrors.dir("regalis"), "_access.md"), "utf8")).toContain(`${own("regalis")}/`);
    s.done();
  });

  it("is no project: not listed, not promoted, its name taken, unknown agents refused", () => {
    const s = standing();
    s.write("regalis", `${own("regalis")}/questions.md`, slot("list", "- one"));
    expect(s.store.list().map((p) => p.name)).toEqual(["TT"]);
    expect(() => s.panel.promote("standing:regalis", "Tool", [])).toThrow(/cannot be promoted/);
    expect(() => s.store.create("_standing", { body: "x" })).toThrow();
    expect(() => s.panel.view("standing:../TT")).toThrow(/no project/);
    s.done();
  });

  it("a lock holds against the agent", () => {
    const s = standing();
    const path = `${own("regalis")}/questions.md`;
    s.write("regalis", path, slot("list", "- one"));
    s.panel.setFlags("standing:regalis", "questions.md", { locked: true });
    s.write("regalis", path, slot("list", "- two"));
    expect(readFileSync(join(s.store.root, path), "utf8")).toContain("- one");
    s.done();
  });
});
