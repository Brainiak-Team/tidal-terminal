import { useEffect, useRef, useState, type PointerEvent } from "react";
import { createPortal } from "react-dom";
import { CornerIcon } from "./CornerIcon.tsx";
import { choices, cornerStep, type Corner } from "../lib/corner.ts";
import { IDLE, RADIAL, step, type Effect, type Gesture, type GestureEvent, type Voice } from "../lib/gesture.ts";

/** Where the radial options sit from the thumb, in px. */
const REACH = 118;
/** The middle of the glow, from the corner circle's own place on the screen. */
const middle = (el: Element | null) => { const r = el?.getBoundingClientRect(); return r ? { left: r.left + r.width / 2, top: r.top + r.height / 2 } : undefined; };

/**
 * The fused send-switcher (D48) at the bottom-right corner glow, on phone and tablet: swipe up sends, a hold opens
 * the radial (Voice, Agents, Chat), a tap only pulses. While a voice note records the corner follows the rule chosen in
 * Settings (1.0.0 item 27, lib/corner.ts); the finger that started the note can still go on into the swipe. In light theme the glow is a dot stipple (CSS).
 */
export function SendSwitcher({ mode, corner, sending = false, onEffect }: {
  mode: Voice["mode"];
  /** What the corner's rule looks at, read when the finger acts. */
  corner: () => Corner;
  /** A text of mine is still sending: the glow pulses brighter (D3). */
  sending?: boolean;
  onEffect: (effect: Exclude<Effect, null | "radial">) => void;
}) {
  const recording = mode !== "off";
  const [gesture, setGesture] = useState<Gesture>(IDLE);
  const [pulse, setPulse] = useState(0);
  const g = useRef<Gesture>(IDLE);
  const pointer = useRef<number | null>(null);
  const glow = useRef<HTMLDivElement>(null);
  const rec = useRef(recording);
  rec.current = recording;
  const rule = useRef<Corner | null>(null);
  const effect = useRef(onEffect);
  effect.current = onEffect;

  const feed = (e: GestureEvent) => {
    const started = g.current.phase === "press" && g.current.voice;
    if (rec.current && !started && g.current.phase === "idle") rule.current = corner();
    const [next, out] = rec.current && !started && rule.current ? cornerStep(g.current, e, rule.current) : step(g.current, e, rec.current);
    g.current = next;
    setGesture(next);
    if (out === "pulse") { setPulse((n) => n + 1); if (rec.current) effect.current(out); }
    else if (out === "radial") navigator.vibrate?.(8);
    else if (out) effect.current(out);
  };

  // The hold and the dwell on Voice are timed, so the machine needs a clock while a finger is down.
  useEffect(() => {
    if (gesture.phase === "idle") return;
    const timer = setInterval(() => feed({ type: "tick", x: 0, y: 0, t: performance.now() }), 40);
    return () => clearInterval(timer);
  }, [gesture.phase]);

  const ev = (type: GestureEvent["type"], e: PointerEvent) => ({ type, x: e.clientX, y: e.clientY, t: performance.now() });
  const down = (e: PointerEvent<HTMLDivElement>) => {
    if (pointer.current !== null) return;
    pointer.current = e.pointerId;
    e.currentTarget.setPointerCapture(e.pointerId);
    feed(ev("down", e));
  };
  const move = (e: PointerEvent) => { if (e.pointerId === pointer.current) feed(ev("move", e)); };
  const up = (e: PointerEvent) => { if (e.pointerId === pointer.current) { pointer.current = null; feed(ev("up", e)); } };
  const cancel = (e: PointerEvent) => { if (e.pointerId === pointer.current) { pointer.current = null; feed(ev("cancel", e)); } };

  return (
    <>
      <div
        ref={glow}
        className={`sw${recording ? ` rec ${mode}` : ""}${sending && !recording ? " sending" : ""}${pulse ? ` pulse${pulse % 2}` : ""}`}
        data-testid="switcher"
        role="button"
        aria-label={recording ? "Voice note recording: swipe up to send" : "Send: swipe up. Hold for the switcher"}
        onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={cancel}
        onMouseDown={(e) => { if (recording) e.preventDefault(); /* a tap or swipe leaves the keyboard open while talking */ }}
        onContextMenu={(e) => e.preventDefault()}
      />
      {/* On the page itself: inside the chat, the chat's own effects would move and clip it (tablet landscape). */}
      {gesture.phase === "radial" && createPortal(
        <div className={`radial${recording ? " rec" : ""}`} aria-hidden="true">
          <span className="bloom" data-testid="bloom" style={middle(glow.current)} />
          {(recording && rule.current ? choices(rule.current.rule) : RADIAL).map((o) => {
            const a = (o.angle * Math.PI) / 180;
            return (
              <span key={o.id} className={`opt${gesture.target === o.id ? " on" : ""}`} data-opt={o.id}
                style={{ left: gesture.x + REACH * Math.cos(a), top: gesture.y - REACH * Math.sin(a) }}>
                <CornerIcon id={o.id} />
              </span>
            );
          })}
          <span className="origin" style={{ left: gesture.x, top: gesture.y }} />
        </div>, document.body)}
    </>
  );
}
