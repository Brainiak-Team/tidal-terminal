import Fastify from "fastify";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, symlinkSync, truncateSync, writeFileSync } from "node:fs";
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

describe("file history, restore and the text editor (0.5.0 part 5)", () => {
  const url = (s: string) => `/api/projects/TT/file${s}`;
  async function kept() {
    const s = await setup();
    const save = (path: string, text: string | Buffer, by = "Obsidian") => { s.put(path, text); s.store.commitAll(`Change ${path}`, { name: by, email: "x@localhost" }); };
    const history = async (path: string) => (await s.app.inject({ url: url(`/history?path=${encodeURIComponent(path)}`) })).json();
    const version = (path: string, commit: string) => s.app.inject({ url: url(`/version?path=${encodeURIComponent(path)}&commit=${commit}`) });
    const restore = (path: string, commit: string) => s.app.inject({ method: "POST", url: url("/restore"), payload: { path, commit } });
    const edit = (path: string, text: string, base: string) => s.app.inject({ method: "PUT", url: url(""), payload: { path, text, base } });
    const read = (path: string) => readFileSync(s.at(path), "utf8");
    return { ...s, save, history, version, restore, edit, read };
  }

  it("lists each change to that file only, with who made it, and serves the old text", async () => {
    const s = await kept();
    s.save("notes/a[1].txt", "one"); s.save("notes/a1.txt", "other"); s.save("notes/a[1].txt", "two", "regalis");
    const { versions, more } = await s.history("notes/a[1].txt");
    expect(more).toBe(false);
    expect(versions.map((v: { by: string; current: boolean; gone: boolean }) => [v.by, v.current, v.gone])).toEqual([["regalis", true, false], ["Obsidian", false, false]]);
    const old = await s.version("notes/a[1].txt", versions[1].commit);
    expect([old.body, old.headers["content-type"], old.headers["content-security-policy"]]).toEqual(["one", "text/plain; charset=utf-8", "sandbox"]);
    s.put("notes/a[1].txt", "not committed yet");
    expect((await s.history("notes/a[1].txt")).versions.some((v: { current: boolean }) => v.current)).toBe(false);
  });

  it("restores as a new commit, keeps an uncommitted edit in the history, and announces it", async () => {
    const s = await kept();
    s.save("a.txt", "one"); s.save("a.txt", "two");
    const first = (await s.history("a.txt")).versions[1].commit, head = s.store.head()!;
    s.put("a.txt", "three, uncommitted");
    expect((await s.restore("a.txt", first)).statusCode).toBe(200);
    expect(s.read("a.txt")).toBe("one");
    expect(s.git("merge-base", "--is-ancestor", head, "HEAD")).toBe("");
    const { versions } = await s.history("a.txt");
    expect(versions.map((v: { by: string }) => v.by)).toEqual(["Mainiak", "Obsidian", "Obsidian", "Obsidian"]);
    expect((await s.version("a.txt", versions[1].commit)).body).toBe("three, uncommitted");
    expect(s.counts()).toEqual([1, 1]);
    expect((await s.restore("a.txt", first)).json().message).toMatch(/already reads/);
  });

  it("brings back a deleted file, byte for byte, in a folder that is gone too", async () => {
    const s = await kept();
    const bytes = Buffer.from([0x89, 0x50, 0, 255, 13, 10]);
    s.save("pics/x.png", bytes);
    s.git("rm", "-rq", "TT/pics"); s.git("-c", "user.name=x", "-c", "user.email=x@localhost", "commit", "-qm", "gone");
    expect(existsSync(s.at("pics"))).toBe(false);
    const { versions } = await s.history("pics/x.png");
    expect(versions.map((v: { gone: boolean }) => v.gone)).toEqual([true, false]);
    expect((await s.version("pics/x.png", versions[0].commit)).statusCode).toBe(400);
    expect((await s.restore("pics/x.png", versions[1].commit)).statusCode).toBe(200);
    expect(readFileSync(s.at("pics/x.png")).equals(bytes)).toBe(true);
  });

  it("reaches nothing outside the project, and no version that is not one", async () => {
    const s = await kept();
    s.save("a.txt", "one");
    const head = s.store.head()!, update = s.store.list().find((p) => p.name === "Fix")!.path.slice("TT/".length);
    symlinkSync("/etc", s.at("folder"));
    for (const p of ["", "../TT/a.txt", `${update}/_project.md`, "folder/hostname", ".git/config", "never.txt"]) {
      expect((await s.app.inject({ url: url(`/history?path=${encodeURIComponent(p)}`) })).statusCode, p).toBe(400);
      expect((await s.version(p, head)).statusCode, p).toBe(400);
      expect((await s.restore(p, head)).statusCode, p).toBe(400);
    }
    for (const c of ["", "HEAD", "--all", "0".repeat(40)]) expect((await s.version("a.txt", c)).statusCode, c).toBe(400);
  });

  it("lists deleted files, last first, until they are back; not moves, links, hidden files or an update's", async () => {
    const s = await setup();
    const update = s.store.list().find((p) => p.name === "Fix")!.path.slice("TT/".length);
    const commit = (m: string) => s.store.commitAll(m, { name: "Obsidian", email: "o@localhost" });
    const deleted = async () => (await s.app.inject({ url: "/api/projects/TT/files/deleted" })).json();
    expect(await deleted()).toEqual({ files: [], more: false });
    const odd = 'notes/é "b" [1].txt';
    for (const f of ["a.txt", odd, "moved.txt", "back.txt", ".hidden/x.md", `${update}/x.txt`, "node_modules/y.txt"]) s.put(f, `text of ${f}`);
    symlinkSync("/etc/hostname", s.at("link.txt"));
    commit("one");
    for (const f of ["a.txt", "link.txt", "back.txt", ".hidden/x.md", `${update}/x.txt`, "node_modules/y.txt"]) rmSync(s.at(f));
    renameSync(s.at("moved.txt"), s.at("notes/moved.txt"));
    commit("two");
    s.put("back.txt", "again");
    rmSync(s.at(odd)); // no commit yet
    const got = await deleted();
    expect(got.files.map((f: { path: string }) => f.path)).toEqual([odd, "a.txt"]);
    expect(got.files[0]).toMatchObject({ kind: "text", at: null, by: "" });
    expect(got.files[1]).toMatchObject({ by: "Obsidian", at: expect.any(Number) });
    for (const f of [odd, "a.txt"]) {
      const { versions } = (await s.app.inject({ url: `/api/projects/TT/file/history?path=${encodeURIComponent(f)}` })).json();
      const r = await s.app.inject({ method: "POST", url: "/api/projects/TT/file/restore", payload: { path: f, commit: versions.find((v: { gone: boolean }) => !v.gone).commit } });
      expect(r.statusCode, r.body).toBe(200);
      expect(readFileSync(s.at(f), "utf8")).toBe(`text of ${f}`);
    }
    expect((await deleted()).files).toEqual([]);
    expect((await s.app.inject({ url: "/api/projects/Nope/files/deleted" })).statusCode).toBe(400);
  });

  it("will not restore a project record that is none", async () => {
    const s = await kept();
    const good = s.read("_project.md");
    s.save("_project.md", "no frontmatter"); s.save("_project.md", good);
    const { versions } = await s.history("_project.md");
    expect((await s.restore("_project.md", versions[1].commit)).json().message).toMatch(/would disappear/);
    expect(s.read("_project.md")).toBe(good);
  });

  it("saves .txt only; a file changed meanwhile answers 409 and stays as it is", async () => {
    const s = await kept();
    s.save("a.txt", "one"); s.save("b.md", "one");
    expect((await s.edit("a.txt", "two", "one")).statusCode).toBe(200);
    expect(s.read("a.txt")).toBe("two");
    expect((await s.history("a.txt")).versions[0]).toMatchObject({ by: "Mainiak", current: true });
    expect(s.git("status", "--porcelain")).toBe("");
    expect((await s.edit("a.txt", "three", "one")).statusCode).toBe(409);
    expect(s.read("a.txt")).toBe("two");
    expect((await s.edit("b.md", "two", "one")).statusCode).toBe(400);
    expect((await s.edit("none.txt", "x", "")).statusCode).toBe(400);
  });

  it("keeps CRLF and the byte order mark, and leaves a file alone that is not UTF-8", async () => {
    const s = await kept();
    s.save("w.txt", "\uFEFFa\r\nb\r\n"); s.save("latin.txt", Buffer.from([0x63, 0xe9]));
    expect((await s.edit("w.txt", "a\nb\nc\n", "a\nb\n")).statusCode).toBe(200);
    expect(s.read("w.txt")).toBe("\uFEFFa\r\nb\r\nc\r\n");
    expect((await s.edit("latin.txt", "x", "c\uFFFD")).json().message).toMatch(/not UTF-8/);
    expect(readFileSync(s.at("latin.txt"))).toEqual(Buffer.from([0x63, 0xe9]));
  });
});
