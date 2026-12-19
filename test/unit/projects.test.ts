import { describe, expect, it } from "vitest";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { checkName, formatRecord, parseRecord, ProjectStore, RECORD } from "../../server/projects.ts";
import { tempHome } from "./helpers.ts";

function store() {
  const t = tempHome();
  const s = new ProjectStore(join(t.home, "Tidal Projects"), () => new Date("2026-12-19T15:00:00Z"));
  s.init();
  return { s, done: t.done };
}

const log = (s: ProjectStore) => s.git(["log", "--format=%an|%s"]).trim().split("\n");

describe("project store (0.4.0 P1)", () => {
  it("T1: folders holding _project.md list as projects with name, created and parent", () => {
    const { s, done } = store();
    try {
      s.create("Tidal Terminal", { body: "Overview." });
      s.create("0.4.0 Projects", { parent: "Tidal Terminal" });
      mkdirSync(join(s.root, "Loose folder"));
      expect(s.list()).toEqual([
        { name: "Tidal Terminal", created: "2026-12-19", path: "Tidal Terminal" },
        { name: "0.4.0 Projects", created: "2026-12-19", parent: "Tidal Terminal", path: "Tidal Terminal/0.4.0 Projects" },
      ]);
      expect(readFileSync(join(s.root, "Tidal Terminal", RECORD), "utf8")).toContain("Overview.");
    } finally { done(); }
  });

  it("T2: a parent naming an update or a missing project is flagged, not listed", () => {
    const { s, done } = store();
    try {
      s.create("Main");
      s.create("Update", { parent: "Main" });
      const write = (path: string, parent?: string) => {
        mkdirSync(join(s.root, path), { recursive: true });
        writeFileSync(join(s.root, path, RECORD), formatRecord({ name: path.split("/").pop()!, created: "2026-12-19", parent }));
      };
      write("Main/Update/Deeper", "Update");
      write("Main/Orphan", "Missing");
      write("Main/Elsewhere", "Other");
      write("Other");
      write("Top with parent", "Main");
      const { projects, flagged } = s.scan();
      expect(projects.map((p) => p.name).sort()).toEqual(["Main", "Other", "Update"]);
      expect(flagged.map((f) => f.path).sort()).toEqual(["Main/Elsewhere", "Main/Orphan", "Main/Update/Deeper", "Top with parent"]);
      expect(() => s.create("Fix", { parent: "Update" })).toThrow(/one level/);
    } finally { done(); }
  });

  it("T3: create writes folder and record and commits it", () => {
    const { s, done } = store();
    try {
      s.create("KangaRoof");
      expect(s.dirty()).toEqual([]);
      expect(log(s)[0]).toBe("Tidal Terminal|New project: KangaRoof");
      expect(() => s.create("KangaRoof")).toThrow(/already exists/);
    } finally { done(); }
  });

  it("T4: rename runs git mv, updates name and children in one commit; bad names refused", () => {
    const { s, done } = store();
    try {
      s.create("Old");
      s.create("Child", { parent: "Old" });
      s.create("Taken");
      const before = log(s).length;
      const p = s.rename("Old", "New");
      expect(p.path).toBe("New");
      expect(log(s).length).toBe(before + 1);
      expect(log(s)[0]).toBe("Tidal Terminal|Rename: Old → New");
      expect(s.list().find((x) => x.name === "Child")).toMatchObject({ parent: "New", path: "New/Child" });
      expect(s.dirty()).toEqual([]);
      expect(s.git(["log", "--follow", "--format=%s", "--", "New/_project.md"])).toContain("New project: Old");
      expect(() => s.rename("New", "Taken")).toThrow(/already exists/);
      expect(() => s.rename("New", "a/b")).toThrow(/path character/);
      expect(checkName(" ")).toMatch(/required/);
      expect(checkName(".hidden")).toMatch(/dot/);
    } finally { done(); }
  });

  it("seeds the ignore list once and parses quoted records", () => {
    const { s, done } = store();
    try {
      expect(readFileSync(join(s.root, ".gitignore"), "utf8")).toContain("node_modules/");
      s.init();
      expect(log(s)).toEqual(["Tidal Terminal|Seed ignore list"]);
      expect(parseRecord('---\nname: "A: B"\ncreated: 2026-12-19\npointer: \'x\'\n---\n')).toEqual({ name: "A: B", created: "2026-12-19", pointer: "x" });
      expect(parseRecord("no frontmatter")).toBeNull();
    } finally { done(); }
  });
});
