import { useEffect, useRef, useState } from "react";
import type { Message } from "./api.ts";

/** 1.0.0 item 6: a reply that just arrived shows a few words at a time. The whole text is here already; nothing waits on the agent. */
export const STEP_MS = 60;
const WORDS = 3;
/** A long reply takes no longer than this. */
export const MOST_MS = 3000;

/** The places the text may be cut: after each word, never inside bold, code or a link, nor after a bare list mark. */
export function stops(text: string): number[] {
  const spans = [...text.matchAll(/`[^`\n]+`|\*\*[^\n]+?\*\*|__[^\n]+?__|~~[^\n]+?~~|(?<![\w*])\*(?!\s)[^\n]+?(?<!\s)\*(?!\w)|(?<![\w_])_(?!\s)[^\n]+?(?<!\s)_(?!\w)|\[[^\]\n]+\]\([^)\s]+\)/g)].map((m) => [m.index, m.index + m[0].length]);
  const out: number[] = [];
  let k = 0;
  for (const m of text.matchAll(/\S+/g)) {
    const end = m.index + m[0].length;
    while (k < spans.length && spans[k][1] < end) k++;
    if (spans[k] && spans[k][0] < end && end < spans[k][1]) continue;
    if (/(^|\n)\s*([-*•>]|#{1,6}|\d{1,3}[.)])$/.test(text.slice(0, end))) continue;
    out.push(end);
  }
  if (out.length) out[out.length - 1] = text.length;
  return out;
}

/** Words per step, so that a long text still ends in time. */
export function pace(words: number): number {
  return Math.max(WORDS, Math.ceil(words / (MOST_MS / STEP_MS)));
}

/** The part of the text to show now, and whether it is all there. */
export function useReveal(text: string, on: boolean, done?: () => void): { shown: string; typing: boolean } {
  const [typing, setTyping] = useState(on && !!text);
  const [cut, setCut] = useState(() => (typing ? pace(stops(text).length) : 0));
  const end = useRef(done);
  end.current = done;
  useEffect(() => {
    if (!typing) return;
    const all = stops(text), step = pace(all.length);
    const t = setInterval(() => setCut((n) => { if (n + step >= all.length) setTyping(false); return n + step; }), STEP_MS);
    return () => clearInterval(t);
  }, [typing, text]);
  // Told once it is all shown, or when the chat is left halfway: it does not type again.
  useEffect(() => { if (on && !typing) end.current?.(); }, [typing]);
  if (!typing) return { shown: text, typing };
  const all = stops(text);
  return { shown: text.slice(0, all[Math.min(cut, all.length) - 1] ?? text.length), typing };
}

/** The agent's messages that are new in this delivery of a chat. A chat not seen before goes by time: newer than `since`. */
export function arrivals(before: readonly Message[] | undefined, now: readonly Message[], since: number): Message[] {
  const known = new Set(before?.map((m) => m.id));
  const last = before?.length ? Math.max(...before.map((m) => m.timestamp)) : since;
  return now.filter((m) => m.from !== "me" && !known.has(m.id) && m.timestamp >= last && !m.text.startsWith("👋"));
}

/** Item 11: after a message of the agent the box waits this long, so a turn that just ended does not light a new one. */
export const BOX_HOLD_MS = 5000;

/** When the reply box may show under these messages: 0 = now, a time = from then, null = not while a card waits for an answer. */
export function boxFrom(messages: readonly Message[], answered: (id: string) => boolean): number | null {
  const m = messages.findLast((x) => !x.scheduled);
  if (!m || m.from === "me") return 0;
  if (m.card && !m.card.closed && !answered(m.id)) return null;
  return m.timestamp + BOX_HOLD_MS;
}
