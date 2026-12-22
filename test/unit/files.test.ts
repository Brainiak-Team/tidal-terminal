import Fastify from "fastify";
import { existsSync, mkdirSync, readFileSync, symlinkSync, truncateSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { MAX_SAVED, ProjectFiles, registerFileRoutes, safeName } from "../../server/files.ts";
import { ProjectStore } from "../../server/projects.ts";
import { tempHome } from "./helpers.ts";

let done: Array<() => unknown> = [];
afterEach(async () => { for (const f of done.reverse()) await f(); done = []; });

async function setup() {
  const t = tempHome();
  const store = new ProjectStore(join(t.home, "Projects"));
  store.init();
  store.create("TT", { body: "# TT" });
  store.create("Fix", { parent: "TT", body: "# Fix" });
  const files = new ProjectFiles(store);
  let written = 0, changed = 0;
  files.onWrite = () => { written++; };
  const at = (...p: string[]) => join(store.root, "TT", ...p);
  const put = (path: string, text: string | Buffer) => { mkdirSync(join(at(path), ".."), { recursive: true }); writeFileSync(at(path), text); };
  const chat = join(t.home, "chat-file");
  writeFileSync(chat, "from chat");
  const app = Fastify();
  registerFileRoutes(app, files, async (_id, file) => { if (file !== "f1") throw new Error("nope"); return chat; }, () => { changed++; });
  done.push(() => t.done(), () => app.close());
  const get = (path: string, headers = {}) => app.inject({ url: `/api/projects/TT/file?path=${encodeURIComponent(path)}`, headers });
  return { t, store, files, at, put, chat, app, get, counts: () => [written, changed], git: (...a: string[]) => execFileSync("git", ["-C", store.root, ...a], { encoding: "utf8" }) };
}

describe("project files (0.5.0 part 3)", () => {
  it("lists real files with their kind; leaves out dot files, links and updates", async () => {
    const s = await setup();
    s.put("notes/a.txt", "a"); s.put("p.PNG", "x"); s.put("plan.pdf", "x"); s.put("run.sh", "x"); s.put(".hidden/x.md", "x");
    symlinkSync("/etc/hostname", s.at("link.txt")); symlinkSync("/etc", s.at("folder"));
    const got = Object.fromEntries(s.files.list("TT").files.map((f) => [f.path, f.kind]));
    expect(got).toEqual({ "_project.md": "markdown", "notes/a.txt": "text", "p.PNG": "image", "plan.pdf": "pdf", "run.sh": "other" });
    expect(s.files.list("Fix").files.map((f) => f.path)).toEqual(["_project.md"]);
    expect(() => s.files.list("Nope")).toThrow(/no project/);
  });

  it("opens nothing outside the project", async () => {
    const s = await setup();
    symlinkSync("/etc/hostname", s.at("link.txt")); symlinkSync("/etc", s.at("folder"));
    const update = s.store.list().find((p) => p.name === "Fix")!.path.slice("TT/".length);
    for (const p of ["", "..", "../TT/_project.md", "/etc/hostname", "link.txt", "folder/hostname", ".git/config", "a//b", "notes", "_project.md/", `${update}/_project.md`, "a\\b", "x\0"]) expect((await s.get(p)).statusCode, JSON.stringify(p)).toBe(400);
    expect((await s.get("_project.md")).statusCode).toBe(200);
  });

  it("serves by name with safe headers: a page is plain text, a PDF is shown, ranges work", async () => {
    const s = await setup();
    s.put("x.html", "<script>1</script>"); s.put("x.svg", "<svg/>"); s.put("plan é.pdf", "%PDF"); s.put("v.mp4", "0123456789");
    for (const f of ["x.html", "x.svg"]) {
      const r = await s.get(f);
      expect(r.headers).toMatchObject({ "content-type": "text/plain; charset=utf-8", "x-content-type-options": "nosniff", "content-security-policy": "sandbox" });
    }
    const pdf = await s.get("plan é.pdf");
    expect(pdf.headers["content-type"]).toBe("application/pdf");
    expect(pdf.headers["content-security-policy"]).toBeUndefined();
    expect(pdf.headers["content-disposition"]).toBe("inline; filename=\"plan _.pdf\"; filename*=UTF-8''plan%20%C3%A9.pdf");
    const part = await s.get("v.mp4", { range: "bytes=2-5" });
    expect([part.statusCode, part.body]).toEqual([206, "2345"]);
  });

  it("makes names safe", () => {
    expect(safeName("../../_project.md")).toBe("project.md");
    expect(safeName(".gitignore")).toBe("gitignore");
    expect(safeName("a/b:c\u0000.png")).toBe("a b c.png");
    expect(safeName("///")).toBe("file");
    expect(safeName(`${"x".repeat(300)}.png`)).toHaveLength(84);
  });

  it("saves a chat file once per press, numbered, committed and announced", async () => {
    const s = await setup();
    const save = (body: object) => s.app.inject({ method: "POST", url: "/api/projects/TT/attachments", payload: body });
    expect((await save({ identity: "work", file: "f1", name: "note.txt" })).json()).toEqual({ path: "attachments/note.txt" });
    expect((await save({ identity: "work", file: "f1", name: "note.txt" })).json()).toEqual({ path: "attachments/note 2.txt" });
    expect(readFileSync(s.at("attachments/note 2.txt"), "utf8")).toBe("from chat");
    expect(readFileSync(s.chat, "utf8")).toBe("from chat");
    expect(s.git("status", "--porcelain")).toBe("");
    expect(s.counts()).toEqual([2, 2]);
    expect((await save({ identity: "work", name: "x" })).statusCode).toBe(400);
    expect((await s.app.inject({ method: "POST", url: "/api/projects/Nope/attachments", payload: { identity: "work", file: "f1", name: "x" } })).statusCode).toBe(400);
  });

  it("refuses what git would not keep, and leaves nothing behind", async () => {
    const s = await setup();
    expect(() => s.files.save("TT", s.chat, "x.tmp")).toThrow(/ignore list/);
    expect(existsSync(s.at("attachments/x.tmp"))).toBe(false);
    truncateSync(s.chat, MAX_SAVED + 1);
    expect(() => s.files.save("TT", s.chat, "big.bin")).toThrow(/over 50 MB/);
    const u = await setup();
    symlinkSync("/tmp", u.at("attachments"));
    expect(() => u.files.save("TT", u.chat, "a.txt")).toThrow(/not a folder/);
  });
});
