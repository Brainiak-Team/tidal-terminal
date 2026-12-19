import { afterEach, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { buildApp, type StreamMessage } from "../../server/app.ts";
import { resolveConfig } from "../../server/config.ts";
import { Bridge, IdentityBridge, type Message } from "../../server/ghostly/bridge.ts";
import { ManagedDaemon } from "../../server/ghostly/daemon.ts";
import { DaemonConnection } from "../../server/ghostly/client.ts";
import { Metrics } from "../../server/metrics.ts";
import { FakeStatus, waitingOn, type AgentView } from "../../server/standing.ts";
import { openDb, Settings } from "../../server/state.ts";
import { FAKE_BIN, tempHome, until } from "./helpers.ts";

const LOGIN = "mainiak@example.com";
const H = { "tailscale-user-login": LOGIN };
const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => { while (cleanups.length) await cleanups.pop()!(); });

const card = { kind: "buttons" as const, id: "ask-1", buttons: [{ id: "a", label: "A · Seal" }, { id: "b", label: "B · Hold" }] };
const msg = (from: string, extra: Partial<Message> = {}): Message => ({ id: Math.random().toString(36).slice(2), chat: "c1", from, text: "x", timestamp: 0, delivery: null, nick: null, ...extra });

describe("waitingOn (D1)", () => {
  it("is the newest unanswered card from the agent", () => {
    const c = msg("peer", { card });
    expect(waitingOn([msg("me"), c])).toBe(c.id);
    expect(waitingOn([msg("me"), c, msg("peer")])).toBe(c.id);
  });
  it("is cleared by any message of mine after it, a press or a reply", () => {
    expect(waitingOn([msg("peer", { card }), msg("me", { press: { messageId: "x", button: "a", label: "A" } })])).toBeNull();
    expect(waitingOn([msg("peer", { card }), msg("me")])).toBeNull();
  });
  it("is cleared by buttons the agent closed or marked chosen", () => {
    expect(waitingOn([msg("peer", { card: { ...card, chosen: "a" } })])).toBeNull();
    expect(waitingOn([msg("peer", { card: { ...card, closed: true } })])).toBeNull();
    expect(waitingOn([])).toBeNull();
  });
});

async function setup() {
  const t = tempHome("work");
  const config = resolveConfig({
    allowedLogin: LOGIN, dev: true,
    ghostly: { bin: FAKE_BIN, home: t.home, identities: [{ id: "work", profile: "work" }] },
    standing: { identity: "work", agents: [{ id: "alleniak", glyph: "al", chat: "c1" }, { id: "regalis", glyph: "re", chat: "c2" }] },
  }, t.home);
  const db = openDb(":memory:");
  const bridge = new Bridge();
  const daemon = new ManagedDaemon({ bin: FAKE_BIN, home: t.home, profile: "work", backoffMs: 100 });
  bridge.add(new IdentityBridge("work", daemon, new Settings(db)));
  const status = new FakeStatus();
  const app = await buildApp({ config, db, bridge, metrics: new Metrics(db), status });
  cleanups.push(t.done, () => bridge.stop(), () => app.close());
  await app.listen({ host: "127.0.0.1", port: 0 });
  await bridge.start();
  await until(() => bridge.status()[0].connected, 10_000, "connected");
  const port = (app.server.address() as { port: number }).port;
  const raw = await DaemonConnection.open(daemon.socket!, daemon.profileDir);
  cleanups.push(() => raw.close());
  const agents = async () => (await app.inject({ url: "/api/agents", headers: H })).json().agents as AgentView[];
  const light = async (id: string) => (await agents()).find((a) => a.id === id)!.light;
  return { app, bridge, daemon, raw, status, port, db, agents, light };
}

describe("standing chats and the strip", () => {
  it("lists agents with lights; the glyph down when the work identity is away", async () => {
    const { agents, bridge } = await setup();
    expect((await agents()).map((a) => [a.id, a.glyph, a.light, a.state, a.unread])).toEqual([["alleniak", "al", "idle", "awake", false], ["regalis", "re", "idle", "awake", false]]);
    await bridge.get("work").stop();
    await until(async () => (await agents()).every((a) => a.state === "down" && a.light === "idle"), 5000, "down");
  });

  it("P1 D9: blockage outranks waiting, waiting outranks working; sleeping and down from the source", async () => {
    const { app, raw, status, light, agents } = await setup();
    const dev = (agent: string, flag: string, on: boolean) => app.inject({ method: "POST", url: "/api/dev/working", headers: H, payload: { agent, flag, working: on } });
    await dev("alleniak", "working", true);
    await raw.call("test.receive", { chat: "c1", text: "Seal?", card });
    await until(async () => (await light("alleniak")) === "waiting", 5000, "waiting");
    await dev("alleniak", "blocked", true);
    expect(await light("alleniak")).toBe("blockage");
    status.set("regalis", true, "asleep");
    expect((await agents()).find((a) => a.id === "regalis")!.state).toBe("sleeping");
    status.set("regalis", true, "down");
    expect((await agents()).find((a) => a.id === "regalis")).toMatchObject({ state: "down", light: "idle" });
  });

  it("P1 D9 unread: set by a new agent message, cleared by seen; history at first sight counts as seen", async () => {
    const { app, raw, agents } = await setup();
    const unread = async () => (await agents()).find((a) => a.id === "alleniak")!.unread;
    await raw.call("test.receive", { chat: "c1", text: "hello" });
    await until(unread, 5000, "unread");
    await app.inject({ method: "POST", url: "/api/agents/alleniak/seen", headers: H });
    expect(await unread()).toBe(false);
    await raw.call("test.receive", { chat: "c1", text: "again" });
    await until(unread, 5000, "unread again");
    expect((await app.inject({ method: "POST", url: "/api/agents/ghost/seen", headers: H })).statusCode).toBe(404);
  });

  it("P1 D13: clients connected are passed to the status source", async () => {
    const { port, status } = await setup();
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, { headers: H });
    await new Promise((r) => ws.on("open", r));
    await until(() => status.watchers === 1, 5000, "watching");
    ws.close();
    await until(() => status.watchers === 0, 5000, "stopped watching");
  });

  it("T18: saves the strip order on the server and keeps it whole", async () => {
    const { app, agents } = await setup();
    const put = await app.inject({ method: "PUT", url: "/api/strip", headers: H, payload: { order: ["regalis", "ghost", "regalis"] } });
    expect(put.json()).toEqual({ order: ["regalis", "alleniak"] });
    expect((await agents()).map((a) => a.id)).toEqual(["regalis", "alleniak"]);
    expect((await app.inject({ method: "PUT", url: "/api/strip", headers: H, payload: { order: "x" } })).statusCode).toBe(400);
  });

  it("T19: working from the status source; waiting set by a card and cleared by a press", async () => {
    const { app, raw, light } = await setup();
    await app.inject({ method: "POST", url: "/api/dev/working", headers: H, payload: { agent: "alleniak", working: true } });
    expect(await light("alleniak")).toBe("working");
    const { messageId } = await raw.call<{ messageId: string }>("test.receive", { chat: "c1", text: "Seal?", card });
    await until(async () => (await light("alleniak")) === "waiting", 5000, "waiting");
    expect(await light("regalis")).toBe("idle");
    const press = await app.inject({ method: "POST", url: "/api/identities/work/chats/c1/press", headers: H, payload: { message: messageId, button: "a" } });
    expect(press.json()).toMatchObject({ button: "a", label: "A · Seal" });
    await until(async () => (await light("alleniak")) === "working", 5000, "cleared");
    const history = (await app.inject({ url: "/api/identities/work/chats/c1/history", headers: H })).json().messages as Message[];
    expect(history.at(-2)).toMatchObject({ card: { kind: "buttons" } });
    expect(history.at(-1)).toMatchObject({ from: "me", press: { messageId, button: "a" } });
  });

  it("pushes strip changes on the stream", async () => {
    const { port, status } = await setup();
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, { headers: H });
    const got: StreamMessage[] = [];
    ws.on("message", (d) => got.push(JSON.parse(d.toString())));
    cleanups.push(() => ws.close());
    await until(() => got.some((m) => m.type === "agents"), 5000, "first agents");
    status.set("regalis", true);
    await until(() => got.some((m) => m.type === "agents" && m.agents.some((a) => a.id === "regalis" && a.light === "working")), 5000, "working pushed");
  });

  it("T20: uploads a file and a voice note, and serves files with ranges", async () => {
    const { app, raw } = await setup();
    const up = await app.inject({ method: "POST", url: "/api/identities/work/chats/c1/files?name=../../note.txt", headers: { ...H, "content-type": "text/plain" }, payload: "hello tidal" });
    expect(up.statusCode).toBe(200);
    expect(up.json().file).toMatchObject({ name: "note.txt", mime: "text/plain", size: 11 });
    const voice = await app.inject({ method: "POST", url: "/api/identities/work/chats/c1/files?name=v.webm&voice=1", headers: { ...H, "content-type": "audio/webm" }, payload: Buffer.alloc(64, 1) });
    expect(voice.json().file).toMatchObject({ mime: "audio/webm", voice: { duration: 1000 } });
    const empty = await app.inject({ method: "POST", url: "/api/identities/work/chats/c1/files?name=x", headers: { ...H, "content-type": "text/plain" }, payload: "" });
    expect(empty.statusCode).toBe(400);

    const got = await app.inject({ url: `/api/identities/work/files/${up.json().file.id}?mime=text/html&name=note.txt`, headers: H });
    expect(got.body).toBe("hello tidal");
    expect(got.headers["content-disposition"]).toMatch(/^attachment/);
    expect(got.headers["x-content-type-options"]).toBe("nosniff");

    // A received picture: inline, and a byte range as the phone's player asks.
    await raw.call("test.receive", { chat: "c1", text: "p.png", file: { id: "c1-in-1", name: "p.png", size: 10, mime: "image/png" }, bytes: Buffer.from("0123456789").toString("base64") });
    const part = await app.inject({ url: "/api/identities/work/files/c1-in-1?mime=image/png", headers: { ...H, range: "bytes=2-5" } });
    expect(part.statusCode).toBe(206);
    expect(part.body).toBe("2345");
    expect(part.headers["content-range"]).toBe("bytes 2-5/10");
    expect(part.headers["content-disposition"]).toMatch(/^inline/);
    expect((await app.inject({ url: "/api/identities/work/files/nope", headers: H })).statusCode).toBeGreaterThanOrEqual(400);
  });
});
