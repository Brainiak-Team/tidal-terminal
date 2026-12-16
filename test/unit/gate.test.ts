import { describe, expect, it } from "vitest";
import Fastify from "fastify";
import { installGate, judge, LOGIN_HEADER } from "../../server/gate.ts";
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
