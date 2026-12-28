import { afterEach, describe, expect, it } from "vitest";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { buildApp } from "../../server/app.ts";
import { resolveConfig } from "../../server/config.ts";
import { Bridge, IdentityBridge, type Message } from "../../server/ghostly/bridge.ts";
import { DaemonConnection } from "../../server/ghostly/client.ts";
import { ManagedDaemon } from "../../server/ghostly/daemon.ts";
import { SplitStatus, HermesStatus } from "../../server/hermes.ts";
import { Metrics } from "../../server/metrics.ts";
import { FILE_POLL_MS, SessionStatus } from "../../server/nanoclaw.ts";
import { isSent, SessionReader } from "../../server/sessions.ts";
import { FakeStatus } from "../../server/standing.ts";
import { openDb, Settings } from "../../server/state.ts";
import { arrivals, BOX_HOLD_MS, boxFrom, MOST_MS, pace, STEP_MS, stops } from "../../web/src/lib/reveal.ts";
import { makeSession } from "../fixtures/sessions.ts";
import { FAKE_BIN, tempHome, until } from "./helpers.ts";

const NOW = Date.parse("2026-12-19T16:00:00.000Z");
const AT = "2026-12-19T15:00:03.000Z";
const G = "ghostly:bot:";
const msg = (id: string, from: string, more: Partial<Message> = {}): Message => ({ id, chat: "c1", from, text: "hello there", timestamp: Date.parse(AT), delivery: null, nick: null, ...more });

function status(root: string) {
  const live = new Map<number, { fn: () => void; ms: number }>();
  let id = 0;
  const timers = { every: (fn: () => void, ms: number) => { live.set(++id, { fn, ms }); return id; }, cancel: (h: unknown) => { live.delete(h as number); } };
  const s = new SessionStatus([{ id: "alleniak", glyph: "al", chat: "c1", group: "ag-a" }], root, { list: async () => [], timers, now: () => NOW });
  return { s, tick: () => { for (const t of [...live.values()]) if (t.ms === FILE_POLL_MS) t.fn(); } };
}

describe("where an agent works (1.0.0 item 11)", () => {
  it("names the chats of claimed and due messages; no other channel, no scheduled task", () => {
    const t = tempHome();
    const s = makeSession(t.home, "s"), r = new SessionReader(t.home);
    try {
      s.inbound("a", { platform: `${G}x1` }); s.inbound("b", { platform: `${G}x2` });
      s.inbound("c", { platform: "slack:C1" }); s.inbound("d", { kind: "task", platform: `${G}x3` });
      expect(r.snapshot("s", NOW).chats).toEqual(["x1", "x2"]);
      s.ack("a", "processing"); s.ack("b", "completed"); s.ack("c", "completed"); s.ack("d", "processing");
      expect(r.snapshot("s", NOW).chats).toEqual(["x1"]);
      s.ack("a", "completed"); s.ack("d", "completed"); // nothing open: the newest message taken up, here the task, which has no chat
      expect(r.snapshot("s", NOW).chats).toEqual([]);
      s.inbound("e", { platform: `${G}x2` }); s.ack("e", "completed"); s.tool("Bash");
      expect(r.snapshot("s", NOW).chats).toEqual(["x2"]);
    } finally { s.close(); t.done(); }
  });

  it("learns the standing chat from the replies both sides know, and tells each chat apart", () => {
    const t = tempHome();
    const s = makeSession(t.home, "ag-a/one");
    const { s: st, tick } = status(t.home);
    let changes = 0;
    st.on("change", () => changes++);
    try {
      s.inbound("a", { platform: `${G}x1` }); s.ack("a", "completed");
      s.reply("r1", "a", { at: AT, message: "me_1" }, `${G}x1`);
      s.inbound("b", { platform: `${G}x1` });
      st.take("alleniak", [msg("m", "me"), msg("me_1", "alleniak")]); // before the first look at the files
      st.watch(1);
      expect(st.busyIn("alleniak")).toEqual({ standing: true, chats: [] });
      s.ack("b", "completed"); s.inbound("c", { platform: `${G}p9` });
      const before = changes;
      tick();
      expect(st.busyIn("alleniak")).toEqual({ standing: false, chats: ["p9"] });
      expect(changes).toBe(before + 1); // still working, but elsewhere
      tick();
      expect(changes).toBe(before + 1);
    } finally { st.stop(); s.close(); t.done(); }
  });

  it("the split source passes both on, and an agent outside NanoClaw works in its standing chat", () => {
    const nano = new FakeStatus(), hermesOn = Object.assign(new FakeStatus(), { has: (id: string) => id === "kanga" }), hermes = hermesOn as unknown as HermesStatus;
    const split = new SplitStatus(nano, hermes);
    nano.chats.set("alleniak", ["p9"]); nano.set("alleniak", true);
    expect(split.busyIn("alleniak")).toEqual({ standing: false, chats: ["p9"] });
    hermesOn.set("kanga", true);
    expect(split.busyIn("kanga")).toEqual({ standing: true, chats: [] });
    expect(split.busyIn("nobody")).toEqual({ standing: false, chats: [] });
    let told: unknown[] = [];
    split.on("scheduled", (...a) => { told = a; });
    nano.emit("scheduled", "alleniak", "p9");
    expect(told).toEqual(["alleniak", "p9"]);
  });
});

describe("messages of scheduled tasks (1.0.0 item 9)", () => {
  it("only a task's delivered replies to a Ghostly chat count", () => {
    const t = tempHome();
    const s = makeSession(t.home, "s"), task = makeSession(t.home, "t"), r = new SessionReader(t.home);
    try {
      s.inbound("a", { platform: `${G}x1` }); s.inbound("k", { kind: "task" });
      s.reply("r1", "a", { at: AT, message: "me_1" }, `${G}x1`);
      s.reply("r2", "k", { at: AT, message: "me_2" }, `${G}x1`);
      s.reply("r3", "k", null, `${G}x1`);
      s.reply("r4", "k", { at: AT }, "slack:C1");
      s.reply("r5", null, { at: AT, message: "me_5" }, `${G}x1`);
      expect(r.sent("s").map((x) => [x.id, x.task])).toEqual([["me_1", false], ["me_2", true], ["me_5", false]]);
      s.reply("r6", "k", { at: AT, message: "me_6" }, `${G}x1`);
      expect(r.sent("s")).toHaveLength(4); // read again after a change
      task.inbound("k", { kind: "task" });
      task.reply("r1", null, { at: AT, message: "me_7" }, `${G}x1`);
      expect(r.sent("t")[0].task).toBe(true); // a session of tasks only
    } finally { s.close(); task.close(); t.done(); }
  });

  it("matches by id, or by the time between writing and delivery", () => {
    const s = { id: "me_1", chat: "x", from: 10_000, to: 12_000, task: true };
    expect(isSent(s, { id: "me_1", timestamp: 0 })).toBe(true);
    expect(isSent(s, { id: "other", timestamp: 11_000 })).toBe(true);
    expect(isSent(s, { id: "other", timestamp: 14_000 })).toBe(false);
  });

  const cleanups: Array<() => unknown> = [];
  afterEach(async () => { while (cleanups.length) await cleanups.pop()!(); });
  it("the server marks them in history, never mine", async () => {
    const LOGIN = "mainiak@example.com", H = { "tailscale-user-login": LOGIN };
    const t = tempHome("a");
    writeFileSync(join(t.home, "profiles", "a", "fake-state.json"), JSON.stringify({ seq: 0, journal: [], messages: [], chats: [{ id: "c1", name: "alleniak", live: true, lastMessageAt: null, pairing: null }] }));
    const config = resolveConfig({ allowedLogin: LOGIN, ghostly: { bin: FAKE_BIN, home: t.home, identities: [{ id: "a", profile: "a" }] }, standing: { identity: "a", agents: [{ id: "alleniak", glyph: "al", chat: "c1" }] } }, t.home);
    const db = openDb(":memory:"), bridge = new Bridge(), st = new FakeStatus();
    const daemon = new ManagedDaemon({ bin: FAKE_BIN, home: t.home, profile: "a", backoffMs: 100 });
    bridge.add(new IdentityBridge("a", daemon, new Settings(db)));
    const app = await buildApp({ config, db, bridge, metrics: new Metrics(db), status: st });
    cleanups.push(t.done, () => bridge.stop(), () => app.close());
    await bridge.start();
    await until(() => bridge.status()[0].connected, 10_000, "connected");
    const raw = await DaemonConnection.open(daemon.socket!, daemon.profileDir);
    cleanups.push(() => raw.close());
    const { messageId } = await raw.call<{ messageId: string }>("test.receive", { chat: "c1", text: "daily report" });
    await raw.call("test.receive", { chat: "c1", text: "a live reply" });
    st.sent.set("alleniak", [{ id: messageId, chat: "", from: 0, to: 0, task: true }]);
    const list = (await app.inject({ url: "/api/identities/a/chats/c1/history", headers: H })).json().messages as Message[];
    expect(list.map((m) => [m.text, m.scheduled ?? false])).toEqual([["daily report", true], ["a live reply", false]]);
  });
});

describe("a reply types itself in (1.0.0 item 6)", () => {
  it("cuts after words, never inside a mark or after a bare list sign", () => {
    const cuts = (t: string) => stops(t).map((n) => t.slice(0, n));
    expect(cuts("one two")).toEqual(["one", "one two"]);
    expect(cuts("a **b c** d")).toEqual(["a", "a **b c**", "a **b c** d"]);
    expect(cuts("- x\n- y z")).toEqual(["- x", "- x\n- y", "- x\n- y z"]);
    expect(cuts("see [the spec](https://e.com/a) now")).toEqual(["see", "see [the spec](https://e.com/a)", "see [the spec](https://e.com/a) now"]);
    expect(cuts("snake_case_name ok")[0]).toBe("snake_case_name");
    expect(cuts("end \n").at(-1)).toBe("end \n");
  });
  it("a long text still ends in time", () => {
    for (const n of [1, 40, 400, 9000]) expect(Math.ceil(n / pace(n)) * STEP_MS).toBeLessThanOrEqual(MOST_MS);
  });
  it("only the agent's new messages arrive; a chat not seen yet goes by time", () => {
    const old = msg("1", "alleniak"), mine = msg("2", "me"), next = msg("3", "alleniak", { timestamp: old.timestamp + 5 });
    expect(arrivals([old], [old, mine, next], 0).map((m) => m.id)).toEqual(["3"]);
    expect(arrivals([next], [old, next], 0)).toEqual([]); // an older one that came into view
    expect(arrivals(undefined, [old, next], next.timestamp).map((m) => m.id)).toEqual(["3"]);
    expect(arrivals([], [msg("4", "alleniak", { text: "👋 joined" })], 0)).toEqual([]);
  });
  it("the box: at once after mine, held back after a reply, never under an open card", () => {
    const none = () => false, reply = msg("1", "alleniak");
    expect(boxFrom([], none)).toBe(0);
    expect(boxFrom([reply, msg("2", "me")], none)).toBe(0);
    expect(boxFrom([msg("2", "me"), reply], none)).toBe(reply.timestamp + BOX_HOLD_MS);
    expect(boxFrom([msg("2", "me"), { ...reply, scheduled: true }], none)).toBe(0);
    const card = msg("3", "alleniak", { card: { kind: "buttons", id: "q", buttons: [] } as unknown as Message["card"] });
    expect(boxFrom([card], none)).toBeNull();
    expect(boxFrom([card], () => true)).toBe(card.timestamp + BOX_HOLD_MS);
  });
});
