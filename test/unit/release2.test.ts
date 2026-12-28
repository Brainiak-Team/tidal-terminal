import { afterEach, describe, expect, it } from "vitest";
import { join } from "node:path";
import Database from "better-sqlite3";
import { buildApp } from "../../server/app.ts";
import { resolveConfig } from "../../server/config.ts";
import { Bridge, IdentityBridge } from "../../server/ghostly/bridge.ts";
import { DaemonConnection } from "../../server/ghostly/client.ts";
import { ManagedDaemon } from "../../server/ghostly/daemon.ts";
import { Metrics, renderNote, summarise } from "../../server/metrics.ts";
import { openDb, SCHEMA_VERSION, Settings } from "../../server/state.ts";
import { FAKE_BIN, tempHome, until } from "./helpers.ts";

/** Release 2 (Send Feedback), server side: T1–T5. */
const LOGIN = "mainiak@example.com";
const H = { "tailscale-user-login": LOGIN };
const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => { while (cleanups.length) await cleanups.pop()!(); });

async function setup() {
  const t = tempHome("a");
  const config = resolveConfig({ allowedLogin: LOGIN, ghostly: { bin: FAKE_BIN, home: t.home, identities: [{ id: "a", profile: "a" }] } }, t.home);
  const db = openDb(":memory:");
  const bridge = new Bridge();
  const daemon = new ManagedDaemon({ bin: FAKE_BIN, home: t.home, profile: "a", backoffMs: 100 });
  bridge.add(new IdentityBridge("a", daemon, new Settings(db)));
  const metrics = new Metrics(db);
  const app = await buildApp({ config, db, bridge, metrics });
  cleanups.push(t.done, () => bridge.stop(), () => app.close());
  await app.listen({ host: "127.0.0.1", port: 0 });
  await bridge.start();
  await until(() => bridge.status()[0].connected, 10_000, "connected");
  const direct = await DaemonConnection.open(daemon.socket!, daemon.profileDir);
  cleanups.push(() => direct.close());
  return { app, bridge, metrics, direct };
}

const events = (metrics: Metrics) => metrics.events(0, Date.now() + 1000);

describe("T1 bridge history: reactions", () => {
  it("passes reactions through and leaves messages without them unchanged", async () => {
    const { bridge, direct } = await setup();
    const a = bridge.get("a");
    const sent = await a.send("c1", "hello");
    await a.send("c1", "plain");
    await direct.call("test.react", { chat: "c1", message: sent.messageId, emoji: "👀" });
    await direct.call("test.react", { chat: "c1", message: sent.messageId, emoji: "👍" });
    const [first, second] = await a.history("c1");
    expect(first.reactions).toEqual([{ by: "peer-key", emoji: "👀", at: expect.any(Number) }, { by: "peer-key", emoji: "👍", at: expect.any(Number) }]);
    expect(second).not.toHaveProperty("reactions");
    expect(Object.keys(second).sort()).toEqual(["chat", "delivery", "from", "id", "nick", "text", "timestamp"]);
  });
});

describe("T2 retry", () => {
  it("retries a failed message under the same id, refreshes, and 404s an unknown identity", async () => {
    const { app, bridge, metrics } = await setup();
    const sent = (await app.inject({ method: "POST", url: "/api/identities/a/chats/c1/send", headers: H, payload: { text: "hi #fail" } })).json();
    await until(async () => (await bridge.get("a").history("c1")).at(-1)?.delivery === "failed", 5000, "failed");
    expect(events(metrics).map((e) => e.kind).sort()).toEqual(["failed", "out"]); // the failure's event can overtake the send's answer on a busy machine

    const r = await app.inject({ method: "POST", url: `/api/identities/a/chats/c1/messages/${sent.messageId}/retry`, headers: H });
    expect(r.statusCode).toBe(200);
    expect(r.json()).toEqual({ chat: "c1", messageId: sent.messageId });
    await until(async () => (await bridge.get("a").history("c1")).at(-1)?.delivery === "delivered", 5000, "delivered after retry");
    const history = await bridge.get("a").history("c1");
    expect(history).toHaveLength(1); // one message, sent once more: no duplicate

    // A delivered message is refused by the daemon; an unknown identity is a 404.
    const again = await app.inject({ method: "POST", url: `/api/identities/a/chats/c1/messages/${sent.messageId}/retry`, headers: H });
    expect(again.statusCode).toBeGreaterThanOrEqual(500); // the existing error handler: a daemon refusal is a server error
    expect(again.json().message).toMatch(/delivered/); // routes predate setErrorHandler, so Fastify's default handler answers
    expect((await app.inject({ method: "POST", url: `/api/identities/zz/chats/c1/messages/x/retry`, headers: H })).statusCode).toBe(404);
    expect((await app.inject({ method: "POST", url: `/api/identities/a/chats/c1/messages/x/retry` })).statusCode).toBe(403);
  });
});

describe("T3 + T4 send timings", () => {
  it("logs the send call's duration and id on out, and the time since send on delivered", async () => {
    const { app, metrics, direct } = await setup();
    const res = await app.inject({ method: "POST", url: "/api/identities/a/chats/c1/send", headers: H, payload: { text: "ping" } });
    const body = res.json();
    expect(Object.keys(body).sort()).toEqual(["chat", "delivery", "messageId"]); // response shape unchanged
    await until(() => events(metrics).some((e) => e.kind === "delivered"), 5000, "delivered");
    const [out, delivered] = events(metrics);
    expect(out).toMatchObject({ kind: "out", exchange: "c1", detail: body.messageId, ms: expect.any(Number) });
    expect(out.ms).toBeGreaterThanOrEqual(0);
    expect(delivered).toMatchObject({ kind: "delivered", exchange: "c1", detail: body.messageId, ms: expect.any(Number) });
    expect(delivered.ms).toBeGreaterThanOrEqual(15); // the fake delivers ~20 ms after the send

    // A delivery for a message this server did not send still logs, without a time.
    await direct.call("test.receive", { chat: "c1", text: "x" });
    const before = events(metrics).length;
    const conn = direct as unknown as { call: (m: string, p: unknown) => Promise<unknown> };
    await conn.call("chat.send", { chat: "c1", text: "sent elsewhere" });
    await until(() => events(metrics).filter((e) => e.kind === "delivered").length === 2, 5000, "second delivered");
    const other = events(metrics).slice(before).find((e) => e.kind === "delivered")!;
    expect(other.ms).toBeNull();
  });
});

describe("T5 migration", () => {
  it("adds ms to an old database, keeps its rows, and the weekly note is unchanged", () => {
    const t = tempHome();
    try {
      const file = join(t.home, "old.db");
      // A v0.2.2 database: three migrations, one metric row.
      const old = new Database(file);
      old.exec(`CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at INTEGER NOT NULL);
        CREATE TABLE metric_events (id INTEGER PRIMARY KEY, at INTEGER NOT NULL, channel TEXT NOT NULL, identity TEXT NOT NULL, kind TEXT NOT NULL, exchange TEXT, tokens INTEGER, ok INTEGER NOT NULL DEFAULT 1, detail TEXT);
        CREATE INDEX metric_events_at ON metric_events(at);
        CREATE TABLE gate_log (id INTEGER PRIMARY KEY, at INTEGER NOT NULL, peer TEXT, login TEXT, path TEXT, reason TEXT NOT NULL);
        INSERT INTO metric_events (at, channel, identity, kind, exchange) VALUES (1000, 'tidal', 'a', 'out', 'c1');`);
      old.pragma("user_version = 3");
      old.close();

      const db = openDb(file);
      expect(db.pragma("user_version", { simple: true })).toBe(SCHEMA_VERSION);
      const metrics = new Metrics(db);
      metrics.log({ channel: "tidal", identity: "a", kind: "in", exchange: "c1", at: 3000, ms: 5 });
      const rows = metrics.events(0, 10_000);
      expect(rows.map((r) => [r.kind, r.ms])).toEqual([["out", null], ["in", 5]]);
      // The note reads the same with or without ms.
      const bare = rows.map(({ ms: _ms, ...r }) => ({ ...r, ms: null }));
      expect(renderNote(summarise(rows), 0, 10_000)).toBe(renderNote(summarise(bare), 0, 10_000));
      db.close();
    } finally { t.done(); }
  });
});
