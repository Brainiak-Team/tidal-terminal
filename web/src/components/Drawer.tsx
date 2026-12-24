import { useEffect, useRef, useState, type PointerEvent, type ReactNode } from "react";

/** Dragging the edge in this far closes the drawer. */
const CLOSE_PX = 60;

/**
 * The phone's left drawer (D47): opened by a button only, never by swipe; closed by its button, by the scrim, by
 * Escape, or by dragging its edge inward (WF 22).
 */
export function Drawer({ open, onClose, children, right = false, label = "Agents" }: { open: boolean; onClose: () => void; children: ReactNode; right?: boolean; label?: string }) {
  const [dx, setDx] = useState(0);
  const start = useRef<{ id: number; x: number } | null>(null);
  const panel = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const key = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    addEventListener("keydown", key);
    panel.current?.focus();
    return () => removeEventListener("keydown", key);
  }, [open, onClose]);

  const down = (e: PointerEvent<HTMLDivElement>) => {
    e.currentTarget.setPointerCapture(e.pointerId);
    start.current = { id: e.pointerId, x: e.clientX };
  };
  const move = (e: PointerEvent) => { if (start.current?.id === e.pointerId) setDx(right ? Math.max(0, e.clientX - start.current.x) : Math.min(0, e.clientX - start.current.x)); };
  const up = (e: PointerEvent) => {
    if (start.current?.id !== e.pointerId) return;
    const moved = e.clientX - start.current.x;
    start.current = null;
    setDx(0);
    if ((right ? -moved : moved) <= -CLOSE_PX) onClose();
  };

  return (
    <div className={`drawer-wrap${open ? " open" : ""}`} aria-hidden={!open} inert={!open}>
      <div className="scrim" onClick={onClose} />
      <div ref={panel} className={`drawer${right ? " right" : ""}${dx ? " dragging" : ""}`} role="dialog" aria-label={label} tabIndex={-1} style={dx ? { transform: `translateX(${dx}px)` } : undefined}>
        {children}
        <div className="grip" data-testid={right ? "panel-grip" : "drawer-grip"} onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up} aria-hidden="true"><i /></div>
      </div>
    </div>
  );
}
