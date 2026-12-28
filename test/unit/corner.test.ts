import { describe, expect, it } from "vitest";
import { CORNER_RULES, cornerStep, LONG_PX, type Corner, type CornerRule } from "../../web/src/lib/corner.ts";
import { IDLE, type Effect, type Gesture } from "../../web/src/lib/gesture.ts";
import { beganAt, beginnings, markOf, noteName, readMarks } from "../../web/src/lib/marks.ts";
import type { ChatMessage } from "../../web/src/lib/api.ts";

const look = (rule: CornerRule, over: Partial<Corner> = {}): Corner => ({ rule, text: true, keyboard: false, last: "voice", before: null, ...over });
/** Puts a finger down, waits, moves it and lifts it; every effect that came out. */
function finger(c: Corner, dx: number, dy: number, hold = 0): Effect[] {
  let g: Gesture = IDLE; const out: Effect[] = [];
  const feed = (type: "down" | "move" | "up" | "tick", x: number, y: number, t: number) => { const [n, f] = cornerStep(g, { type, x, y, t }, c); g = n; if (f) out.push(f); };
  feed("down", 0, 0, 0);
  if (hold) feed("tick", 0, 0, hold);
  if (dx || dy) for (let i = 1; i <= 8; i++) feed("move", (dx * i) / 8, (dy * i) / 8, hold + i);
  feed("up", dx, dy, hold + 50);
  expect(g).toEqual(IDLE);
  return out;
}
const up = (c: Corner) => finger(c, 0, -60), long = (c: Corner) => finger(c, 0, -LONG_PX - 40);

describe("1.0.0 corner rules while a voice note records (item 27)", () => {
  it("a swipe up, with text in the box and without", () => {
    const table = Object.fromEntries(CORNER_RULES.map((r) => [r.id, [up(look(r.id))[0], up(look(r.id, { text: false }))[0]]]));
    expect(table).toEqual({
      "0": ["send", "voice-send"], "1": ["send", "pulse"], "2": ["voice-send", "voice-send"], "3": ["send", "pulse"],
      "4": ["voice-send", "voice-send"], "5": ["voice-send", "voice-send"], "6": ["both", "voice-send"], "7": ["send", "pulse"],
      "8": ["voice-send", "voice-send"], "9": ["send", "pulse"], "10": ["send", "pulse"],
      A: ["send", "voice-send"], B: ["send", "voice-send"], C: ["send", "voice-send"], D: ["voice-send", "voice-send"],
    });
  });

  it("each rule's own move", () => {
    expect(finger(look("1"), -60, 0)).toEqual(["voice-send"]);
    expect(finger(look("0"), -60, 0)).toEqual([]);
    expect(finger(look("2"), 0, 0)).toEqual(["send"]);
    expect([long(look("3")), long(look("A")), long(look("B")), long(look("B", { text: false }))]).toEqual([["voice-send"], ["voice-send"], ["both"], ["voice-send"]]);
    expect(long(look("0"))).toEqual(["send"]); // Length means nothing elsewhere, and one swipe acts once.
    expect(up(look("4", { last: "text" }))).toEqual(["send"]);
    expect(up(look("5", { keyboard: true }))).toEqual(["send"]);
    expect([up(look("10", { before: "text" })), up(look("10", { before: "none", text: false }))]).toEqual([["voice-send"], ["voice-send"]]);
    expect([up(look("D", { last: "text" })), up(look("D", { last: "text", before: "text", text: false })), up(look("D", { before: "voice" }))]).toEqual([["send"], ["voice-send"], ["send"]]);
  });

  it("7 and C: a hold asks, a slide chooses, lifting in place chooses nothing", () => {
    expect(finger(look("7"), -80, 0, 500)).toEqual(["radial", "send"]);
    expect(finger(look("7"), -60, -60, 500)).toEqual(["radial", "voice-send"]);
    expect(finger(look("C"), 0, -80, 500)).toEqual(["radial", "both"]);
    expect(finger(look("C"), 0, 0, 500)).toEqual(["radial"]);
    expect(finger(look("0"), 0, 0, 500)).toEqual([]);
  });

  it("under every rule: down discards only while the box is empty; a tap pauses, except where it sends the text", () => {
    for (const { id } of CORNER_RULES) {
      expect(finger(look(id), 0, 60)).toEqual([]);
      expect(finger(look(id, { text: false }), 0, 60)).toEqual(["voice-discard"]);
      if (id !== "2") expect(finger(look(id), 0, 0)).toEqual(["voice-pause"]);
    }
  });
});

describe("1.0.0 voice note marks (item 27)", () => {
  const msg = (id: string, from: string, text: string, timestamp: number, extra: Partial<ChatMessage> = {}) => ({ id, from, text, timestamp, ...extra }) as ChatMessage;
  const t0 = Date.parse("2026-12-27T20:03:10.400Z");
  const list = [msg("1", "a", "Sounds good.\n\n**Next**: what / which?", t0 - 5000), msg("2", "me", "Which colour?", t0 + 5000), msg("3", "a", "", t0 + 9000, { file: { name: "x.png" } } as never)];

  it("the name carries where it began and was finished, and both read back", () => {
    const name = noteName(t0, markOf(list.slice(0, 1), "regalis"), markOf(list.slice(0, 2), "regalis"), "webm");
    expect(name).toBe("voice-2026-12-27-20-03-10 began after regalis (Sounds good Next what which) finished after Mainiak (Which colour).webm");
    expect(readMarks(name)).toEqual({ began: "after regalis: “Sounds good Next what which”", finished: "after Mainiak: “Which colour”" });
    expect(beganAt(name)).toBe(Date.parse("2026-12-27T20:03:10Z"));
    const other = noteName(t0, null, markOf(list, "regalis"), "m4a");
    expect(readMarks(other)).toEqual({ began: "at the start", finished: "after a file from regalis" });
  });

  it("nothing passed during it: a plain name; long or foreign words stay within a file name", () => {
    const one = markOf(list.slice(0, 1), "regalis");
    expect(noteName(t0, one, one, "webm")).toBe("voice-2026-12-27-20-03-10.webm");
    expect(readMarks("voice-2026-12-27-20-03-10.webm")).toBeNull();
    const far = (s: string) => markOf([msg(s, "a", s.repeat(90), 1)], "regalis");
    for (const s of ["word ", "漢字 ", "😀"]) {
      const name = noteName(t0, far(s), far(s + "x"), "webm");
      expect(name.length).toBeLessThanOrEqual(200);
      expect(new TextEncoder().encode(name).length).toBeLessThanOrEqual(240);
    }
  });

  it("the place in the list where it began, only once something followed", () => {
    expect([...beginnings(list, t0)]).toEqual([["1", "now"]]);
    expect([...beginnings(list.slice(0, 1), t0)]).toEqual([]);
    const name = noteName(t0, markOf(list.slice(0, 1), "a"), markOf(list, "a"), "webm");
    expect([...beginnings([...list, msg("4", "me", name, t0 + 20000, { file: { name, voice: {} } } as never)], null)]).toEqual([["1", "sent"]]);
  });
});
