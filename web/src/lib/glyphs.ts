/**
 * Placeholder blob glyphs (D68: identity only, one blob per agent, all soft with a haze since 0.5.2) and the status light
 * shapes (D21, amended by 0.4.0 P1 D9). Ported from the mockups' tt.js. Shape tells the state; colour never alone (D50).
 */
export type Light = "idle" | "working" | "waiting" | "blockage";
/** Idle shows no light (P1 D9); the three lights shown. */
export const LIGHTS: readonly Light[] = ["working", "waiting", "blockage"];
/** P1 D9 glyph: lit awake, unlit sleeping, its light on and off when down. */
export type GlyphState = "awake" | "sleeping" | "down";
/** One shared clock for everything that pulses on the strip (P1 D9): animation phase anchored to the page's time origin. */
export const PULSE_EPOCH_MS = 4800;
export const pulseDelay = () => `${-(performance.now() % PULSE_EPOCH_MS)}ms`;

type Term = [k: number, amp: number, phase: number];
/** [lobe terms, points, soft, haze] — the same table as the wireframes. */
const TABLE: Record<string, [Term[], number, boolean, boolean]> = {
  pa: [[[3, 0.2, 3.14], [6, 0.05, 0]], 40, true, true],
  al: [[[1, 0.14, 0.6], [4, 0.17, 1.2]], 40, true, true],
  re: [[[2, 0.24, 0.7], [3, 0.06, 0]], 40, true, true],
  pi: [[[5, 0.17, 0], [1, 0.05, 1]], 40, true, true],
  li: [[[4, 0.13, 3.14], [8, 0.04, 0]], 40, true, true],
  cr: [[[2, 0.12, 1], [6, 0.1, 0.4]], 40, true, true],
  ka: [[[8, 0.15, 0], [2, 0.09, 3.14]], 40, true, true],
};
export const GLYPHS = Object.keys(TABLE);

/** A closed blob around (cx, cy): straight edges when angular, a Catmull-Rom curve when soft. */
export function blobPath(cx: number, cy: number, r: number, terms: Term[], n: number, soft: boolean): string {
  const p: [number, number][] = [];
  for (let i = 0; i < n; i++) {
    const t = (i / n) * Math.PI * 2 - Math.PI / 2;
    let k = 1;
    for (const [m, a, ph] of terms) k += a * Math.cos(m * t + ph);
    p.push([cx + r * k * Math.cos(t), cy + r * k * Math.sin(t)]);
  }
  const f = (v: number) => v.toFixed(2);
  if (!soft) return "M" + p.map((q) => q.map(f).join(" ")).join(" L") + " Z";
  let d = `M${f(p[0][0])} ${f(p[0][1])}`;
  for (let i = 0; i < n; i++) {
    const a = p[(i - 1 + n) % n], b = p[i], c = p[(i + 1) % n], e = p[(i + 2) % n];
    d += ` C${f(b[0] + (c[0] - a[0]) / 6)} ${f(b[1] + (c[1] - a[1]) / 6)} ${f(c[0] - (e[0] - b[0]) / 6)} ${f(c[1] - (e[1] - b[1]) / 6)} ${f(c[0])} ${f(c[1])}`;
  }
  return d + " Z";
}

export interface GlyphShape { body: string; haze: string | null }
const shapes = new Map<string, GlyphShape>();
/** The glyph for a code; an unknown code falls back to a plain soft blob, so a new agent still shows. */
export function glyphShape(code: string): GlyphShape {
  let s = shapes.get(code);
  if (!s) {
    const [terms, n, soft, haze] = TABLE[code] ?? [[[3, 0.1, 0]], 40, true, false];
    s = { body: blobPath(10, 10, 6.6, terms, n, soft), haze: haze ? blobPath(10, 10, 9.4, terms, n, true) : null };
    shapes.set(code, s);
  }
  return s;
}

/** Light shapes in a 12×12 box: working a solid blob; waiting a diamond; blockage a triangle with a cut mark. */
export const LIGHT_SHAPES = {
  idle: blobPath(6, 6, 4.4, [[2, 0.05, 0.6]], 24, true),
  working: blobPath(6, 6, 4.9, [[2, 0.06, 0.6], [3, 0.04, 0]], 24, true),
  waiting: "M6 .4 Q7 .4 11 5 Q11.8 6 11 7 Q7 11.6 6 11.6 Q5 11.6 1 7 Q.2 6 1 5 Q5 .4 6 .4 Z",
  blockage: "M6 .6 Q6.9 .6 7.4 1.5 L11.5 9.6 Q12 10.8 10.7 11.1 L1.3 11.1 Q0 10.8 .5 9.6 L4.6 1.5 Q5.1 .6 6 .6 Z",
  blockageMark: "M6 4.2 L6 7.2 M6 9.1 L6 9.15",
};

export const LIGHT_LABEL: Record<Light, string> = { idle: "idle", working: "working", waiting: "waiting on you", blockage: "blockage" };

/** The words for an agent's signals: its glyph state when not awake, then its light. */
export function statusLabel(a: { light: Light; state: GlyphState; unread?: boolean }): string {
  const parts: string[] = [];
  if (a.state !== "awake") parts.push(a.state);
  if (a.light !== "idle" || !parts.length) parts.push(LIGHT_LABEL[a.light]);
  if (a.unread) parts.push("unread");
  return parts.join(" · ");
}
