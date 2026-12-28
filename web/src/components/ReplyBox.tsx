import { useEffect, useState, type CSSProperties } from "react";
import { GLYPHS } from "../lib/glyphs.ts";

const FADE_MS = 600;

/**
 * 1.0.0 item 11: an empty box where the reply will land. A slow band of light in the agent's color flows through it, on
 * and on; it never fills up. A reply takes its place at once; a turn that ends without one lets it fade out.
 */
export function ReplyBox({ on, replied, agent, glyph }: { on: boolean; /** A reply is what ended it. */ replied: boolean; agent: string; glyph: string }) {
  const [shown, setShown] = useState(on);
  useEffect(() => {
    if (on) { setShown(true); return; }
    if (replied) { setShown(false); return; }
    const t = setTimeout(() => setShown(false), FADE_MS);
    return () => clearTimeout(t);
  }, [on, replied]);
  if (!on && (!shown || replied)) return null;
  return (
    <div className={`m reply-box${on ? "" : " leaving"}`} role="status" aria-label={`${agent} is working on a reply`} data-testid="reply-box"
      style={{ "--acc": GLYPHS.includes(glyph) ? `var(--acc-${glyph})` : "var(--signal)" } as CSSProperties}>
      <div className="who" aria-hidden="true">{agent}</div>
      <div className="bub" aria-hidden="true"><i /></div>
    </div>
  );
}
