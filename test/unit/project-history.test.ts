import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { agentAuthor } from "../../server/mirrors.ts";
import { PAGE, ProjectHistory } from "../../server/project-history.ts";
import { OBSIDIAN_AUTHOR, ProjectStore } from "../../server/projects.ts";
import { tempHome } from "./helpers.ts";

let done: Array<() => unknown> = [];
afterEach(() => { for (const f of done.reverse()) f(); done = []; });

function setup() {
  const t = tempHome();
  done.push(() => t.done());
  const store = new ProjectStore(join(t.home, "Projects"));
  store.init();
  store.create("TT", { body: "# TT" });
  store.create("Fix", { parent: "TT", body: "# Fix" });
  const put = (path: string, text: string | Buffer) => { mkdirSync(dirname(join(store.root, path)), { recursive: true }); writeFileSync(join(store.root, path), text); };
  const said = (name: string) => history.log(name).changes.map((c) => `${c.who} ${c.by}: ${c.files.map((f) => `${f.kind} ${f.from ? `${f.from} > ` : ""}${f.path}`).join(", ")}`);
  const history = new ProjectHistory(store);
  return { store, put, history, said };
}

describe("project history (1.0.0 item 26)", () => {
  it("says who changed what, newest first, each project apart from its updates", () => {
    const s = setup();
    s.put("TT/a.md", "one\ntwo\n"); s.store.commitPaths(["TT/a.md"], "m", agentAuthor("regalis"));
    s.put("TT/a.md", "one\n2\n"); s.put("TT/Fix/f.md", "f\n"); s.put("TT/.x/h.md", "h"); s.store.commitPaths(["TT/a.md", "TT/Fix/f.md", "TT/.x/h.md"], "m", OBSIDIAN_AUTHOR);
    rmSync(join(s.store.root, "TT/a.md")); s.store.commitPaths(["TT/a.md"], "m", OBSIDIAN_AUTHOR);
    expect(s.said("TT").slice(0, 3)).toEqual(["obsidian Obsidian: deleted a.md", "obsidian Obsidian: changed a.md", "agent regalis: added a.md"]);
    expect(s.said("Fix")[0]).toBe("obsidian Obsidian: added f.md");
    const [gone, change] = s.history.log("TT").changes;
    expect(s.history.change("TT", change.commit, "TT/a.md")).toEqual({ before: "one\ntwo\n", after: "one\n2\n", binary: false });
    expect(s.history.change("TT", gone.commit, "TT/a.md")).toEqual({ before: "one\n2\n", after: null, binary: false });
  });

  it("follows the project and its files through a rename", () => {
    const s = setup();
    const long = "a line that stays\n".repeat(9);
    s.put("TT/a.md", long); s.put("TT/Fix/f.md", "f\n"); s.store.commitPaths(["TT/a.md", "TT/Fix/f.md"], "m", OBSIDIAN_AUTHOR);
    s.store.rename("TT", "New");
    s.put("New/b.md", long); rmSync(join(s.store.root, "New/a.md")); s.store.commitPaths(["New/a.md", "New/b.md"], "m", OBSIDIAN_AUTHOR);
    const all = s.said("New");
    expect(all[0]).toBe("obsidian Obsidian: moved a.md > b.md");
    expect(all[1]).toBe("tidal Tidal Terminal: changed _project.md");
    expect(all[2]).toBe("obsidian Obsidian: added a.md");
    expect(s.said("Fix")).toContain("obsidian Obsidian: added f.md");
  });

  it("pages, says when edits wait for git, and compares no binary file", () => {
    const s = setup();
    for (let i = 0; i < PAGE + 3; i++) { s.put("TT/n.md", `${i}\n`); s.store.commitPaths(["TT/n.md"], "m", OBSIDIAN_AUTHOR); }
    const first = s.history.log("TT"), next = s.history.log("TT", PAGE);
    expect([first.changes.length, first.more, first.waiting]).toEqual([PAGE, true, false]);
    expect([next.changes.length, next.more]).toEqual([4, false]);
    s.put("TT/Fix/w.md", "w");
    expect(s.history.log("TT").waiting).toBe(false);
    s.put("TT/p.png", Buffer.from([0, 1, 2]));
    expect(s.history.log("TT").waiting).toBe(true);
    s.store.commitPaths(["TT/p.png"], "m", OBSIDIAN_AUTHOR);
    expect(s.history.change("TT", s.history.log("TT").changes[0].commit, "TT/p.png").binary).toBe(true);
    expect(() => s.history.change("TT", "HEAD", "TT/p.png")).toThrow("no such change");
    expect(() => s.history.log("Nope")).toThrow(/no project/);
  });
});
