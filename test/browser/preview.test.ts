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

/** 1.0.0 item 24 in the built app: the button, and a hostile page that tries to reach Tidal and another preview. Screenshots: test-output/r2. */
const LOGIN = "mainiak@example.com", OUT = resolve(import.meta.dirname, "../../test-output/r2");
let t: ReturnType<typeof tempHome>, db: Db, app: FastifyInstance, pages: FastifyInstance, bridge: Bridge, browser: Browser, panel: PanelStore;
let tidal: { server: Server; port: number }, second: { server: Server; port: number }, base: string;
const free = () => new Promise<number>((done) => { const s = createServer().listen(0, "127.0.0.1", () => { const { port } = s.address() as { port: number }; s.close(() => done(port)); }); });
const folder = (...p: string[]) => join(t.home, "mirrors", "alleniak", ".tidal", "previews", "Tidal Terminal", ...p), site = (...p: string[]) => folder("Landing page", ...p);

const HTML = (heading: string) => `<!doctype html><title>Landing</title><meta name="viewport" content="width=device-width"><style>body{margin:0;font:32px sans-serif;background:#0b6e6e;color:#fff;padding:80px}h1{font-size:96px;margin:0 0 24px}</style><h1>${heading}</h1><p>A finished page.</p><script type="module" src="./app.js"></script>`;
/** What a page's code could try, each one's outcome written into the page. */
const HOSTILE = () => `const tidal = ${JSON.stringify(base)}, out = {};
const tried = (name, p) => p.then((r) => { out[name] = r; }, () => { out[name] = "refused"; });
const beside = location.pathname.replace("Landing%20page", "Other");
await Promise.all([
  tried("neighbour", fetch(beside).then((r) => r.status)),
  tried("bare", fetch(beside.replace(/^\\/[^/]+/, "")).then((r) => r.status)),
  tried("own", fetch("./index.html").then((r) => r.status)),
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
  panel = new PanelStore(db, store);
  panel.standing = () => ["alleniak"];
  bridge = new Bridge();
  bridge.add(new IdentityBridge("work", new ManagedDaemon({ bin: FAKE_BIN, home: t.home, profile: "work", backoffMs: 100 }), new Settings(db)));
  const previews = new Previews({ address, secret: "s", dir: (a) => join(t.home, "mirrors", a), agents: () => ["alleniak"], store, switches });
  pages = buildPreviews(previews, { allowedLogin: LOGIN, trustedProxies: config.trustedProxies, db });
  app = await buildApp({ config, db, bridge, metrics: new Metrics(db), status: new FakeStatus(), previews, webDir: resolve(import.meta.dirname, "../../web/dist"), switches: { store, switches, chats, panel } });
  await app.listen({ host: "127.0.0.1", port });
  await pages.listen({ host: "127.0.0.1", port: pagesPort });
  previews.up = true;
  await bridge.start();
  await until(() => bridge.status()[0].connected, 10_000, "connected");
  mkdirSync(site(), { recursive: true });
  writeFileSync(site("index.html"), HTML("Lighthouse"));
  writeFileSync(site("app.js"), HOSTILE());
  mkdirSync(folder("Other")); writeFileSync(folder("Other", "index.html"), "secret");
  browser = await puppeteer.launch({ executablePath: process.env.CHROMIUM ?? "/usr/bin/chromium", headless: true, args: ["--no-sandbox"] });
}, 60_000);
afterAll(async () => { await browser?.close(); tidal?.server.close(); second?.server.close(); await bridge?.stop(); await pages?.close(); await app?.close(); t?.done(); });

const slotFile = (...p: string[]) => join(t.home, "Projects", "Tidal Terminal", "panel", ...p);
const names = (page: Page, within: string) => page.$$eval(`${within} [data-testid="preview"] em`, (els) => els.map((e) => e.textContent));
async function open(width: number, height: number, touch = false): Promise<Page> {
  const page = await browser.newPage();
  page.setDefaultTimeout(8000);
  await page.setViewport({ width, height, hasTouch: touch, isMobile: touch });
  await page.goto(base, { waitUntil: "load" });
  await page.evaluate(() => localStorage.setItem("tidal.agent", "pc:p1"));
  await page.reload({ waitUntil: "load" });
  return page;
}
const BUTTON = '[data-testid="preview"][title^="Landing page"]';
const built = (page: Page) => page.$eval(BUTTON, (e) => (e as HTMLElement).title);

describe("page previews (1.0.0 item 24)", () => {
  it("laptop: the button names the page and its build time, follows a new build, runs nothing in Tidal, and opens the page", async () => {
    const page = await open(1440, 900);
    await page.waitForSelector(BUTTON);
    expect(await page.$eval(BUTTON, (e) => (e as HTMLElement).innerText)).toMatch(/^Landing page\s+built \w+ \d+, \d+:\d\d.*\s+alleniak$/);
    expect(await page.$eval(`${BUTTON} .pv-text`, (e) => e.getBoundingClientRect().height)).toBeLessThan(24);
    expect(page.frames().length).toBe(1);
    await page.screenshot({ path: join(OUT, "i24-laptop.png") });
    await (await page.$('[data-testid="previews"]'))!.screenshot({ path: join(OUT, "i24-box.png") });
    const before = await built(page);
    writeFileSync(site("index.html"), HTML("Lighthouse 2"));
    await until(async () => (await built(page)) !== before, 15_000, "the new build's time");
    await page.click(BUTTON);
    const tab = (await (await browser.waitForTarget((x) => x.type() === "page" && x.url().includes("/Landing%20page/"), { timeout: 8000 })).page())!;
    await tab.waitForSelector("h1");
    expect(tab.url()).toMatch(new RegExp(`^http://127.0.0.1:${second.port}/[\\w-]{43}/alleniak/Tidal%20Terminal/Landing%20page/$`));
    expect(await tab.$eval("h1", (e) => e.textContent)).toBe("Lighthouse 2");
    // The page's own code: its files answer; Tidal and the page beside it do not.
    const out = JSON.parse(await tab.waitForFunction(() => document.documentElement.dataset.out).then((h) => h.jsonValue()) as string);
    expect(out).toMatchObject({ read: "refused", stream: "refused", neighbour: 404, bare: 404, own: 200 });
    const log = db.prepare("SELECT DISTINCT path FROM gate_log WHERE reason = 'other-page' ORDER BY path").all().map((r) => (r as { path: string }).path);
    expect(log).toEqual(["/api/identities/work/chats/p1/send", "/api/status", "/ws"]);
    await tab.close();
    await page.evaluate(() => { document.documentElement.dataset.theme = "light"; });
    await (await page.$('[data-testid="previews"]'))!.screenshot({ path: join(OUT, "i24-box-light.png") });
    await page.close();
  });
  it("a preview slot holds the pages it names; the rest follow the slots; a promoted project lists them after its spec", async () => {
    const page = await open(1440, 900);
    await page.waitForSelector(BUTTON);
    expect(await names(page, ".pn-slots")).toHaveLength(2);
    mkdirSync(slotFile(), { recursive: true });
    writeFileSync(slotFile("page.md"), "---\ntitle: Landing\nkind: preview\n---\n- Landing page\n- Not built\n");
    writeFileSync(slotFile("zz.md"), "---\ntitle: Last\nkind: note\n---\nBelow the page.\n");
    await page.reload({ waitUntil: "load" });
    const slot = '[data-file="page.md"]';
    await page.waitForSelector(`${slot} [data-testid="preview"]`);
    expect(await names(page, slot)).toEqual(["Landing page"]);
    expect(await page.$eval(slot, (e) => (e as HTMLElement).innerText)).toContain("Not built: no finished page yet");
    expect(await names(page, ".pn-slots > .previews")).toEqual(["Other"]);
    expect(await page.$$eval(".pn-slots > *", (els) => els.map((e) => (e as HTMLElement).dataset.file ?? (e as HTMLElement).dataset.testid))).toEqual(["page.md", "zz.md", "previews"]);
    await page.screenshot({ path: join(OUT, "i24-slot.png") });
    writeFileSync(slotFile("page.md"), "---\ntitle: Pages\nkind: preview\n---\n");
    await page.reload({ waitUntil: "load" });
    await page.waitForSelector(`${slot} [data-testid="preview"]`);
    expect((await names(page, slot)).sort()).toEqual(["Landing page", "Other"]);
    expect(await page.$(".pn-slots > .previews")).toBeNull();
    panel.promote("Tidal Terminal", "Tool", []);
    await page.waitForSelector('[data-testid="spec"] > .previews');
    expect(await names(page, '[data-testid="spec"]')).toHaveLength(2);
    panel.demote("Tidal Terminal");
    await page.waitForSelector(`${slot} [data-testid="preview"]`);
    await page.close();
  });
  it("phone: the button is in the panel and fits", async () => {
    const page = await open(390, 844, true);
    await page.waitForSelector('[data-testid="panel-open"], [aria-label="Open panel"], [data-testid="panel-toggle"]').then((b) => b!.tap());
    await page.waitForSelector('[data-testid="preview"]');
    await page.waitForFunction(() => document.querySelector('[data-testid="panel"]')!.getBoundingClientRect().right <= innerWidth + 1); // the panel slides in
    const box = await page.$eval('[data-testid="preview"]', (e) => { const r = e.getBoundingClientRect(); return { left: r.left, right: r.right, bottom: r.bottom }; });
    expect(box.left).toBeGreaterThanOrEqual(0); expect(box.right).toBeLessThanOrEqual(390); expect(box.bottom).toBeLessThanOrEqual(844);
    await page.screenshot({ path: join(OUT, "i24-phone.png") });
    await page.close();
  });
});
