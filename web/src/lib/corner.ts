import { HOLD_MS, IDLE, SLOP_PX, SWIPE_PX, pick, type Effect, type Gesture, type GestureEvent, type RadialOption } from "./gesture.ts";

/**
 * What the corner does while a voice note records (1.0.0 item 27, D43). Rule "0" is the one agreed on; the others are
 * experiments, switched per device in Settings until one is chosen, then the rest of this file goes.
 * The recording pill in the text box works the same under every rule.
 */
export const CORNER_RULES = [
  { id: "0", name: "Box decides", says: "Swipe up sends the text if the box holds any, otherwise the voice note." },
  { id: "1", name: "Two directions", says: "Swipe up sends the text, swipe left sends the voice note." },
  { id: "2", name: "Tap for text", says: "Tap sends the text, swipe up sends the voice note. Pause on the pill." },
  { id: "3", name: "Short and long", says: "A short swipe sends the text, a long swipe sends the voice note." },
  { id: "4", name: "Last touched", says: "Swipe up sends whichever you worked on last." },
  { id: "5", name: "Keyboard decides", says: "Keyboard open: swipe up sends the text. Closed: the voice note." },
  { id: "6", name: "Both at once", says: "Swipe up sends the text and the voice note together." },
  { id: "7", name: "Ask by holding", says: "Swipe up sends the text. Hold the corner to choose Text or Voice note." },
  { id: "8", name: "Corner is voice", says: "Swipe up sends the voice note. A button in the box sends the text." },
  { id: "9", name: "Corner is text", says: "Swipe up sends the text. Only the pill sends the voice note." },
  { id: "10", name: "Swipe twice", says: "One swipe sends the text, a second within two seconds sends the voice note." },
  { id: "A", name: "0 and 3", says: "The box decides on a short swipe. A long swipe always sends the voice note." },
  { id: "B", name: "0 and 6", says: "The box decides on a short swipe. A long swipe sends both." },
  { id: "C", name: "0 and 7", says: "The box decides on a swipe. Hold to choose Text, Voice note or Both." },
  { id: "D", name: "4 and 10", says: "Last touched decides. A second swipe within two seconds sends the other one." },
] as const;
export type CornerRule = (typeof CORNER_RULES)[number]["id"];

/** What the rules look at when the finger acts. */
export interface Corner {
  rule: CornerRule;
  /** The text box holds text. */
  text: boolean;
  keyboard: boolean;
  /** What he worked on last. */
  last: "text" | "voice";
  /** What the swipe less than two seconds ago sent, if there was one ("none": it had nothing to send). */
  before: "text" | "voice" | "none" | null;
}

/** A swipe this long is a long one; reaching it acts at once, a short one acts when the finger lifts. */
export const LONG_PX = 130;
/** A second swipe counts as second for this long (rules 10 and D). */
export const TWICE_MS = 2000;

const LENGTH: ReadonlySet<CornerRule> = new Set(["3", "A", "B"]);
const ASKS: ReadonlySet<CornerRule> = new Set(["7", "C"]);

/** The choices of rules 7 and C, placed as the switcher's own. */
export function choices(rule: CornerRule): readonly { id: RadialOption; label: string; angle: number }[] {
  const two = [{ id: "text", label: "Text", angle: 180 }, { id: "note", label: "Voice note", angle: 135 }] as const;
  return rule === "C" ? [...two, { id: "both", label: "Both", angle: 90 }] : two;
}

/** What a swipe up sends. "pulse": nothing to send, the corner only lights up. */
export function swipeUp(c: Corner, long = false): Effect {
  const text: Effect = c.text ? "send" : "pulse", both: Effect = c.text ? "both" : "voice-send";
  const box: Effect = c.text ? "send" : "voice-send";
  const last = c.last === "text" ? box : "voice-send";
  switch (c.rule) {
    case "0": case "C": return box;
    case "1": case "7": case "9": return text;
    case "2": case "8": return "voice-send";
    case "3": return long ? "voice-send" : text;
    case "4": return last;
    case "5": return c.keyboard ? text : "voice-send";
    case "6": return both;
    case "10": return c.before === "text" || c.before === "none" ? "voice-send" : text;
    case "A": return long ? "voice-send" : box;
    case "B": return long ? both : box;
    case "D": return c.before === "text" ? "voice-send" : c.before === "voice" ? text : last;
  }
}

/** One step of the corner while a note records and the finger that started it has lifted. */
export function cornerStep(g: Gesture, e: GestureEvent, c: Corner): [Gesture, Effect] {
  if (e.type === "cancel") return [IDLE, null];
  if (g.phase === "idle") return e.type === "down" ? [{ phase: "press", x: e.x, y: e.y, t: e.t, moved: false }, null] : [g, null];
  const dx = e.x - g.x, dy = e.y - g.y;
  if (g.phase === "radial") {
    if (e.type === "tick") return [g, null];
    const target = pick(dx, dy, choices(c.rule));
    if (e.type === "move") return [{ ...g, target, at: { x: e.x, y: e.y } }, null];
    return [IDLE, target === "text" ? (c.text ? "send" : "pulse") : target === "note" ? "voice-send" : target === "both" ? (c.text ? "both" : "voice-send") : null];
  }
  const up = -dy >= SWIPE_PX && Math.abs(dx) < -dy;
  if (e.type === "move") {
    // A swipe down throws the note away only while the box is empty, so a slip never costs both.
    if (dy >= SWIPE_PX && Math.abs(dx) < dy) return [IDLE, c.text ? null : "voice-discard"];
    if (c.rule === "1" && -dx >= SWIPE_PX && Math.abs(dy) < -dx) return [IDLE, "voice-send"];
    if (up && (!LENGTH.has(c.rule) || -dy >= LONG_PX)) return [IDLE, swipeUp(c, LENGTH.has(c.rule))];
    const moved = g.moved || Math.hypot(dx, dy) > SLOP_PX;
    return moved === g.moved ? [g, null] : [{ ...g, moved }, null];
  }
  if (e.type === "tick") return ASKS.has(c.rule) && !g.moved && e.t - g.t >= HOLD_MS ? [{ phase: "radial", x: g.x, y: g.y, target: null, since: e.t }, "radial"] : [g, null];
  if (e.type !== "up") return [g, null];
  if (up) return [IDLE, swipeUp(c)];
  if (g.moved || e.t - g.t >= HOLD_MS) return [IDLE, null];
  return [IDLE, c.rule === "2" ? (c.text ? "send" : "pulse") : "voice-pause"];
}
