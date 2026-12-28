import { describe, expect, it } from "vitest";
import type { Message, Reaction } from "../../server/ghostly/bridge.ts";
import {
  SEEN_EMOJI, deliveryLook, enterSends, landed, latestPulse, newPending, prune, reactionRow, seenBy, withPending,
  connecting, LATE_MS,
} from "../../web/src/lib/delivery.ts";

/** Release 2 (Send Feedback), client rules: T6–T8. */
let n = 0;
const msg = (from: string, text: string, extra: Partial<Message> = {}): Message =>
  ({ id: `m${++n}`, chat: "c1", from, text, timestamp: n, delivery: from === "me" ? "delivered" : null, nick: null, ...extra }) as Message;

it("1.0.0 item 13: a new project chat is connecting until its agent speaks or works", () => {
  const m = (from: string, text: string) => ({ id: text, chat: "c", from, text, timestamp: 1000, delivery: null, nick: null });
  expect(connecting([], false, 1000)).toBeNull();
  const silent = [m("me", "Project chat opened"), m("regalis", "👋 joined"), m("me", "hi")];
  expect(connecting(silent, false, 2000)).toBe("connecting");
  expect(connecting(silent, true, 2000)).toBeNull();
  expect(connecting(silent, false, 1000 + LATE_MS + 1)).toBe("late");
  expect(connecting([...silent, m("regalis", "Confirmed.")], false, 2000)).toBeNull();
});

describe("T6 pending sends", () => {
  it("shows a pending send at the end until history holds it, matched by id", () => {
    const history = [msg("agent", "hi")];
    const p = newPending("ping", history);
    const shown = withPending(history, [p]);
    expect(shown).toHaveLength(2);
    expect(shown[1]).toMatchObject({ id: p.localId, from: "me", text: "ping", delivery: "sending", local: true, chat: "c1" });

    const answered = { ...p, messageId: "real-1", state: "sent" };
    expect(withPending(history, [answered])[1].delivery).toBe("sent");
    const later = [...history, msg("me", "ping", { id: "real-1" })];
    expect(landed(answered, later)).toBe(true);
    expect(withPending(later, [answered])).toBe(later);
    expect(prune([answered], later)).toEqual([]);
  });

  it("matches the stream's copy before the POST answers, but not an older message with the same text", () => {
    const old = msg("me", "ok");
    const p = newPending("ok", [old]);
    expect(p.known).toEqual([old.id]);
    expect(landed(p, [old])).toBe(false);
    expect(landed(p, [old, msg("me", "ok")])).toBe(true);
    expect(landed(p, [old, msg("agent", "ok")])).toBe(false);
  });

  it("two pending sends of the same text are not both claimed by one message", () => {
    const a = newPending("again", []);
    const b = { ...newPending("again", []), messageId: "x1" };
    const history = [msg("me", "again", { id: "x1" })];
    expect(withPending(history, [a, b]).map((m) => m.id)).toEqual(["x1", a.localId]);
    const pending = [a];
    expect(prune(pending, [])).toBe(pending); // unchanged array when nothing landed
  });

  it("a failed POST shows as failed", () => {
    const p = { ...newPending("lost", []), state: "failed" };
    expect(withPending([], [p])[0].delivery).toBe("failed");
  });
});

describe("T7 delivery look and pulse", () => {
  it("maps each delivery value", () => {
    expect(deliveryLook("sending")).toEqual({ cls: "pending", label: "sending", pulse: "sending" });
    expect(deliveryLook("sent")).toEqual({ cls: "pending", label: "sent", pulse: "sent" });
    expect(deliveryLook("waiting")).toEqual({ cls: "pending", label: "waiting for agent", pulse: "slow" });
    expect(deliveryLook("queued")).toEqual({ cls: "pending", label: "retrying", pulse: "slow" });
    expect(deliveryLook("held")).toEqual({ cls: "pending", label: "held until agent returns", pulse: "slow" });
    expect(deliveryLook("failed")).toEqual({ cls: "failed", label: "not delivered", pulse: null });
    for (const d of ["delivered", "seen", null, undefined]) expect(deliveryLook(d)).toEqual({ cls: "", label: null, pulse: null });
  });

  it("the pulse follows my latest message, skipping button presses and agent replies", () => {
    const mine = msg("me", "a", { delivery: "waiting" });
    expect(latestPulse([mine, msg("agent", "b")])).toEqual({ pulse: "slow", id: mine.id });
    expect(latestPulse([mine, msg("me", "press", { press: { button: "x" } } as Partial<Message>)]).id).toBe(mine.id);
    expect(latestPulse([msg("agent", "b")])).toEqual({ pulse: null, id: null });
    expect(latestPulse([msg("me", "done")]).pulse).toBeNull();
  });

  it("Return sends: laptop always, touch only with the setting, never Shift or composing", () => {
    const k = (over: Partial<{ key: string; shiftKey: boolean; isComposing: boolean }> = {}) => ({ key: "Enter", shiftKey: false, isComposing: false, ...over });
    expect(enterSends(k(), false, false)).toBe(true);
    expect(enterSends(k(), true, false)).toBe(false);
    expect(enterSends(k(), true, true)).toBe(true);
    expect(enterSends(k({ shiftKey: true }), false, true)).toBe(false);
    expect(enterSends(k({ isComposing: true }), true, true)).toBe(false);
    expect(enterSends(k({ key: "a" }), false, false)).toBe(false);
  });
});

describe("T8 reactions", () => {
  const r = (emoji: string, by = "peer"): Reaction => ({ by, emoji, at: 1 });

  it("release 2: every reaction shows as an emoji tag (the seen lookup is empty)", () => {
    expect(SEEN_EMOJI).toEqual({});
    const m = msg("me", "x", { reactions: [r("👀"), r("👍")] });
    expect(reactionRow(m, seenBy("crispatus"))).toEqual({ seen: false, emoji: [r("👀"), r("👍")] });
  });

  it("once the lookup has an agent's seen emoji, it becomes the glyph on my messages only", () => {
    const isSeen = (x: Reaction) => x.emoji === "👀";
    expect(reactionRow(msg("me", "x", { reactions: [r("👍"), r("👀")] }), isSeen)).toEqual({ seen: true, emoji: [r("👍")] });
    expect(reactionRow(msg("agent", "y", { reactions: [r("👀", "me")] }), isSeen)).toEqual({ seen: false, emoji: [r("👀", "me")] });
    expect(reactionRow(msg("me", "z"), isSeen)).toEqual({ seen: false, emoji: [] });
    expect(reactionRow(msg("me", "e", { reactions: [r("")] }), isSeen).emoji).toEqual([]);
  });

  it("seenBy ignores my own reactions", () => {
    SEEN_EMOJI.test = "👀";
    try {
      expect(seenBy("test")(r("👀"))).toBe(true);
      expect(seenBy("test")(r("👀", "me"))).toBe(false);
      expect(seenBy("test")(r("👍"))).toBe(false);
    } finally { delete SEEN_EMOJI.test; }
  });
});
