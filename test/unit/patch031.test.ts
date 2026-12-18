import { afterEach, describe, expect, it } from "vitest";
import { createConnection, type Socket } from "node:net";
import { join } from "node:path";
import { buildApp } from "../../server/app.ts";
import { resolveConfig } from "../../server/config.ts";
import { Bridge, IdentityBridge, type Message } from "../../server/ghostly/bridge.ts";
import { ManagedDaemon } from "../../server/ghostly/daemon.ts";
import { DaemonConnection } from "../../server/ghostly/client.ts";
import { Metrics, renderNote } from "../../server/metrics.ts";
import { RelayServer } from "../../server/relay.ts";
import { RelayStatus, workingOn, type AgentView } from "../../server/standing.ts";
import { openDb, Settings } from "../../server/state.ts";
import { FAKE_BIN, tempHome, until } from "./helpers.ts";

/** Patch 0.3.1: lights from relay traffic (Q1), outs from every client (Q2), relay kind and the note's scope (Q3). */

const LOGIN = "mainiak@example.com";
const H = { "tailscale-user-login": LOGIN };
const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => { while (cleanups.length) await cleanups.pop()!(); });

const msg = (from: string, extra: Partial<Message> = {}): Message => ({ id: Math.random().toString(36).slice(2), chat: "c1", from, text: "x", timestamp: 0, delivery: null, nick: null, ...extra });
const seen = { reactions: [{ by: "peer-key", emoji: "👀", at: 1 }] };

async function appSetup() {
  const t = tempHome("work");
  const config = resolveConfig({
    allowedLogin: LOGIN,
    ghostly: { bin: FAKE_BIN, home: t.home, identities: [{ id: "work", profile: "work" }] },
    standing: { identity: "work", agents: [{ id: "alleniak", glyph: "al", chat: "c1" }, { id: "regalis", glyph: "re", chat: "c2" }] },
  }, t.home);
  const db = openDb(":memory:");
  const bridge = new Bridge();
  const daemon = new ManagedDaemon({ bin: FAKE_BIN, home: t.home, profile: "work", backoffMs: 100 });
  bridge.add(new IdentityBridge("work", daemon, new Settings(db)));
  const status = new RelayStatus(config.standing.agents, new Set());
  const metrics = new Metrics(db);
  const app = await buildApp({ config, db, bridge, metrics, status, otherGraceMs: 100 });
  cleanups.push(t.done, () => bridge.stop(), () => app.close());
  await bridge.start();
  await until(() => bridge.status()[0].connected, 10_000, "connected");
  const raw = await DaemonConnection.open(daemon.socket!, daemon.profileDir);
  cleanups.push(() => raw.close());
  const light = async (id: string) => ((await app.inject({ url: "/api/agents", headers: H })).json().agents as AgentView[]).find((a) => a.id === id)!.light;
  const outs = () => metrics.events(0, Date.now() + 1000).filter((e) => e.kind === "out");
  return { app, raw, light, metrics, outs };
}

/** A line-JSON client for the relay socket, as NanoClaw's adapter would be. */
class Client {
  readonly lines: any[] = [];
  private buf = "";
  private next = 1;
  readonly socket: Socket;
  constructor(socket: Socket) {
    this.socket = socket;
    socket.on("data", (c) => {
      this.buf += c;
      let i: number;
      while ((i = this.buf.indexOf("\n")) >= 0) { this.lines.push(JSON.parse(this.buf.slice(0, i))); this.buf = this.buf.slice(i + 1); }
    });
  }
  static open(path: string): Promise<Client> {
    return new Promise((resolve, reject) => { const s = createConnection(path, () => resolve(new Client(s))); s.once("error", reject); });
  }
  async call(method: string, params?: Record<string, unknown>): Promise<any> {
    const id = this.next++;
    this.socket.write(JSON.stringify({ id, method, params }) + "\n");
    return until(() => this.lines.find((l) => l.id === id), 10_000, method);
  }
}

async function relaySetup() {
  const t = tempHome("a");
  const db = openDb(":memory:");
  const bridge = new Bridge();
  bridge.add(new IdentityBridge("a", new ManagedDaemon({ bin: FAKE_BIN, home: t.home, profile: "a", backoffMs: 100 }), new Settings(db)));
  await bridge.start();
  await until(() => bridge.status().every((s) => s.connected), 10_000, "identity connected");
  const metrics = new Metrics(db);
  const relay = new RelayServer(bridge, new Set(["a"]), join(t.home, "relay.sock"), metrics);
  const status = new RelayStatus([{ id: "alleniak", glyph: "al", chat: "c1", identity: "a" }, { id: "picta", glyph: "pi", chat: "c2" }], new Set(["a"]));
  relay.on("subscription", (identity: string, up: boolean) => status.subscription(identity, up));
  await relay.listen();
  cleanups.push(t.done, () => bridge.stop(), () => relay.close());
  return { relay, status, metrics };
}

describe("T1 lights: down follows the relay subscription", () => {
  it("is down until NanoClaw subscribes, and down again when it goes", async () => {
    const { relay, status } = await relaySetup();
    expect(status.down("alleniak")).toBe(true);
    expect(status.down("picta")).toBe(false); // not relayed: the relay says nothing about it
    const client = await Client.open(relay.path);
    expect((await client.call("events.subscribe", { identity: "a" })).result).toBeTruthy();
    await until(() => !status.down("alleniak"), 5000, "up");
    client.socket.destroy();
    await until(() => status.down("alleniak"), 5000, "down again");
  });

  it("counts subscriptions: one closing leaves the other up", () => {
    const status = new RelayStatus([{ id: "al", glyph: "al", chat: "c1", identity: "a" }], new Set(["a"]));
    let changes = 0;
    status.on("change", () => changes++);
    status.subscription("a", true);
    status.subscription("a", true);
    status.subscription("a", false);
    expect(status.down("al")).toBe(false);
    status.subscription("a", false);
    expect(status.down("al")).toBe(true);
    expect(changes).toBe(2);
  });
});

describe("T2 lights: working from the seen emoji", () => {
  it("workingOn: my messages seen and not answered", () => {
    expect(workingOn([])).toBe(false);
    expect(workingOn([msg("me")])).toBe(false);
    expect(workingOn([msg("me", seen)])).toBe(true);
    expect(workingOn([msg("me", seen), msg("me")])).toBe(true);
    expect(workingOn([msg("me", seen), msg("peer-key")])).toBe(false);
    expect(workingOn([msg("me", { reactions: [{ by: "me", emoji: "👍", at: 1 }] })])).toBe(false);
  });

  it("lights working on the seen emoji and idle after the reply", async () => {
    const { app, raw, light } = await appSetup();
    const sent = (await app.inject({ method: "POST", url: "/api/identities/work/chats/c1/send", headers: H, payload: { text: "build it" } })).json();
    expect(await light("alleniak")).toBe("idle");
    await raw.call("test.react", { chat: "c1", message: sent.messageId, emoji: "👀" });
    await until(async () => (await light("alleniak")) === "working", 5000, "working");
    expect(await light("regalis")).toBe("idle");
    await raw.call("test.receive", { chat: "c1", text: "done" });
    await until(async () => (await light("alleniak")) === "idle", 5000, "idle");
  });
});

describe("T3 lights: waiting on you", () => {
  it("waits on an unpressed card and clears on the press", async () => {
    const { app, raw, light } = await appSetup();
    const card = { kind: "buttons", id: "ask-1", buttons: [{ id: "a", label: "A · Seal" }] };
    const { messageId } = await raw.call<{ messageId: string }>("test.receive", { chat: "c1", text: "Seal?", card });
    await until(async () => (await light("alleniak")) === "waiting", 5000, "waiting");
    await app.inject({ method: "POST", url: "/api/identities/work/chats/c1/press", headers: H, payload: { message: messageId, button: "a" } });
    await until(async () => (await light("alleniak")) === "idle", 5000, "cleared");
  });
});

describe("T4 outs from every client", () => {
  it("counts a page send once as page, and a send from another client as other", async () => {
    const { app, raw, outs } = await appSetup();
    await app.inject({ method: "POST", url: "/api/identities/work/chats/c1/send", headers: H, payload: { text: "from the page" } });
    await new Promise((r) => setTimeout(r, 400)); // past the grace period: the daemon's message.sent must not count again
    expect(outs().map((e) => e.source)).toEqual(["page"]);
    const other = await raw.call<{ messageId: string }>("chat.send", { chat: "c1", text: "from the command line" });
    await until(() => outs().length === 2, 5000, "other counted");
    expect(outs()[1]).toMatchObject({ source: "other", exchange: "c1", identity: "work", detail: other.messageId });
    await new Promise((r) => setTimeout(r, 300));
    expect(outs()).toHaveLength(2);
  });
});

describe("T5 relay kind", () => {
  it("logs each relayed call under the agent's identity, failed ones too", async () => {
    const { relay, metrics } = await relaySetup();
    const client = await Client.open(relay.path);
    cleanups.push(() => { client.socket.destroy(); });
    expect((await client.call("chat.send", { identity: "a", chat: "c1", text: "hi" })).result).toBeTruthy();
    expect((await client.call("chat.send", { identity: "a", chat: "nope", text: "hi" })).error).toBeTruthy();
    await client.call("relay.hello");
    const relayed = metrics.events(0, Date.now() + 1000).filter((e) => e.kind === "relay");
    expect(relayed.map((e) => [e.identity, e.detail, e.exchange, e.ok])).toEqual([["a", "chat.send", "c1", true], ["a", "chat.send", "nope", false]]);
    expect(relayed.every((e) => typeof e.ms === "number")).toBe(true);
  });
});

describe("T6 weekly note", () => {
  it("counts Mainiak's identity only, splits sent by source, and keeps relay calls", () => {
    const m = new Metrics(openDb(":memory:"));
    const t0 = 1_000_000;
    m.log({ at: t0, channel: "tidal", identity: "work", kind: "out", exchange: "c1", source: "page" });
    m.log({ at: t0 + 10, channel: "tidal", identity: "work", kind: "out", exchange: "c2", source: "other" });
    m.log({ at: t0 + 20, channel: "tidal", identity: "work", kind: "out", exchange: "c3" }); // before 0.3.1: a page send
    m.log({ at: t0 + 30, channel: "tidal", identity: "alleniak", kind: "out", exchange: "x", source: "other" });
    m.log({ at: t0 + 40, channel: "tidal", identity: "alleniak", kind: "in", exchange: "x" });
    m.log({ at: t0 + 50, channel: "tidal", identity: "alleniak", kind: "relay", detail: "chat.send", ms: 200 });
    m.log({ at: t0 + 60, channel: "tidal", identity: "alleniak", kind: "relay", detail: "chat.react", ms: 400 });
    m.log({ at: t0 + 1000, channel: "tidal", identity: "work", kind: "in", exchange: "c1" });
    const [tidal] = m.summary(0, t0 + 10_000, "work");
    expect(tidal).toMatchObject({ sent: 3, sentPage: 2, sentOther: 1, exchanges: 1, relayCalls: 2, medianRelayMs: 400 });
    expect(m.summary(0, t0 + 10_000)[0]).toMatchObject({ sent: 4, exchanges: 2 });
    expect(renderNote([tidal], 0, t0 + 10_000)).toContain("| tidal | 1 | 2 · 1 · 3 | — | — | 1.0 s · 1.0 s | 2 · 0.4 s | 0 | — |");
  });
});
