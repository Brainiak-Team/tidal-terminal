/** 1.0.0 items 1, 2 and 26: line differences between two texts, with the changed words inside a changed line. */

export interface Part { text: string; hot: boolean }
export interface Line { kind: "same" | "add" | "del"; text: string; parts?: Part[] }
/** A stretch on screen: lines shown, or unchanged lines folded away. */
export type Stretch = { fold: false; lines: Line[] } | { fold: true; lines: Line[] };

/** Past this many differences the search stops and the rest counts as replaced: slow and unreadable either way. */
const MAX_EDITS = 1500;

/** Myers: the longest run of shared items in order. Returns pairs of indexes [i in a, j in b]. */
export function shared(a: readonly string[], b: readonly string[], max = MAX_EDITS): Array<[number, number]> {
  let head = 0;
  while (head < a.length && head < b.length && a[head] === b[head]) head++;
  let tail = 0;
  while (tail < a.length - head && tail < b.length - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail++;
  const n = a.length - head - tail, m = b.length - head - tail;
  const pairs: Array<[number, number]> = [];
  for (let i = 0; i < head; i++) pairs.push([i, i]);
  if (n && m) {
    const limit = Math.min(n + m, max);
    const v = new Int32Array(2 * limit + 3), o = limit + 1;
    const trace: Int32Array[] = [];
    let end = -1;
    for (let d = 0; d <= limit && end < 0; d++) {
      trace.push(v.slice(o - d - 1, o + d + 2)); // only what step d can read back
      for (let k = -d; k <= d; k += 2) {
        let x = k === -d || (k !== d && v[o + k - 1] < v[o + k + 1]) ? v[o + k + 1] : v[o + k - 1] + 1;
        while (x < n && x - k < m && a[head + x] === b[head + x - k]) x++;
        v[o + k] = x;
        if (x >= n && x - k >= m) { end = d; break; }
      }
    }
    if (end >= 0) {
      const mid: Array<[number, number]> = [];
      let x = n, y = m;
      for (let d = end; d >= 0; d--) {
        const t = trace[d], at = (k: number) => t[k + d + 1];
        const k = x - y;
        const from = k === -d || (k !== d && at(k - 1) < at(k + 1)) ? k + 1 : k - 1;
        const px = d ? at(from) : 0, py = px - (d ? from : 0);
        while (x > px && y > py && x > 0 && y > 0 && a[head + x - 1] === b[head + y - 1]) { x--; y--; mid.push([head + x, head + y]); }
        x = px; y = py;
      }
      pairs.push(...mid.reverse());
    }
  }
  for (let i = tail; i > 0; i--) pairs.push([a.length - i, b.length - i]);
  return pairs;
}

const lines = (t: string): string[] => { if (!t) return []; const l = t.split("\n"); if (l.at(-1) === "") l.pop(); return l; };
const words = (t: string): string[] => t.match(/\s+|[\p{L}\p{N}_]+|[^\s\p{L}\p{N}_]/gu) ?? [];

function parts(all: string[], kept: Set<number>): Part[] {
  const out: Part[] = [];
  all.forEach((text, i) => { const hot = !kept.has(i); const last = out.at(-1); if (last && last.hot === hot) last.text += text; else out.push({ text, hot }); });
  return out;
}

/** Marks the words that changed when two lines are versions of each other; unrelated lines stay plain. */
function pair(del: Line, add: Line): void {
  const a = words(del.text), b = words(add.text);
  if (a.length > 600 || b.length > 600) return;
  const both = shared(a, b, 400);
  const same = both.reduce((n, [i]) => n + a[i].trim().length, 0);
  if (same < Math.max(del.text.trim().length, add.text.trim().length) * 0.3) return;
  del.parts = parts(a, new Set(both.map(([i]) => i)));
  add.parts = parts(b, new Set(both.map(([, j]) => j)));
}

export function lineDiff(from: string, to: string): Line[] {
  const a = lines(from), b = lines(to);
  const out: Line[] = [];
  let i = 0, j = 0;
  const gap = (ni: number, nj: number) => {
    const del = a.slice(i, ni).map((text): Line => ({ kind: "del", text }));
    const add = b.slice(j, nj).map((text): Line => ({ kind: "add", text }));
    for (let k = 0; k < Math.min(del.length, add.length); k++) pair(del[k], add[k]);
    out.push(...del, ...add);
  };
  for (const [ni, nj] of shared(a, b)) { gap(ni, nj); out.push({ kind: "same", text: a[ni] }); i = ni + 1; j = nj + 1; }
  gap(a.length, b.length);
  return out;
}

/** Unchanged lines more than `around` away from a change are folded; a fold of one or two lines is not worth a tap. */
export function stretches(diff: Line[], around = 3): Stretch[] {
  const near = new Array<boolean>(diff.length).fill(false);
  diff.forEach((l, i) => { if (l.kind !== "same") for (let k = Math.max(0, i - around); k <= Math.min(diff.length - 1, i + around); k++) near[k] = true; });
  const out: Stretch[] = [];
  for (let i = 0; i < diff.length;) {
    let j = i;
    while (j < diff.length && near[j] === near[i]) j++;
    const run = diff.slice(i, j), fold = !near[i] && run.length > 2;
    const last = out.at(-1);
    if (!fold && last && !last.fold) last.lines.push(...run); else out.push({ fold, lines: run });
    i = j;
  }
  return out;
}

export const counts = (diff: Line[]): { added: number; removed: number } => ({ added: diff.filter((l) => l.kind === "add").length, removed: diff.filter((l) => l.kind === "del").length });
