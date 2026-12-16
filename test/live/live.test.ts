import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { execFile, execFileSync } from "node:child_process";
import { promisify } from "node:util";
import { existsSync, mkdirSync, mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import WebSocket from "ws";
import type { FastifyInstance } from "fastify";
import { buildApp, type StreamMessage } from "../../server/app.ts";
import { resolveConfig } from "../../server/config.ts";
import { Bridge, IdentityBridge } from "../../server/ghostly/bridge.ts";
import { ManagedDaemon } from "../../server/ghostly/daemon.ts";
import { Metrics } from "../../server/metrics.ts";
import { openDb, Settings } from "../../server/state.ts";
import { serveProxy } from "./serve-proxy.ts";

/**
 * Live test (release 0 spec T3–T5): two fresh Ghostly profiles in a throwaway home, paired by invite over the real
 * network, both run by the Tidal server. Nothing outside the temp home is touched; it is deleted at the end.
 */
const BIN = resolve(process.env.GHOSTLY_BIN ?? "/workspace/agent/tmp/recon/cli-test/node_modules/.bin/ghostly");
const LOGIN = "mainiak@example.com";
const WEB = resolve(import.meta.dirname, "../../web/dist");
const CHROMIUM = process.env.CHROMIUM ?? "/usr/bin/chromium";
const SHOT = resolve(import.meta.dirname, "../../test-output/t7-shell.png");
const H = { "tailscale-user-login": LOGIN };

let home: string;
let app: FastifyInstance;
let bridge: Bridge;
let metrics: Metrics;
let ws: WebSocket;
const got: StreamMessage[] = [];
let chatA = "";
let chatB = "";

async function until<T>(check: () => T | Promise<T>, timeoutMs: number, what: string): Promise<NonNullable<T>> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    let value: T | undefined;
    try { value = await check(); } catch { value = undefined; }
    if (value) return value as NonNullable<T>;
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 250));
  }
}
const ghostly = (...args: string[]) => JSON.parse(execFileSync(BIN, args, { env: { ...process.env, GHOSTLY_HOME: home }, encoding: "utf8" }).trim().split("\n").pop()!);
const texts = (identity: string, chat: string) => got.filter((m): m is Extract<StreamMessage, { type: "chat" }> => m.type === "chat" && m.identity === identity && m.chat === chat).flatMap((m) => m.messages.map((x) => x.text));

beforeAll(async () => {
  home = mkdtempSync(join(tmpdir(), "ttl-"));
  ghostly("profile", "create", "live-a", "--name", "Tidal Live A");
  ghostly("profile", "create", "live-b", "--name", "Tidal Live B");
  const config = resolveConfig({ allowedLogin: LOGIN, ghostly: { bin: BIN, home, identities: [{ id: "a", profile: "live-a" }, { id: "b", profile: "live-b" }] } }, home);
  const db = openDb(":memory:");
  const settings = new Settings(db);
  bridge = new Bridge();
  for (const i of config.ghostly.identities) bridge.add(new IdentityBridge(i.id, new ManagedDaemon({ bin: BIN, home, profile: i.profile }), settings));
  metrics = new Metrics(db);
  app = await buildApp({ config, db, bridge, metrics, webDir: WEB });
  await app.listen({ host: "127.0.0.1", port: 0 });
  await bridge.start();
  await until(() => bridge.status().every((s) => s.connected), 60_000, "both identities connected");
  ws = new WebSocket(`ws://127.0.0.1:${(app.server.address() as { port: number }).port}/ws`, { headers: H });
  ws.on("message", (d) => got.push(JSON.parse(d.toString())));
  await until(() => got.length, 10_000, "stream open");

  // Pair: A invites, B joins, both wait for the other.
  const a = bridge.get("a"), b = bridge.get("b");
  const invite = await a.call<{ chat: string; invite: string; published: boolean }>("invite.create", { label: "live-b" }, 60_000);
  chatA = invite.chat;
  chatB = (await b.call<{ chat: string }>("invite.join", { invite: invite.invite, label: "live-a" }, 120_000)).chat;
  await Promise.all([
    a.call("chat.wait", { chat: chatA, until: "live", timeout: 180 }, 190_000),
    b.call("chat.wait", { chat: chatB, until: "live", timeout: 180 }, 190_000),
  ]);
}, 300_000);

afterAll(async () => {
  ws?.terminate();
  await app?.close();
  await bridge?.stop();
  if (home) rmSync(home, { recursive: true, force: true });
}, 60_000);

describe("live", () => {
  it("T3: a message from the contact reaches the stream", async () => {
    await bridge.get("b").send(chatB, "T3 hello from B");
    await until(() => texts("a", chatA).includes("T3 hello from B"), 120_000, "T3 message on A's stream");
  }, 150_000);

  it("T4: a message sent through the API is delivered", async () => {
    const res = await app.inject({ method: "POST", url: `/api/identities/a/chats/${chatA}/send`, headers: H, payload: { text: "T4 hello from A" } });
    expect(res.statusCode).toBe(200);
    const messageId = res.json().messageId as string;
    await until(() => got.some((m) => m.type === "chat" && m.identity === "a" && m.messages.some((x) => x.id === messageId && x.delivery === "delivered")), 120_000, "T4 delivered");
    await until(async () => (await bridge.get("b").history(chatB)).some((m) => m.text === "T4 hello from A"), 60_000, "T4 at B");
  }, 150_000);

  it("T5: a killed daemon restarts and the bridge resumes without losing a message", async () => {
    const a = bridge.get("a");
    const pid = a.daemon.pid!;
    process.kill(pid, "SIGKILL");
    await until(() => a.status.daemon === "restarting", 10_000, "restarting");
    // Sent while A is down: it must arrive once A is back.
    await bridge.get("b").send(chatB, "T5 while A was down");
    await until(() => a.status.daemon === "running" && a.status.connected, 120_000, "A back");
    expect(a.daemon.pid).not.toBe(pid);
    await until(() => texts("a", chatA).includes("T5 while A was down"), 240_000, "T5 message after restart");
    const kinds = metrics.events(0, Date.now() + 1).map((e) => e.kind);
    expect(kinds).toContain("daemon-down");
    expect(kinds).toContain("daemon-up");
    expect(metrics.summary(0, Date.now() + 1)[0]).toMatchObject({ channel: "tidal" });
  }, 300_000);

  it("T20: a card and a file between identities; a press reaches the sender as the button value", async () => {
    const b = bridge.get("b");
    const sent = await b.call<{ messageId: string }>("chat.send", { chat: chatB, text: "T20 seal?", buttons: [{ id: "seal", label: "A · Seal" }, { id: "hold", label: "B · Hold" }] }, 60_000);
    const card = await until(async () => (await bridge.get("a").history(chatA)).find((m) => m.text === "T20 seal?" && m.card?.kind === "buttons"), 120_000, "T20 card at A");
    expect(card.card!.buttons.map((x) => x.label)).toEqual(["A · Seal", "B · Hold"]);
    const press = await app.inject({ method: "POST", url: `/api/identities/a/chats/${chatA}/press`, headers: H, payload: { message: card.id, button: "seal" } });
    expect(press.statusCode, press.body).toBe(200);
    const answer = await until(async () => (await b.history(chatB)).find((m) => m.from !== "me" && (m.press?.button === "seal" || /seal/i.test(m.text ?? ""))), 120_000, "T20 press at B");
    console.log("T20 press as B sees it:", JSON.stringify({ text: answer.text, press: answer.press }), "card sent", sent.messageId);

    const up = await app.inject({ method: "POST", url: `/api/identities/a/chats/${chatA}/files?name=t20.txt`, headers: { ...H, "content-type": "text/plain" }, payload: "T20 file body" });
    expect(up.statusCode, up.body).toBe(200);
    await until(async () => (await b.history(chatB)).find((m) => m.file?.name === "t20.txt"), 180_000, "T20 file at B");
  }, 400_000);

  it.skipIf(!existsSync(CHROMIUM) || !existsSync(WEB))("T7: the shell shows status and the live chat (screenshot)", async () => {
    const proxy = await serveProxy((app.server.address() as { port: number }).port, LOGIN);
    try {
      mkdirSync(resolve(SHOT, ".."), { recursive: true });
      rmSync(SHOT, { force: true });
      // Async: the server and the proxy share this process, so a blocking call would leave the page unanswered.
      await promisify(execFile)(CHROMIUM, ["--headless", "--no-sandbox", "--disable-gpu", "--no-proxy-server", "--hide-scrollbars", "--window-size=1100,800",
        "--virtual-time-budget=8000", `--screenshot=${SHOT}`, `http://127.0.0.1:${proxy.port}/`], { timeout: 60_000 });
      expect(statSync(SHOT).size).toBeGreaterThan(8000);
    } finally { proxy.server.close(); }
  }, 90_000);
});
