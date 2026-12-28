import type { RadialOption } from "../lib/gesture.ts";

/** The corner menu's choices as small images (1.0.0 item 23). */
const DRAWN: Record<RadialOption, string[]> = {
  voice: ["M9 4.5a3 3 0 0 1 6 0v6a3 3 0 0 1-6 0z", "M5.5 10.5a6.5 6.5 0 0 0 13 0", "M12 17v4", "M8.5 21h7"],
  agents: ["M8 4.5a3.5 3.5 0 1 1 0 7 3.5 3.5 0 0 1 0-7z", "M2 20c0-4 2.5-6 6-6s6 2 6 6", "M16 5.2a3 3 0 0 1 0 5.8", "M17 14.2c3 .4 5 2.4 5 5.8"],
  chat: ["M4 4.5h16a1.5 1.5 0 0 1 1.5 1.5v9.5a1.5 1.5 0 0 1-1.5 1.5H11l-5 4v-4H4a1.5 1.5 0 0 1-1.5-1.5V6A1.5 1.5 0 0 1 4 4.5z", "M7.5 9h9", "M7.5 12.5h5.5"],
};

export function CornerIcon({ id }: { id: RadialOption }) {
  return <svg viewBox="0 0 24 24" aria-hidden="true">{DRAWN[id].map((d) => <path key={d} d={d} />)}</svg>;
}
