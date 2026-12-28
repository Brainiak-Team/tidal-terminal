import { HOLD_MS, IDLE, leftward, SLOP_PX, SWIPE_PX, type Effect, type Gesture, type GestureEvent } from "./gesture.ts";

/**
 * One step of the corner while a voice note records and the finger that started it has lifted (1.0.0 item 27). The
 * text box decides: with text in it a swipe up sends the text, empty it sends the voice note. A swipe
 * left turns the note into text, after what the box holds (item 22). A tap pauses or goes on.
 */
export function cornerStep(g: Gesture, e: GestureEvent, text: boolean): [Gesture, Effect] {
  if (e.type === "cancel") return [IDLE, null];
  if (g.phase !== "press") return e.type === "down" ? [{ phase: "press", x: e.x, y: e.y, t: e.t, moved: false }, null] : [IDLE, null];
  const dx = e.x - g.x, dy = e.y - g.y;
  if (e.type === "move") {
    // A swipe down throws the note away only while the box is empty, so a slip never costs both.
    if (dy >= SWIPE_PX && Math.abs(dx) < dy) return [IDLE, text ? null : "voice-discard"];
    if (-dy >= SWIPE_PX && Math.abs(dx) < -dy) return [IDLE, text ? "send" : "voice-send"];
    if (leftward(dx, dy)) return [IDLE, "voice-transcribe"];
    const moved = g.moved || Math.hypot(dx, dy) > SLOP_PX;
    return moved === g.moved ? [g, null] : [{ ...g, moved }, null];
  }
  if (e.type !== "up") return [g, null];
  return [IDLE, g.moved || e.t - g.t >= HOLD_MS ? null : "voice-pause"];
}
