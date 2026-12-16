import { useEffect, useMemo, useState } from "react";

/**
 * Circuitry (D74): faint traces in the ground showing dimly through the panes, and one live trace from the open
 * standing chat in the sidebar to the chat's title. Dark theme only and off under reduced motion (CSS hides it);
 * laptop layout only. Ported from the mockups' circ.js.
 */
export function Circuitry({ watch }: { watch: unknown }) {
  const [size, setSize] = useState({ w: innerWidth, h: innerHeight });
  const [live, setLive] = useState("");
  const w = Math.max(size.w, 1440), h = Math.max(size.h, 900);
  const ground = useMemo(() => field(w, h, 70, 24), [w, h]);

  useEffect(() => {
    const on = () => setSize({ w: innerWidth, h: innerHeight });
    addEventListener("resize", on);
    return () => removeEventListener("resize", on);
  }, []);

  // The live trace waits for layout, and is drawn only when both of its ends exist.
  useEffect(() => {
    const t = setTimeout(() => setLive(liveTrace()), 60);
    return () => clearTimeout(t);
  }, [watch, size]);

  return (
    <>
      <svg className="circ cg" width={w} height={h} aria-hidden="true" dangerouslySetInnerHTML={{ __html: ground }} />
      <svg className="circ lv" width={size.w} height={size.h} aria-hidden="true" dangerouslySetInnerHTML={{ __html: live }} />
    </>
  );
}

// Only numbers built here go into these SVG strings; no message text ever does.
function trace(x: number, y: number, g: number, len1: number, len2: number, [dx, dy]: number[], [tx, ty]: number[]): string {
  const r = 6, x1 = x + dx * len1 * g, y1 = y + dy * len1 * g, x2 = x1 + tx * len2 * g, y2 = y1 + ty * len2 * g;
  const d = `M${x} ${y} L${x1 - dx * r} ${y1 - dy * r} Q${x1} ${y1} ${x1 + tx * r} ${y1 + ty * r} L${x2} ${y2}`;
  return `<path d="${d}"/><circle cx="${x}" cy="${y}" r="1.8" class="n"/><circle cx="${x2}" cy="${y2}" r="2.8" class="o"/>`;
}

function field(w: number, h: number, count: number, g: number): string {
  let seed = 7;
  const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const dirs = [[1, 0], [-1, 0], [0, 1], [0, -1]];
  let s = "";
  for (let i = 0; i < count; i++) {
    const x = Math.round((rnd() * w) / g) * g, y = Math.round((rnd() * h) / g) * g, d = dirs[Math.floor(rnd() * 4)];
    const t = d[0] ? [0, rnd() < 0.5 ? 1 : -1] : [rnd() < 0.5 ? 1 : -1, 0];
    s += trace(x, y, g, 2 + Math.floor(rnd() * 5), 1 + Math.floor(rnd() * 4), d, t);
  }
  return s;
}

function liveTrace(): string {
  const on = document.querySelector(".side .c.on"), title = document.querySelector(".chat .bar b"), side = document.querySelector(".side"), chat = document.querySelector(".chat");
  if (!on || !title || !side || !chat) return "";
  const c = on.getBoundingClientRect(), s = side.getBoundingClientRect(), ch = chat.getBoundingClientRect(), b = title.getBoundingClientRect();
  const rr = 7, gx = (s.right + ch.left) / 2, cy = c.top + c.height / 2, by = b.top + b.height / 2 + 1;
  const bend = Math.abs(by - cy) < rr * 2
    ? `M${c.right - 12} ${cy} L${b.left - 10} ${by}`
    : `M${c.right - 12} ${cy} L${gx - rr} ${cy} Q${gx} ${cy} ${gx} ${cy + (by > cy ? rr : -rr)} L${gx} ${by + (by > cy ? -rr : rr)} Q${gx} ${by} ${gx + rr} ${by} L${b.left - 10} ${by}`;
  return `<path class="t" d="${bend}"/><path class="t f" d="${bend}"/><circle class="hn" cx="${b.left - 10}" cy="${by}" r="3"/>`;
}
