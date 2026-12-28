/**
 * 1.0.0 item 15: one sound when I send, another when an agent's reply arrives. Made here from plain tones, so there is
 * no file to load. A browser lets a page make sound only after a first press on it; a phone may stop it in the background.
 */
let audio: AudioContext | null = null;

/** A scheduled message arrives in silence, but its mark may follow a moment later (the server looks every 2 s): so long a sound waits for it. */
export const MARK_WAIT_MS = 3000;
/** A chat the agent was working in this recently is getting its reply: that sounds at once. */
export const BUSY_TAIL_MS = 5000;

/** When each chat last had an agent at work on a message in it; Infinity while one still is. */
export function noteBusy(seen: Map<string, number>, busy: Iterable<string>, at: number): void {
  const now = new Set(busy);
  for (const [chat, t] of seen) if (t === Infinity && !now.has(chat)) seen.set(chat, at);
  for (const chat of now) seen.set(chat, Infinity);
}

/** The first press or key opens the sound, and later ones wake it after the phone paused it. */
export function readySounds(): () => void {
  const wake = () => {
    if (typeof AudioContext === "undefined") return;
    audio ??= new AudioContext();
    if (audio.state !== "running") audio.resume().catch(() => {});
  };
  const on = ["pointerdown", "pointerup", "keydown"] as const;
  for (const e of on) addEventListener(e, wake, { capture: true, passive: true });
  return () => { for (const e of on) removeEventListener(e, wake, { capture: true }); };
}

type Tone = { from: number; to: number; at: number; long: number };
const SOUNDS: Record<"send" | "reply", Tone[]> = {
  send: [{ from: 420, to: 760, at: 0, long: 0.11 }], // one short rising note
  reply: [{ from: 880, to: 880, at: 0, long: 0.16 }, { from: 587, to: 587, at: 0.11, long: 0.28 }], // two soft falling notes
};

export function play(name: "send" | "reply"): void {
  const a = audio;
  if (!a) return;
  // A sound held back while the browser keeps audio shut would come out late and out of place: it is dropped.
  const start = () => {
    for (const t of SOUNDS[name]) {
      const at = a.currentTime + t.at, tone = a.createOscillator(), level = a.createGain();
      tone.type = "sine";
      tone.frequency.setValueAtTime(t.from, at);
      tone.frequency.exponentialRampToValueAtTime(t.to, at + t.long);
      level.gain.setValueAtTime(0.0001, at);
      level.gain.exponentialRampToValueAtTime(0.12, at + 0.012);
      level.gain.exponentialRampToValueAtTime(0.0001, at + t.long);
      tone.connect(level).connect(a.destination);
      tone.start(at);
      tone.stop(at + t.long + 0.02);
    }
    dispatchEvent(new CustomEvent("tidal:sound", { detail: name }));
  };
  if (a.state === "running") { start(); return; }
  const asked = Date.now();
  a.resume().then(() => { if (Date.now() - asked < 500) start(); }, () => {});
}
