import { describe, expect, it } from "vitest";
import { chunksOf, hasMarkers, type Chunk } from "../../server/mirrors.ts";
import { counts, lineDiff, shared, stretches } from "../../web/src/lib/diff.ts";
import { joined, theirLabel } from "../../web/src/lib/conflict.ts";

const undo = (d: ReturnType<typeof lineDiff>, kind: "add" | "del") => d.filter((l) => l.kind !== kind).map((l) => l.text);

describe("line differences (1.0.0 items 1, 2, 26)", () => {
  it("both versions can be read back from any difference, and the shared run is as long as possible", () => {
    let seed = 7;
    const r = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
    const lcs = (a: string[], b: string[]) => { const t = a.map(() => new Array<number>(b.length + 1).fill(0)).concat([new Array<number>(b.length + 1).fill(0)]); for (let i = a.length - 1; i >= 0; i--) for (let j = b.length - 1; j >= 0; j--) t[i][j] = a[i] === b[j] ? t[i + 1][j + 1] + 1 : Math.max(t[i + 1][j], t[i][j + 1]); return t[0][0]; };
    for (let n = 0; n < 400; n++) {
      const a = Array.from({ length: r(14) }, () => "abcd"[r(4)]), b = Array.from({ length: r(14) }, () => "abcd"[r(4)]);
      const d = lineDiff(a.join("\n"), b.join("\n"));
      expect(undo(d, "add")).toEqual(a);
      expect(undo(d, "del")).toEqual(b);
      expect(shared(a, b)).toHaveLength(lcs(a, b));
    }
  });

  it("marks the changed words, folds what is far from a change, and stays quick on a large rewrite", () => {
    const from = Array.from({ length: 40 }, (_, i) => `line ${i}`);
    const to = from.with(20, "line twenty");
    const d = lineDiff(from.join("\n"), to.join("\n"));
    expect(counts(d)).toEqual({ added: 1, removed: 1 });
    expect(d.find((l) => l.kind === "add")?.parts).toEqual([{ text: "line ", hot: false }, { text: "twenty", hot: true }]);
    expect(stretches(d).map((s) => [s.fold, s.lines.length])).toEqual([[true, 17], [false, 8], [true, 16]]);
    const big = (p: string) => Array.from({ length: 6000 }, (_, i) => `${p}${i}`).join("\n");
    const t = performance.now();
    expect(counts(lineDiff(big("a"), big("b")))).toEqual({ added: 6000, removed: 6000 });
    expect(performance.now() - t).toBeLessThan(2000);
  });
});

describe("conflict spots (1.0.0 item 2)", () => {
  const m = (c: string) => c.repeat(61);
  it("cuts git's output into agreed text and spots, and joins only when all are decided", () => {
    const chunks = chunksOf(`top\n${m("<")} a\nmine\n${m("|")} b\nold\n${m("=")}\ntheirs\n${m(">")} c\nend\n`);
    expect(chunks).toEqual([{ spot: false, text: "top\n" }, { spot: true, mine: "mine\n", base: "old\n", theirs: "theirs\n" }, { spot: false, text: "end\n" }] satisfies Chunk[]);
    expect(() => joined(chunks, {})).toThrow(/Decide/);
    expect(joined(chunks, { 1: { from: "theirs" } })).toBe("top\ntheirs\nend\n");
    expect(joined(chunks, { 1: { from: "own", text: "both" } })).toBe("top\nboth\nend\n");
  });
  it("knows leftover markers from a heading underline, and names whose change it is", () => {
    expect(hasMarkers("Title\n=======\ntext\n")).toBe(false);
    expect(hasMarkers("a\n<<<<<<< x\nb\n=======\nc\n>>>>>>> y\n")).toBe(true);
    expect([theirLabel("regalis", null), theirLabel("regalis", "Obsidian"), theirLabel("regalis", "picta")]).toEqual(["Your change", "Your change", "picta's change"]);
  });
});
