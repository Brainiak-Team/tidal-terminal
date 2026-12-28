import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdirSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { join, resolve } from "node:path";
import puppeteer, { type Browser, type Page } from "puppeteer-core";
import type { FastifyInstance } from "fastify";
import { buildApp } from "../../server/app.ts";
import { ChatStore, type ChatControl } from "../../server/chats.ts";
import { resolveConfig } from "../../server/config.ts";
import { Bridge, IdentityBridge } from "../../server/ghostly/bridge.ts";
import { ManagedDaemon } from "../../server/ghostly/daemon.ts";
import { Metrics } from "../../server/metrics.ts";
import { PanelStore } from "../../server/panel.ts";
import { buildPreviews, Previews } from "../../server/previews.ts";
import { ProjectStore } from "../../server/projects.ts";
import { FakeStatus } from "../../server/standing.ts";
import { openDb, Settings, type Db } from "../../server/state.ts";
import { SwitchStore } from "../../server/switches.ts";
import { serveProxy } from "../live/serve-proxy.ts";
import { FAKE_BIN, tempHome, until } from "../unit/helpers.ts";

/** 1.0.0 item 24 in the built app: the button, and a hostile page that tries to reach Tidal. Screenshots: test-output/r2. */
const LOGIN = "mainiak@example.com", OUT = resolve(import.meta.dirname, "../../test-output/r2");
let t: ReturnType<typeof tempHome>, db: Db, app: FastifyInstance, pages: FastifyInstance, bridge: Bridge, browser: Browser;
let tidal: { server: Server; port: number }, second: { server: Server; port: number }, base: string;
const free = () => new Promise<number>((done) => { const s = createServer().listen(0, "127.0.0.1", () => { const { port } = s.address() as { port: number }; s.close(() => done(port)); }); });
const site = (...p: string[]) => join(t.home, "mirrors", "alleniak", ".tidal", "previews", "Tidal Terminal", "Landing page", ...p);

const HTML = (heading: string) => `<!doctype html><title>Landing</title><meta name="viewport" content="width=device-width"><style>body{margin:0;font:32px sans-serif;background:#0b6e6e;color:#fff;padding:80px}h1{font-size:96px;margin:0 0 24px}</style><h1>${heading}</h1><p>A finished page.</p><script type="module" src="./app.js"></script>`;
/** What a page's code could try, each one's outcome written into the page. */
const HOSTILE = () => `const tidal = ${JSON.stringify(base)}, out = {};
const tried = (name, p) => p.then((r) => { out[name] = r; }, () => { out[name] = "refused"; });
await Promise.all([
  tried("read", fetch(tidal + "/api/status").then((r) => r.status)),
  tried("write", fetch(tidal + "/api/identities/work/chats/p1/send", { method: "POST", mode: "no-cors", headers: { "content-type": "text/plain" }, body: "{}" }).then((r) => r.type)),
  tried("stream", new Promise((ok, no) => { const ws = new WebSocket(tidal.replace("http", "ws") + "/ws"); ws.onopen = () => ok("open"); ws.onerror = no; })),
]);
document.documentElement.dataset.out = JSON.stringify(out);`;

beforeAll(async () => {
  mkdirSync(OUT, { recursive: true });
  t = tempHome("work");
  const port = await free(), pagesPort = await free();
  tidal = await serveProxy(port, LOGIN);
  second = await serveProxy(pagesPort, LOGIN);
  base = `http://127.0.0.1:${tidal.port}`;
  const address = `http://127.0.0.1:${second.port}`;
  const config = resolveConfig({ allowedLogin: LOGIN, dev: true, address: base, previews: { port: pagesPort, address }, ghostly: { bin: FAKE_BIN, home: t.home, identities: [{ id: "work", profile: "work" }] }, standing: { identity: "work", agents: [{ id: "alleniak", glyph: "al", chat: "c1" }] } }, t.home);
  writeFileSync(join(t.home, "profiles", "work", "fake-state.json"), JSON.stringify({ seq: 0, journal: [], chats: ["c1", "p1"].map((id) => ({ id, name: id, live: true, lastMessageAt: null, pairing: null })), messages: [] }));
  db = openDb(":memory:");
  const store = new ProjectStore(join(t.home, "Projects"));
  store.init();
  store.create("Tidal Terminal", { body: "One page for every agent." });
  const switches = new SwitchStore(db, () => store.list());
  switches.add("Tidal Terminal", "alleniak");
  switches.set("Tidal Terminal", "alleniak", "direct");
  const control: ChatControl = { open: async () => ({ chat: "p1", agentChat: "a1" }), wire: async () => {}, unwire: async () => {}, rename: async () => {}, remove: async () => {}, send: async () => {}, lastMessages: async () => new Map() };
  const chats = new ChatStore(db, control, switches, store);
  await chats.create("Tidal Terminal", "alleniak", "Build");
  const panel = new PanelStore(db, store);
  panel.standing = () => ["alleniak"];
  bridge = new Bridge();
  bridge.add(new IdentityBridge("work", new ManagedDaemon({ bin: FAKE_BIN, home: t.home, profile: "work", backoffMs: 100 }), new Settings(db)));
  const previews = new Previews({ address, dir: (a) => join(t.home, "mirrors", a), agents: () => ["alleniak"], store, switches });
  pages = buildPreviews(previews, { allowedLogin: LOGIN, trustedProxies: config.trustedProxies, db, address: base });
  app = await buildApp({ config, db, bridge, metrics: new Metrics(db), status: new FakeStatus(), previews, webDir: resolve(import.meta.dirname, "../../web/dist"), switches: { store, switches, chats, panel } });
  await app.listen({ host: "127.0.0.1", port });
  await pages.listen({ host: "127.0.0.1", port: pagesPort });
  previews.up = true;
  await bridge.start();
  await until(() => bridge.status()[0].connected, 10_000, "connected");
  mkdirSync(site(), { recursive: true });
  writeFileSync(site("index.html"), HTML("Lighthouse"));
  writeFileSync(site("app.js"), HOSTILE());
  browser = await puppeteer.launch({ executablePath: process.env.CHROMIUM ?? "/usr/bin/chromium", headless: true, args: ["--no-sandbox"] });
}, 60_000);
afterAll(async () => { await browser?.close(); tidal?.server.close(); second?.server.close(); await bridge?.stop(); await pages?.close(); await app?.close(); t?.done(); });

async function open(width: number, height: number, touch = false): Promise<Page> {
  const page = await browser.newPage();
  page.setDefaultTimeout(8000);
  await page.setViewport({ width, height, hasTouch: touch, isMobile: touch });
  await page.goto(base, { waitUntil: "load" });
  await page.evaluate(() => localStorage.setItem("tidal.agent", "pc:p1"));
  await page.reload({ waitUntil: "load" });
  return page;
}
/** The page in the button: its heading, once its own code has run. */
const drawn = async (page: Page, heading: string) => until(async () => {
  for (const f of page.frames()) if (f !== page.mainFrame()) {
    const seen = await f.evaluate(() => ({ h: document.querySelector("h1")?.textContent, out: document.documentElement.dataset.out })).catch(() => null);
    if (seen?.h === heading && seen.out) return JSON.parse(seen.out) as Record<string, unknown>;
  }
  return null;
}, 15_000, `the picture of ${heading}`);

describe("page previews (1.0.0 item 24)", () => {
  it("laptop: the button is the page itself with its build time, follows a new build, and opens the page", async () => {
    const page = await open(1440, 900);
    await page.waitForSelector('[data-testid="preview"]');
    await drawn(page, "Lighthouse");
    expect(await page.$eval('[data-testid="preview"]', (e) => (e as HTMLElement).innerText)).toMatch(/Landing page\s+built \w+ \d+, \d+:\d\d.*\s+alleniak/);
    await page.screenshot({ path: join(OUT, "i24-laptop.png") });
    writeFileSync(site("index.html"), HTML("Lighthouse 2"));
    await drawn(page, "Lighthouse 2");
    await page.click('[data-testid="preview"]');
    const tab = (await (await browser.waitForTarget((x) => x.type() === "page" && x.url().includes("/Landing%20page/"), { timeout: 8000 })).page())!;
    await tab.waitForSelector("h1");
    expect(tab.url()).toBe(`http://127.0.0.1:${second.port}/alleniak/Tidal%20Terminal/Landing%20page/`);
    await tab.close(); await page.close();
  });
  it("a page's code reaches nothing in Tidal, in the button or opened", async () => {
    const refused = { read: "refused", stream: "refused" };
    const page = await open(1440, 900);
    expect(await drawn(page, "Lighthouse 2")).toMatchObject(refused);
    await page.goto(`http://127.0.0.1:${second.port}/alleniak/Tidal%20Terminal/Landing%20page/`);
    expect(JSON.parse(await page.waitForFunction(() => document.documentElement.dataset.out).then((h) => h.jsonValue()) as string)).toMatchObject(refused);
    const log = db.prepare("SELECT DISTINCT path FROM gate_log WHERE reason = 'other-page' ORDER BY path").all().map((r) => (r as { path: string }).path);
    expect(log).toEqual(["/api/identities/work/chats/p1/send", "/api/status", "/ws"]);
    await page.close();
  });
  it("phone: the button is in the panel and fits", async () => {
    const page = await open(390, 844, true);
    await page.waitForSelector('[data-testid="panel-open"], [aria-label="Open panel"], [data-testid="panel-toggle"]').then((b) => b!.tap());
    await page.waitForSelector('[data-testid="preview"]');
    await drawn(page, "Lighthouse 2");
    await page.waitForFunction(() => document.querySelector('[data-testid="panel"]')!.getBoundingClientRect().right <= innerWidth + 1); // the panel slides in
    const box = await page.$eval('[data-testid="preview"]', (e) => { const r = e.getBoundingClientRect(); return { left: r.left, right: r.right, bottom: r.bottom }; });
    expect(box.left).toBeGreaterThanOrEqual(0); expect(box.right).toBeLessThanOrEqual(390); expect(box.bottom).toBeLessThanOrEqual(844);
    await page.screenshot({ path: join(OUT, "i24-phone.png") });
    await page.close();
  });
});
