import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { createHmac } from "node:crypto";
import { mkdirSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { FastifyInstance } from "fastify";
import { LOGIN_HEADER } from "../../server/gate.ts";
import { buildPreviews, Previews } from "../../server/previews.ts";
import { ProjectStore } from "../../server/projects.ts";
import { openDb } from "../../server/state.ts";
import { SwitchStore } from "../../server/switches.ts";
import { tempHome } from "./helpers.ts";

/** 1.0.0 item 24: the agents' finished pages. */
const LOGIN = "mainiak@example.com", ADDRESS = "https://tidal.example:9443";
let t: ReturnType<typeof tempHome>, previews: Previews, app: FastifyInstance, switches: SwitchStore;
const at = (...p: string[]) => join(t.home, "mirrors", "alleniak", ".tidal", "previews", ...p);
const put = (path: string, text = "x") => { mkdirSync(dirname(at(path)), { recursive: true }); writeFileSync(at(path), text); };
/** The address of a file in a page's folder, as Tidal hands it out. */
const key = (...page: string[]) => createHmac("sha256", "s").update(JSON.stringify(["alleniak", ...page])).digest("base64url");
const get = (url: string, headers: Record<string, string> = {}, method: "GET" | "HEAD" | "POST" = "GET") => app.inject({ method, url, headers: { [LOGIN_HEADER]: LOGIN, ...headers } });

beforeEach(() => {
  t = tempHome("a");
  const db = openDb(":memory:"), store = new ProjectStore(join(t.home, "Projects"));
  store.init();
  store.create("TT", { body: "" });
  store.create("U", { body: "", parent: "TT" });
  switches = new SwitchStore(db, () => store.list());
  switches.add("TT", "alleniak");
  for (const p of ["TT", "U"]) switches.set(p, "alleniak", "approval");
  previews = new Previews({ address: ADDRESS, secret: "s", dir: (a) => join(t.home, "mirrors", a), agents: () => ["alleniak", "regalis"], store, switches });
  previews.up = true;
  app = buildPreviews(previews, { allowedLogin: LOGIN, trustedProxies: ["127.0.0.1"], db });
});
afterEach(async () => { await app.close(); t.done(); });

describe("the list", () => {
  it("holds each folder with an index.html, under its own project, with the time its copy arrived", async () => {
    const before = Date.now() - 1000;
    put("TT/Landing page/index.html"); put("TT/Landing page/assets/app.js"); put("TT/notes/readme.txt"); put("TT/.hidden/index.html"); put("TT/U/Menu/index.html"); put("TT/U/index.html");
    utimesSync(at("TT/Landing page/index.html"), 1, 1); // a copy that kept its files' old dates
    const { on, pages } = await previews.list("TT");
    expect(on).toBe(true);
    expect(pages).toMatchObject([{ agent: "alleniak", page: "Landing page", url: `${ADDRESS}/${key("TT", "Landing page")}/alleniak/TT/Landing%20page/` }]);
    expect(pages[0]!.builtAt).toBeGreaterThan(before);
    expect((await previews.list("U")).pages.map((p) => p.url)).toEqual([`${ADDRESS}/${key("TT", "U", "Menu")}/alleniak/TT/U/Menu/`]);
  });
  it("moves the time when any file is replaced", async () => {
    put("TT/Site/index.html"); put("TT/Site/a/b.js");
    const first = (await previews.list("TT")).pages[0]!.builtAt;
    await new Promise((r) => setTimeout(r, 30));
    put("TT/Site/a/b.js", "new");
    expect((await previews.list("TT")).pages[0]!.builtAt).toBeGreaterThan(first);
  });
  it("is empty for an agent switched off, an unknown project, and while the server is down", async () => {
    put("TT/Site/index.html");
    expect((await previews.list("Nope")).pages).toEqual([]);
    switches.set("TT", "alleniak", "off");
    expect((await previews.list("TT")).pages).toEqual([]);
    previews.up = false;
    expect(await previews.list("TT")).toEqual({ on: false, pages: [] });
  });
});

describe("the server", () => {
  it("serves a page and its files, to the one login only", async () => {
    put("TT/My site/index.html", "<h1>hi</h1>"); put("TT/My site/app.js", "1"); put("TT/My site/empty.css", "");
    const at = `/${key("TT", "My site")}/alleniak/TT/My%20site`;
    const page = await get(`${at}/`);
    expect([page.statusCode, page.body, page.headers["content-type"]]).toEqual([200, "<h1>hi</h1>", "text/html; charset=utf-8"]);
    expect(page.headers["content-security-policy"]).toBe("frame-ancestors 'self'");
    expect((await get(`${at}/app.js`)).headers["content-type"]).toBe("text/javascript; charset=utf-8");
    expect((await get(`${at}/empty.css`)).statusCode).toBe(200);
    const slash = await get(`${at}?a=1`);
    expect([slash.statusCode, slash.headers.location]).toEqual([302, `${at}/?a=1`]);
    expect((await get(`${at}/`, { [LOGIN_HEADER]: "someone@example.com" })).statusCode).toBe(403);
    expect((await app.inject({ url: `${at}/` })).statusCode).toBe(403);
    expect((await get(`${at}/`, {}, "POST")).statusCode).toBe(404);
  });
  it("serves parts of a file, for video", async () => {
    put("TT/S/v.mp4", "0123456789");
    const part = async (range: string) => { const r = await get(`/${key("TT", "S")}/alleniak/TT/S/v.mp4`, { range }); return [r.statusCode, r.body, r.headers["content-range"]]; };
    expect(await part("bytes=2-4")).toEqual([206, "234", "bytes 2-4/10"]);
    expect(await part("bytes=-3")).toEqual([206, "789", "bytes 7-9/10"]);
    expect((await part("bytes=10-"))[0]).toBe(416);
    const head = await get(`/${key("TT", "S")}/alleniak/TT/S/v.mp4`, {}, "HEAD");
    expect([head.statusCode, head.headers["content-length"], head.body]).toEqual([200, "10", ""]);
  });
  it("never leaves the folder: no links, no dots, no pipes, no unknown agent", async () => {
    put("TT/S/index.html"); put("TT/S/.env", "secret");
    writeFileSync(join(t.home, "secret.txt"), "secret"); mkdirSync(join(t.home, "out")); writeFileSync(join(t.home, "out", "index.html"), "secret");
    symlinkSync(join(t.home, "secret.txt"), at("TT/S/link.txt"));
    symlinkSync(join(t.home, "out"), at("TT/S/dir"));
    symlinkSync(join(t.home, "out"), at("TT/Linked"));
    execFileSync("mkfifo", [at("TT/S/pipe")]);
    for (const path of ["TT/S/link.txt", "TT/S/dir/", "TT/S/dir/index.html", "TT/Linked/", "TT/S/.env", "TT/S/pipe", "TT/S/../../../notes.jsonl", "TT/S/%2e%2e/%2e%2e/x", "TT/S/..%2f..%2fx", "TT/S/%00", "TT/S//index.html", "", "/"]) {
      const r = await get(`/${key("TT", path.startsWith("TT/Linked") ? "Linked" : "S")}/alleniak/${path}`);
      expect([r.statusCode, r.body], path).toEqual([404, "No such page."]);
    }
    expect((await get(`/${key("TT", "S")}/alleniak/TT/S/`)).statusCode).toBe(200); // the key is right; the paths above are not
    const other = createHmac("sha256", "s").update(JSON.stringify(["paludosus", "TT", "S"])).digest("base64url");
    expect((await get(`/${other}/paludosus/TT/S/`)).statusCode).toBe(404);
    expect((await previews.list("TT")).pages.map((p) => p.page)).toEqual(["S"]);
  });
  it("opens a page only with its own key, so one page's code cannot read another", async () => {
    put("TT/S/index.html", "mine"); put("TT/S/sub/more.html", "mine too"); put("TT/Other/index.html", "secret");
    const mine = key("TT", "S");
    expect((await get(`/${mine}/alleniak/TT/S/sub/more.html`)).body).toBe("mine too");
    for (const path of [`${mine}/alleniak/TT/Other/`, `${mine}/alleniak/TT/Other`, `${mine}/alleniak/TT/S/../Other/`, "alleniak/TT/Other/", "x/alleniak/TT/Other/", "/alleniak/TT/Other/", `${mine}/`, mine]) {
      const r = await get(`/${path}`);
      expect([r.statusCode, r.body], path).toEqual([404, "No such page."]);
    }
  });
  it("nor by a link in place of the previews folder itself", async () => {
    mkdirSync(join(t.home, "out", "S"), { recursive: true }); writeFileSync(join(t.home, "out", "S", "index.html"), "secret");
    put("TT/S/index.html"); rmSync(at(), { recursive: true });
    symlinkSync(join(t.home, "out"), at());
    expect((await get(`/${key("S")}/alleniak/S/`)).statusCode).toBe(404);
  });
});
