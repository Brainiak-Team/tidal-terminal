/**
 * Placeholder blob glyphs (D68: identity only, one blob per agent, some soft, some angular) and the four status light
 * shapes (D21). Ported from the mockups' tt.js. Shape tells the state; colour never alone (D50).
 */
export type Light = "idle" | "working" | "waiting" | "down";
export const LIGHTS: readonly Light[] = ["idle", "working", "waiting", "down"];

type Term = [k: number, amp: number, phase: number];
/** [lobe terms, points, soft, haze] — the same table as the wireframes. */
const TABLE: Record<string, [Term[], number, boolean, boolean]> = {
  pa: [[[3, 0.16, 0], [5, 0.06, 1]], 40, true, true],
  al: [[[3, 0.28, 0.5], [7, 0.1, 0]], 7, false, false],
  re: [[[2, 0.22, 0.3], [4, 0.08, 2]], 40, true, false],
  pi: [[[5, 0.2, 0]], 40, true, true],
  li: [[[4, 0.18, 1], [9, 0.12, 0]], 9, false, false],
  cr: [[[2, 0.12, 1], [6, 0.1, 0.4]], 40, true, true],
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

/** Light shapes in a 12×12 box: idle the one hollow form; working a solid blob; waiting a diamond; down a cut square. */
export const LIGHT_SHAPES = {
  idle: blobPath(6, 6, 4.4, [[2, 0.05, 0.6]], 24, true),
  working: blobPath(6, 6, 4.9, [[2, 0.06, 0.6], [3, 0.04, 0]], 24, true),
  waiting: "M6 .4 Q7 .4 11 5 Q11.8 6 11 7 Q7 11.6 6 11.6 Q5 11.6 1 7 Q.2 6 1 5 Q5 .4 6 .4 Z",
  down: "M3.8 3.8 L8.2 8.2 M8.2 3.8 L3.8 8.2",
};

export const LIGHT_LABEL: Record<Light, string> = { idle: "idle", working: "working", waiting: "waiting on you", down: "down" };
