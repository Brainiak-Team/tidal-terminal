import type { CSSProperties } from "react";
import { GLYPHS, glyphShape, LIGHT_LABEL, LIGHT_SHAPES, type Light as LightState } from "../lib/glyphs.ts";

/** A status light (D21): shape and fill carry the state, the hue only adds light. */
export function Light({ state, inline = false }: { state: LightState; inline?: boolean }) {
  return (
    <span className={`light ${state}${inline ? " inline" : ""}`} title={LIGHT_LABEL[state]} role="img" aria-label={LIGHT_LABEL[state]} data-light={state}>
      <svg viewBox="0 0 12 12">
        {state === "idle" && <path className="s" d={LIGHT_SHAPES.idle} />}
        {state === "working" && <><circle className="ring" cx="6" cy="6" r="4.6" /><path className="f" d={LIGHT_SHAPES.working} /><circle className="core" cx="5.2" cy="5" r="1.9" /></>}
        {state === "waiting" && <><path className="f" d={LIGHT_SHAPES.waiting} /><circle className="core" cx="6" cy="5.2" r="1.7" /></>}
        {state === "down" && <><rect className="f" x="1" y="1" width="10" height="10" rx="3.2" /><path className="k" d={LIGHT_SHAPES.down} /></>}
      </svg>
    </span>
  );
}

/** An agent's placeholder glyph (D68), with its light at the corner when given. */
export function Glyph({ code, light, size }: { code: string; light?: LightState; size?: "sm" }) {
  const shape = glyphShape(code);
  const style = { "--acc": GLYPHS.includes(code) ? `var(--acc-${code})` : "var(--ink)" } as CSSProperties;
  return (
    <span className={`glyph${size ? ` ${size}` : ""}`} style={style}>
      <svg viewBox="0 0 20 20" overflow="visible" aria-hidden="true">
        {shape.haze && <path className="haze" d={shape.haze} />}
        <path d={shape.body} />
      </svg>
      {light && <Light state={light} />}
    </span>
  );
}
