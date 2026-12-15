import { afterEach, describe, expect, it } from "vitest";
import { join } from "node:path";
import { DaemonConnection } from "../../server/ghostly/client.ts";
import { ManagedDaemon } from "../../server/ghostly/daemon.ts";
import { IdentityBridge } from "../../server/ghostly/bridge.ts";
import type { GhostlyEvent } from "../../server/ghostly/client.ts";
import { openDb, Settings } from "../../server/state.ts";
import { FAKE_BIN, tempHome, until } from "./helpers.ts";

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => { while (cleanups.length) await cleanups.pop()!(); });

function setup() {
  const t = tempHome("a");
  const daemon = new ManagedDaemon({ bin: FAKE_BIN, home: t.home, profile: "a", backoffMs: 100 });
  const settings = new Settings(openDb(":memory:"));
  const bridge = new IdentityBridge("a", daemon, settings);
  cleanups.push(t.done, () => bridge.stop());
  return { t, daemon, settings, bridge };
}

describe("daemon connection", () => {
  it("proves the daemon, calls and subscribes", async () => {
    const { daemon } = setup();
    await daemon.start();
    expect(daemon.status).toBe("running");
    const conn = await DaemonConnection.open(daemon.socket!, daemon.profileDir);
    cleanups.push(() => conn.close());
    expect(await conn.call("chat.list")).toMatchObject({ chats: [{ id: "c1" }] });
    await expect(conn.call("nope")).rejects.toMatchObject({ code: "unknown_method" });
    expect(await conn.subscribe(null)).toMatchObject({ subscribed: true });
  });

  it("refuses a daemon that cannot prove the profile secret", async () => {
    const { daemon } = setup();
    await daemon.start();
    const other = tempHome("x");
    cleanups.push(other.done);
    await expect(DaemonConnection.open(daemon.socket!, join(other.home, "profiles", "x"))).rejects.toMatchObject({ code: "refused" });
  });
});

describe("identity bridge", () => {
  it("relays events, sends, and resumes from its cursor after a daemon crash", async () => {
    const { daemon, settings, bridge } = setup();
    const seen: GhostlyEvent[] = [];
    bridge.on("event", (e: GhostlyEvent) => seen.push(e));
    const chats: string[] = [];
    bridge.on("chat", (c: string) => chats.push(c));
    await bridge.start();
    await until(() => bridge.status.connected, 10_000, "connected");

    const sent = await bridge.send("c1", "hello");
    expect(sent).toMatchObject({ chat: "c1", delivery: "sending" });
    await until(() => seen.some((e) => e.type === "message.delivery"), 5000, "delivery");
    expect(chats).toContain("c1");
    expect((await bridge.history("c1")).map((m) => m.text)).toEqual(["hello"]);
    const cursor = settings.get<number>("ghostly.cursor.a");
    expect(cursor).toBe(2);

    // Crash: the daemon dies without a clean stop. While it is down, a message arrives (written to its journal by
    // the next daemon before we reconnect is impossible here, so we land it right after restart and check replay
    // by the cursor instead: no event at or below the cursor is delivered twice).
    const pid = daemon.pid!;
    process.kill(pid, "SIGKILL");
    await until(() => daemon.restarts === 1 && daemon.status === "running" && bridge.status.connected, 15_000, "restart");
    expect(daemon.pid).not.toBe(pid);
    const direct = await DaemonConnection.open(daemon.socket!, daemon.profileDir);
    cleanups.push(() => direct.close());
    await direct.call("test.receive", { chat: "c1", text: "after restart" });
    await until(() => seen.some((e) => e.type === "message.received"), 5000, "received");
    const seqs = seen.map((e) => e.seq);
    expect(new Set(seqs).size).toBe(seqs.length);
    expect((await bridge.history("c1")).map((m) => m.text)).toEqual(["hello", "after restart"]);
  });

  it("replays events missed while disconnected", async () => {
    const { daemon, settings, bridge } = setup();
    await bridge.start();
    await until(() => bridge.status.connected, 10_000, "connected");
    await bridge.send("c1", "one");
    await until(() => settings.get<number>("ghostly.cursor.a") === 2, 5000, "cursor 2");
    await bridge.stop();

    // While the server is away, the daemon (run again by hand) takes in a message.
    await daemon.start();
    const direct = await DaemonConnection.open(daemon.socket!, daemon.profileDir);
    await direct.call("test.receive", { chat: "c1", text: "while away" });
    direct.close();
    await daemon.stop();

    const again = new IdentityBridge("a", new ManagedDaemon({ bin: FAKE_BIN, home: join(daemon.profileDir, "..", ".."), profile: "a" }), settings);
    cleanups.push(() => again.stop());
    const seen: GhostlyEvent[] = [];
    again.on("event", (e: GhostlyEvent) => seen.push(e));
    await again.start();
    await until(() => seen.length >= 1, 10_000, "replay");
    expect(seen.map((e) => [e.seq, e.type])).toEqual([[3, "message.received"]]);
  });
});
