import type { Chunk } from "../../../server/mirrors.ts";

/** What Mainiak chose for one spot of a conflict (1.0.0 item 2). */
export type Pick = { from: "mine" | "theirs" | "base" } | { from: "own"; text: string };

/** The file as decided. Throws while a spot is open: nothing undecided can be put together, let alone saved. */
export function joined(chunks: readonly Chunk[], picks: Readonly<Record<number, Pick>>): string {
  return chunks.map((c, i) => {
    if (!c.spot) return c.text;
    const p = picks[i];
    if (!p) throw new Error("Decide each spot first.");
    if (p.from !== "own") return c[p.from];
    // Own wording ends its line, so the text after it does not join it.
    return p.text && !p.text.endsWith("\n") && i < chunks.length - 1 ? `${p.text}\n` : p.text;
  }).join("");
}

/** Whose change the project already holds: his own unless another agent (or this one, earlier) wrote it. */
export const theirLabel = (agent: string, by: string | null): string =>
  !by || by === "Mainiak" || by === "Obsidian" ? "Your change" : by === agent ? `${agent}'s earlier change` : by === "Tidal Terminal" ? "The project's version" : `${by}'s change`;
