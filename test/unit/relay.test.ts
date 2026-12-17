import { afterEach, describe, expect, it } from "vitest";
import { createConnection, type Socket } from "node:net";
import { statSync } from "node:fs";
import { join } from "node:path";
import { Bridge, IdentityBridge } from "../../server/ghostly/bridge.ts";
import { ManagedDaemon } from "../../server/ghostly/daemon.ts";
import { resolveConfig } from "../../server/config.ts";
import { RelayServer } from "../../server/relay.ts";
import { openDb, Settings } from "../../server/state.ts";
import { FAKE_BIN, tempHome, until } from "./helpers.ts";

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => { while (cleanups.length) await cleanups.pop()!(); });

/** A line-JSON client for the relay socket, as NanoClaw's adapter would be. */
class Client {
  readonly lines: any[] = [];
  private buf = "";
  private next = 1;
  closed = false;
  readonly socket: Socket;
  constructor(socket: Socket) {
    this.socket = socket;
    socket.on("data", (c) => {
      this.buf += c;
      let i: number;
      while ((i = this.buf.indexOf("\n")) >= 0) { this.lines.push(JSON.parse(this.buf.slice(0, i))); this.buf = this.buf.slice(i + 1); }
    });
    socket.on("close", () => { this.closed = true; });
  }
  static open(path: string): Promise<Client> {
    return new Promise((resolve, reject) => { const s = createConnection(path, () => resolve(new Client(s))); s.once("error", reject); });
  }
  async call(method: string, params?: Record<string, unknown>): Promise<any> {
    const id = this.next++;
    this.socket.write(JSON.stringify({ id, method, params }) + "\n");
    return until(() => this.lines.find((l) => l.id === id), 10_000, method);
  }
  events(): any[] { return this.lines.filter((l) => l.event).map((l) => l.event); }
}

async function setup() {
  const t = tempHome("a", "b");
  const settings = new Settings(openDb(":memory:"));
  const bridge = new Bridge();
  for (const p of ["a", "b"]) bridge.add(new IdentityBridge(p, new ManagedDaemon({ bin: FAKE_BIN, home: t.home, profile: p, backoffMs: 100 }), settings));
  await bridge.start();
  await until(() => bridge.status().every((s) => s.connected), 10_000, "identities connected");
  const relay = new RelayServer(bridge, new Set(["a"]), join(t.home, "relay.sock"));
  await relay.listen();
  cleanups.push(t.done, () => bridge.stop(), () => relay.close());
  const client = await Client.open(relay.path);
  cleanups.push(() => { client.socket.destroy(); });
  return { t, bridge, relay, client };
}

describe("relay socket (spec Q8)", () => {
  it("is owner-only", async () => {
    const { relay } = await setup();
    expect(statSync(relay.path).mode & 0o777).toBe(0o600);
  });

  it("hello lists only relayed identities", async () => {
    const { client } = await setup();
    const hello = await client.call("relay.hello");
    expect(hello.result).toEqual({ version: 1, identities: [{ id: "a", profile: "a", connected: true }] });
  });

  it("passes calls through for a relayed identity and refuses the rest", async () => {
    const { client } = await setup();
    expect((await client.call("chat.list", { identity: "a" })).result).toMatchObject({ chats: [{ id: "c1" }] });
    const sent = await client.call("chat.send", { identity: "a", chat: "c1", text: "hi" });
    expect(sent.result).toMatchObject({ chat: "c1" });
    expect((await client.call("chat.list", { identity: "b" })).error).toMatchObject({ code: "not_relayed" });
    expect((await client.call("chat.list")).error).toMatchObject({ code: "not_relayed" });
    expect((await client.call("test.receive", { identity: "a", chat: "c1", text: "x" })).error).toMatchObject({ code: "unknown_method" });
    for (const [method, params] of [["chat.react", { chat: "c1", message: "m1", emoji: "eyes" }], ["chat.edit", { chat: "c1", message: "m1", text: "edited" }], ["button.update", { chat: "c1", message: "m1", chosen: "b1", closed: true }]] as const)
      expect((await client.call(method, { identity: "a", ...params })).result).toEqual(params);
    expect((await client.call("chat.history", { identity: "a", chat: "c1" })).result.messages.some((m: any) => m.text === "hi")).toBe(true);
  });

  it("streams events tagged with the identity and replays from since", async () => {
    const { bridge, relay, client } = await setup();
    const sub = await client.call("events.subscribe", { identity: "a" });
    expect(sub.result).toMatchObject({ subscribed: true, identity: "a" });
    await bridge.get("a").call("test.receive", { chat: "c1", text: "in" });
    const got = await until(() => client.events().find((e) => e.type === "message.received"), 5_000, "event");
    expect(got.identity).toBe("a");
    expect((await client.call("events.subscribe", { identity: "a" })).error).toMatchObject({ code: "already_subscribed" });

    // A second adapter connection that was away asks for what it missed.
    const late = await Client.open(relay.path);
    cleanups.push(() => { late.socket.destroy(); });
    await late.call("events.subscribe", { identity: "a", since: got.seq - 1 });
    expect(late.events().map((e) => e.seq)).toContain(got.seq);
  });

  it("closes the stream when the daemon goes away", async () => {
    const { bridge, client } = await setup();
    await client.call("events.subscribe", { identity: "a" });
    await bridge.get("a").stop();
    await until(() => client.closed, 5_000, "relay stream closed");
  });
});

describe("relay config", () => {
  it("defaults the socket into the data folder and keeps the per-identity flag", () => {
    const c = resolveConfig({ allowedLogin: "x@y", dataDir: "d", ghostly: { bin: "ghostly", home: "h", identities: [{ id: "a", profile: "a", relay: true }] } } as never, "/base");
    expect(c.relay.socket).toBe("/base/d/relay.sock");
    expect(c.ghostly.identities[0].relay).toBe(true);
  });
});
