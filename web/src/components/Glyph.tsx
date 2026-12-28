import { useMemo, type CSSProperties } from "react";
import { GLYPHS, glyphShape, LIGHT_LABEL, LIGHT_SHAPES, pulseDelay, type GlyphState, type Light as LightState } from "../lib/glyphs.ts";

/** Read once per state: a new delay on a running animation makes it jump, and two pulses drift apart. */
const useSync = (state: string) => useMemo(pulseDelay, [state]);

/** A status light (D21, P1 D9): shape and fill carry the state, the hue only adds light. Idle shows none. */
export function Light({ state, inline = false }: { state: LightState; inline?: boolean }) {
  const sync = useSync(state);
  if (state === "idle") return null;
  const style = { "--sync": sync } as CSSProperties;
  return (
    <span className={`light ${state}${inline ? " inline" : ""}`} style={style} title={LIGHT_LABEL[state]} role="img" aria-label={LIGHT_LABEL[state]} data-light={state}>
      <svg viewBox="0 0 12 12">
        {state === "working" && <><circle className="ring" cx="6" cy="6" r="4.6" /><path className="f" d={LIGHT_SHAPES.working} /><circle className="core" cx="5.2" cy="5" r="1.9" /></>}
        {state === "waiting" && <><path className="f" d={LIGHT_SHAPES.waiting} /><circle className="core" cx="6" cy="5.2" r="1.7" /></>}
        {state === "blockage" && <><path className="f" d={LIGHT_SHAPES.blockage} /><path className="k" d={LIGHT_SHAPES.blockageMark} /></>}
      </svg>
    </span>
  );
}

/**
 * An agent's placeholder glyph (D68) with its P1 D9 signals: lit when awake, unlit when sleeping, on and off when down
 * (on the strip's shared clock); its light at the corner; the unread dot beside it.
 */
export function Glyph({ code, light, state = "awake", unread = false, size }: { code: string; light?: LightState; state?: GlyphState; unread?: boolean; size?: "sm" }) {
  const shape = glyphShape(code);
  const sync = useSync(state);
  const style = { "--acc": GLYPHS.includes(code) ? `var(--acc-${code})` : "var(--ink)", "--sync": sync } as CSSProperties;
  return (
    <span className={`glyph ${state}${size ? ` ${size}` : ""}`} style={style} data-state={state}>
      <svg viewBox="0 0 20 20" overflow="visible" aria-hidden="true">
        {shape.haze && <path className="haze" d={shape.haze} />}
        <path d={shape.body} />
      </svg>
      {light && <Light state={light} />}
      {unread && <span className="unread" role="img" aria-label="unread" title="unread" data-testid="unread" />}
    </span>
  );
}
