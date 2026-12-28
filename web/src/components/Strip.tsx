import { Fragment, useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import type { AgentView } from "../lib/api.ts";
import { statusLabel } from "../lib/glyphs.ts";
import { moveItem } from "../lib/gesture.ts";
import { Glyph } from "./Glyph.tsx";

/** Holding a glyph this long without moving opens the agent's chats (1.0.0 item 17). */
const LIST_HOLD_MS = 500;

interface Drag { id: number; from: number; y0: number; over: number; active: boolean }

/**
 * The agent strip (D21–D23, D68): glyph, light and short name for each agent, in Mainiak's order. Drag an agent up or
 * down to move it (pointer, so touch works too) or use Alt+Arrow keys; tap opens its standing chat.
 * The "grid" variant is the phone drawer's: same agents and order, no dragging (WF 22).
 * Holding a glyph without moving (or a right-click) opens the list of that agent's chats (1.0.0 item 17). The custodian
 * sits after a line at the end and is never moved (item 16).
 */
export function Strip({ agents, current, onSelect, onHold, onReorder, variant = "strip" }: {
  agents: AgentView[]; current: string | null; onSelect: (id: string) => void; onHold?: (id: string) => void; onReorder?: (order: string[]) => void; variant?: "strip" | "grid";
}) {
  const [drag, setDrag] = useState<Drag | null>(null);
  const items = useRef<(HTMLButtonElement | null)[]>([]);
  const handled = useRef(false); // a drag or a hold: the click that follows it does nothing
  const press = useRef<{ x: number; y: number; timer: ReturnType<typeof setTimeout> } | null>(null);
  const ids = agents.map((a) => a.id);
  const last = agents.filter((a) => !a.apart).length;
  const canDrag = variant === "strip" && !!onReorder;

  const letGo = () => { if (press.current) clearTimeout(press.current.timer); press.current = null; };
  useEffect(() => letGo, []);
  const hold = (id: string) => { letGo(); setDrag(null); handled.current = true; navigator.vibrate?.(8); onHold?.(id); };

  const down = (e: PointerEvent<HTMLButtonElement>, i: number) => {
    if (e.button !== 0) return;
    handled.current = false;
    letGo();
    if (onHold) press.current = { x: e.clientX, y: e.clientY, timer: setTimeout(() => hold(ids[i]), LIST_HOLD_MS) };
    if (!canDrag || agents[i].apart) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    setDrag({ id: e.pointerId, from: i, y0: e.clientY, over: i, active: false });
  };
  const move = (e: PointerEvent<HTMLButtonElement>) => {
    if (press.current && Math.hypot(e.clientX - press.current.x, e.clientY - press.current.y) > 6) letGo();
    if (!drag || e.pointerId !== drag.id) return;
    const active = drag.active || Math.abs(e.clientY - drag.y0) > 6;
    if (!active) return;
    // Where it would land: past every other agent whose middle is above the pointer.
    let over = 0;
    items.current.forEach((el, k) => {
      if (!el || k === drag.from || agents[k]?.apart) return;
      const r = el.getBoundingClientRect();
      if (r.top + r.height / 2 < e.clientY) over++;
    });
    if (active !== drag.active || over !== drag.over) setDrag({ ...drag, active, over });
  };
  const up = (e: PointerEvent<HTMLButtonElement>) => {
    letGo();
    if (!drag || e.pointerId !== drag.id) return;
    if (drag.active) {
      handled.current = true;
      if (drag.over !== drag.from) onReorder?.(moveItem(ids, drag.from, drag.over));
    }
    setDrag(null);
  };
  const key = (e: KeyboardEvent, i: number) => {
    if (!canDrag || agents[i].apart || !e.altKey || (e.key !== "ArrowUp" && e.key !== "ArrowDown")) return;
    e.preventDefault();
    const to = i + (e.key === "ArrowUp" ? -1 : 1);
    if (to >= 0 && to < last) onReorder?.(moveItem(ids, i, to));
  };

  // The drop line sits before the agent it would land in front of, among the others.
  const others = drag?.active ? ids.slice(0, last).filter((id) => id !== ids[drag.from]) : [];
  const dropBefore = drag?.active ? (others[drag.over] ?? null) : undefined;

  return (
    <nav className={variant} aria-label="Agents">
      {agents.map((a, i) => (
        <Fragment key={a.id}>
        {i === last && dropBefore === null && <div className="drop" />}
        {a.apart && i === last && i > 0 && <div className="apart" role="separator" data-testid="apart" />}
        <div className="ag-cell">
          {dropBefore === a.id && <div className="drop" />}
          <button
            ref={(el) => { items.current[i] = el; }}
            className={`ag${a.id === current ? " on" : ""}${drag?.active && drag.from === i ? " drag" : ""}`}
            title={`${a.id}: ${statusLabel(a)}`}
            aria-current={a.id === current ? "page" : undefined}
            data-agent={a.id}
            onPointerDown={(e) => down(e, i)} onPointerMove={move} onPointerUp={up} onPointerCancel={() => { letGo(); setDrag(null); }}
            onContextMenu={(e) => { e.preventDefault(); if (onHold && !handled.current) hold(a.id); }}
            onKeyDown={(e) => key(e, i)}
            onClick={(e) => { if (handled.current && e.detail > 0) { handled.current = false; return; } onSelect(a.id); }}
          >
            <Glyph code={a.glyph} light={a.light} state={a.state} unread={a.unread} />
            <small>{a.id}</small>
          </button>
        </div>
        </Fragment>
      ))}
      {last === agents.length && dropBefore === null && <div className="drop" />}
    </nav>
  );
}
