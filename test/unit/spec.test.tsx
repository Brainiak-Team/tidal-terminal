import { describe, expect, it } from "vitest";
import { existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { PanelStore } from "../../server/panel.ts";
import { ProjectStore } from "../../server/projects.ts";
import { BUILDS, carriedSection, newSpec, parseSpec, specLabel, tickSpec } from "../../server/spec-doc.ts";
import { openDb } from "../../server/state.ts";
import { Doc } from "../../web/src/lib/doc.tsx";
import { tempHome } from "./helpers.ts";

const SPEC = `---
version: 0.4.0
---
# TT

> [!abstract] Details
> | | |
> |---|---|
> | **Status** | Draft |

## 1 · Overview

Text.

## 2 · Questions

- [x] one ^q1
- [ ] two

## Roadmap

- [x] Shell
- [ ] Panel
- [ ] Files

## 3 · Empty

\`\`\`
## not a section
- [ ] not a box
\`\`\`
`;

describe("parseSpec (0.5.0 part 2)", () => {
  it("finds version, details, roadmap with the first open step as current, and the sections", () => {
    const d = parseSpec(SPEC);
    expect(d.version).toBe("0.4.0");
    expect(d.status).toContainEqual({ label: "Status", value: "Draft" });
    expect(d.roadmap).toEqual([{ text: "Shell", done: true, current: false }, { text: "Panel", done: false, current: true }, { text: "Files", done: false, current: false }]);
    expect(d.sections.map((s) => s.title)).not.toContain("not a section");
    expect(d.sections.find((s) => s.title === "Questions")).toMatchObject({ number: "2", meta: expect.stringContaining("1 / 2") });
  });
  it("draws a missing or malformed roadmap as none, and survives any text", () => {
    expect(parseSpec("## Roadmap\n\nprose only\n").roadmap).toBeNull();
    for (const t of ["", "## ", "|||\n|-|\n", "```\n## x", "\r\n## A\r\n- [ ] b\r\n"]) expect(() => parseSpec(t)).not.toThrow();
  });
  it("every category's new spec parses, with its skeleton", () => {
    for (const c of [...BUILDS.New, ...BUILDS.Existing]) {
      const d = parseSpec(newSpec("TT", c, "2026-12-22", ""));
      expect(d.sections.length).toBeGreaterThan(2);
      expect(d.version).toBe("0.1.0");
    }
  });
  it("new builds start from a PRD, existing ones from a numbered spec", () => {
    const titles = (c: Parameters<typeof newSpec>[1]) => parseSpec(newSpec("TT", c, "2026-12-22", "")).sections.map((s) => s.number + s.title);
    expect(titles("Tool")).toEqual(["Overview & Objectives", "Problem Statement", "Technical Scope", "Designs", "Open Questions & Risks", "Success Metrics"]);
    expect(titles("Patch").slice(0, 2)).toEqual(["1What's broken", "2The fix"]);
    expect(["Tool", "Feature"].map((c) => specLabel(c as "Tool"))).toEqual(["PRD · Tool", "Spec · Feature"]);
  });
  it("a section holding only a code block is not empty", () => {
    expect(parseSpec("## Map\n\n```\na -> b\n```\n\n## Risks\n").sections.map((x) => x.meta)).toEqual(["", "empty"]);
  });
  it("a longer fence holds shorter ones", () => {
    const t = "## A\n\n````md\n```\n## not one\n````\n\n## B\n\ntext\n";
    expect(parseSpec(t).sections.map((x) => x.title)).toEqual(["A", "B"]);
    expect(parseSpec("```\n```js\n## no\n```\n## B\n").sections.map((x) => x.title)).toEqual(["B"]);
    expect(renderToStaticMarkup(<Doc text={"```\n```js\nx\n```\nafter"} />)).toContain("<p>after</p>");
  });
  it("a carried slot's code is left alone, and its open fence is closed", () => {
    const c = carriedSection([{ title: "N", kind: "note", body: "# Big\n\n```sh\n# comment" }]);
    expect(c).toContain("#### Big");
    expect(c).toContain("\n# comment\n```\n");
    expect(parseSpec(newSpec("TT", "Patch", "2026-12-22", c)).sections.map((x) => x.title)).toContain("What's broken");
  });
  it("ticks only the line that still says what was pressed, never inside a fence", () => {
    const at = SPEC.split("\n").indexOf("- [ ] two"), fence = SPEC.split("\n").indexOf("- [ ] not a box");
    expect(tickSpec(SPEC, at, "two", true)).toContain("- [x] two");
    expect(tickSpec(SPEC, at, "other", true)).toBeNull();
    expect(tickSpec(SPEC, fence, "not a box", true)).toBeNull();
    expect(tickSpec("> - [ ] q\r\n", 0, "q", true)).toBe("> - [x] q\r\n");
  });
});

describe("Doc", () => {
  const html = (t: string) => renderToStaticMarkup(<Doc text={t} onTick={() => {}} />);
  it("draws tables, callouts and boxes, and never HTML", () => {
    const h = html("| A | B |\n|---|---|\n| x \\| y | <img src=x> |\n\n> [!note] Title\n> - [ ] nested\n\n<script>alert(1)</script>");
    expect(h).toContain("<td>x | y</td>");
    expect(h).toContain("callout");
    expect(h).toContain('role="checkbox"');
    expect(h).not.toMatch(/<img|<script/);
  });
  it("keeps a line's block id as a landing place", () => {
    for (const t of ["Which one? ^q1", "- [ ] Which one? ^q1", "### Which one? ^q1", "Which one?\n\n^q1"]) {
      expect(html(t)).toContain('data-anchor="q1"');
      expect(html(t)).not.toContain("^q1");
    }
  });
  it("shows vault links as their label, and ends on any text", () => {
    expect(html("See [[Note#^a|the note]] and [[Other]].")).toContain("See the note and Other.");
    for (const t of ["#", "- ", "|", ">", "> [!x", "```", "1)", "a\n|-|", "   - x\n  y", "\t- [ ] z"]) expect(() => html(t)).not.toThrow();
  });
});

describe("promotion", () => {
  function setup() {
    const t = tempHome();
    const store = new ProjectStore(join(t.home, "Projects"));
    store.init();
    store.create("TT", { body: "# TT" });
    const db = openDb(":memory:");
    const panel = new PanelStore(db, store);
    const at = (f: string) => join(store.root, "TT", f);
    mkdirSync(at("panel"), { recursive: true });
    const put = (f: string, title: string) => writeFileSync(at(`panel/${f}`), `---\ntitle: ${title}\nkind: list\n---\n- from ${title}\n`);
    return { t, store, panel, at, put, git: (...a: string[]) => execFileSync("git", ["-C", store.root, ...a], { encoding: "utf8" }), done: () => { db.close(); t.done(); } };
  }
  it("carries the ticked slots, clears the folder, keeps the rest in git, and is one way", () => {
    const s = setup();
    s.put("a.md", "Alpha"); s.put("b.md", "Beta");
    expect(() => s.panel.promote("TT", "Novel", [])).toThrow(/category/);
    expect(() => s.panel.promote("TT", "Tool / Feature", [])).toThrow(/category/);
    expect(() => s.panel.promote("TT", "Platform", ["../x.md"])).toThrow(/slots changed/);
    s.panel.promote("TT", "Platform", ["a.md"]);
    const spec = readFileSync(s.at("spec.md"), "utf8");
    expect(spec).toContain("## Carried from panel");
    expect(spec).toContain("- from Alpha");
    expect(spec).not.toContain("Beta");
    expect(existsSync(s.at("panel/b.md"))).toBe(false);
    expect(s.git("show", "HEAD~1:TT/panel/b.md")).toContain("from Beta");
    expect(s.git("status", "--porcelain")).toBe("");
    expect(s.panel.view("TT")).toMatchObject({ slots: [], fabrication: { label: "PRD · Platform", lead: "alleniak" } });
    expect(() => s.panel.promote("TT", "Patch", [])).toThrow(/already promoted/);
    s.done();
  });
  it("keeps an existing spec's text, and refuses one that is a link", () => {
    const s = setup();
    s.put("a.md", "Alpha");
    writeFileSync(s.at("spec.md"), "# Mine\n\nkeep\n");
    s.panel.promote("TT", "Patch", ["a.md"]);
    expect(readFileSync(s.at("spec.md"), "utf8")).toMatch(/^# Mine\n\nkeep\n\n## Carried from panel/);
    s.done();
    const u = setup();
    symlinkSync("/etc/hostname", u.at("spec.md"));
    expect(() => u.panel.promote("TT", "Patch", [])).toThrow(/cannot be read/);
    expect(u.panel.category("TT")).toBeNull();
    u.done();
  });
  it("ticks through to git; a missing spec draws nothing and does not throw", () => {
    const s = setup();
    expect(() => s.panel.tickSpec("TT", 0, "x", true)).toThrow(/look again/);
    writeFileSync(s.at("spec.md"), "## A\n- [ ] x\n");
    s.panel.promote("TT", "Patch", []);
    s.panel.tickSpec("TT", 1, "x", true);
    expect(readFileSync(s.at("spec.md"), "utf8")).toBe("## A\n- [x] x\n");
    expect(s.git("status", "--porcelain")).toBe("");
    rmSync(s.at("spec.md"));
    expect(s.panel.view("TT").fabrication).toMatchObject({ source: null, doc: null });
    s.done();
  });
});
