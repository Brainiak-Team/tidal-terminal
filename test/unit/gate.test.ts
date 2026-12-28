import { describe, expect, it } from "vitest";
import Fastify from "fastify";
import fastifyWebsocket from "@fastify/websocket";
import { WebSocket } from "ws";
import { foreign, installGate, judge, LOGIN_HEADER } from "../../server/gate.ts";
import { openDb } from "../../server/state.ts";

const proxies = ["127.0.0.1", "::1"];

describe("judge", () => {
  it("lets in the allowed login from a trusted proxy", () => {
    expect(judge("127.0.0.1", "mainiak@example.com", "Mainiak@example.com", proxies)).toEqual({ ok: true, login: "mainiak@example.com" });
  });
  it("refuses an untrusted peer even with the right header", () => {
    expect(judge("100.64.0.9", "mainiak@example.com", "mainiak@example.com", proxies)).toEqual({ ok: false, reason: "untrusted-peer" });
  });
  it("refuses a missing or empty identity", () => {
    expect(judge("127.0.0.1", undefined, "mainiak@example.com", proxies)).toEqual({ ok: false, reason: "no-identity" });
    expect(judge("127.0.0.1", "  ", "mainiak@example.com", proxies)).toEqual({ ok: false, reason: "no-identity" });
    expect(judge("127.0.0.1", ["a", "b"], "mainiak@example.com", proxies)).toEqual({ ok: false, reason: "no-identity" });
  });
  it("refuses any other login", () => {
    expect(judge("::1", "someone@example.com", "mainiak@example.com", proxies)).toEqual({ ok: false, reason: "wrong-identity" });
  });
});

describe("other pages' requests (1.0.0 item 24)", () => {
  const own = "https://tidal.example:8443", preview = "https://tidal.example:9443";
  const from = (headers: Record<string, string>, method = "GET", url = "/api/health") => foreign({ method, url, headers }, own);
  it("takes only its own address as Origin", () => {
    expect(from({ origin: own }, "POST")).toBe(false);
    for (const origin of [preview, "null", "https://elsewhere.example", "http://tidal.example:8443", `${own}.elsewhere.example`]) expect(from({ origin }, "POST"), origin).toBe(true);
    expect(from({ origin: preview, "sec-fetch-site": "same-origin" })).toBe(true);
  });
  it("without Origin, goes by what the browser says of the page", () => {
    expect(from({})).toBe(false);
    for (const site of ["same-origin", "none"]) expect(from({ "sec-fetch-site": site }), site).toBe(false);
    for (const site of ["same-site", "cross-site"]) expect(from({ "sec-fetch-site": site, "sec-fetch-mode": "no-cors", "sec-fetch-dest": "image" }), site).toBe(true);
  });
  it("lets a link open Tidal, but not in a frame, and not the API", () => {
    const link = { "sec-fetch-site": "cross-site", "sec-fetch-mode": "navigate", "sec-fetch-dest": "document" };
    expect(from(link, "GET", "/")).toBe(false);
    expect(from({ ...link, "sec-fetch-dest": "iframe" }, "GET", "/")).toBe(true);
    for (const url of ["/api/chats", "/%61pi/chats", "//api/chats", "/ws", "/%"]) expect(from(link, "GET", url), url).toBe(true);
  });
  it("without a configured address, its own is the host asked for", () => {
    expect(foreign({ method: "POST", url: "/", headers: { host: "localhost:5000", origin: "http://localhost:5000" } }, null)).toBe(false);
    expect(foreign({ method: "POST", url: "/", headers: { host: "localhost:5000", origin: "http://localhost:5001" } }, null)).toBe(true);
  });
  it("refuses requests and streams alike, and logs them", async () => {
    const db = openDb(":memory:"), app = Fastify();
    installGate(app, { allowedLogin: "mainiak@example.com", trustedProxies: proxies, db, own: { address: own } });
    await app.register(fastifyWebsocket);
    app.post("/api/x", async () => ({ ok: true }));
    app.get("/ws", { websocket: true }, (socket) => socket.send("in"));
    await app.listen({ host: "127.0.0.1", port: 0 });
    const port = (app.server.address() as { port: number }).port;
    const post = (origin: string) => app.inject({ method: "POST", url: "/api/x", headers: { [LOGIN_HEADER]: "mainiak@example.com", origin } }).then((r) => r.statusCode);
    expect([await post(own), await post(preview)]).toEqual([200, 403]);
    const stream = (origin: string) => new Promise<string>((done) => {
      const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, { origin, headers: { [LOGIN_HEADER]: "mainiak@example.com" } });
      ws.on("message", (m) => { done(String(m)); ws.close(); });
      ws.on("unexpected-response", (_req, res) => { done(String(res.statusCode)); ws.terminate(); });
      ws.on("error", () => {});
    });
    expect([await stream(own), await stream(preview)]).toEqual(["in", "403"]);
    expect(db.prepare("SELECT path, reason FROM gate_log ORDER BY id").all()).toEqual([{ path: "/api/x", reason: "other-page" }, { path: "/ws", reason: "other-page" }]);
    await app.close();
  });
});

describe("installGate", () => {
  it("answers 403 and logs the refusal; passes the allowed login", async () => {
    const db = openDb(":memory:");
    const app = Fastify();
    installGate(app, { allowedLogin: "mainiak@example.com", trustedProxies: proxies, db });
    app.get("/x", async () => ({ ok: true }));
    // light-my-request connects from 127.0.0.1
    const refused = await app.inject({ url: "/x", headers: { [LOGIN_HEADER]: "intruder@example.com" } });
    expect(refused.statusCode).toBe(403);
    const none = await app.inject({ url: "/x" });
    expect(none.statusCode).toBe(403);
    const allowed = await app.inject({ url: "/x", headers: { [LOGIN_HEADER]: "mainiak@example.com" } });
    expect(allowed.statusCode).toBe(200);
    const log = db.prepare("SELECT login, path, reason FROM gate_log ORDER BY id").all();
    expect(log).toEqual([
      { login: "intruder@example.com", path: "/x", reason: "wrong-identity" },
      { login: null, path: "/x", reason: "no-identity" },
    ]);
    await app.close();
  });
});
