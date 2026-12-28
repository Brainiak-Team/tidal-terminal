import { useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";

const CAN_FOCUS = 'button:not(:disabled),input:not(:disabled),select:not(:disabled),textarea:not(:disabled),a[href],summary,[tabindex="0"]';

/**
 * 1.0.0 item 20: the one window every pop-up uses. Title and close at the top, the content scrolls, the buttons stay in
 * view at the bottom. Escape and the backdrop close it; Tab stays inside; focus returns to what opened it.
 */
export function Window({ title, onClose, onBack, children, actions, wide = false, testId, kind, className = "" }: {
  title: ReactNode; onClose: () => void; onBack?: () => void; children: ReactNode; actions?: ReactNode; wide?: boolean; testId?: string; kind?: string; className?: string;
}) {
  const box = useRef<HTMLDivElement>(null);
  // Read before the window's own fields take the focus.
  const [before] = useState(() => document.activeElement as HTMLElement | null);
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    if (!box.current?.contains(document.activeElement)) box.current?.focus();
    const key = (e: KeyboardEvent) => {
      // With one window over another, only the top one answers.
      const open = document.querySelectorAll(".win");
      if (open[open.length - 1] !== box.current) return;
      if (e.key === "Escape") { e.stopPropagation(); close.current(); return; }
      if (e.key !== "Tab" || !box.current) return;
      const all = [...box.current.querySelectorAll<HTMLElement>(CAN_FOCUS)].filter((x) => x.offsetParent !== null);
      if (!all.length) return;
      const at = document.activeElement;
      if (e.shiftKey && (at === all[0] || at === box.current)) { e.preventDefault(); all[all.length - 1].focus(); }
      else if (!e.shiftKey && at === all[all.length - 1]) { e.preventDefault(); all[0].focus(); }
    };
    addEventListener("keydown", key, true);
    return () => { removeEventListener("keydown", key, true); if (before?.isConnected) before.focus({ preventScroll: true }); };
  }, []);
  return createPortal(
    <><div className="scrim top" onClick={onClose} data-testid="scrim" />
      <div ref={box} className={`win${wide ? " wide" : ""} ${className}`} role="dialog" aria-modal="true" aria-label={typeof title === "string" ? title : undefined} tabIndex={-1} data-testid={testId} data-kind={kind}>
        <div className="win-top">
          {onBack && <button className="ib" onClick={onBack} aria-label="Back" data-testid="win-back"><svg viewBox="0 0 16 16" aria-hidden="true"><path d="M10 3L5 8l5 5" /></svg></button>}
          <h2>{title}</h2>
          <button className="ib" onClick={onClose} aria-label="Close" data-testid="win-close"><svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4 4l8 8M12 4l-8 8" /></svg></button>
        </div>
        <div className="win-body">{children}</div>
        {actions && <div className="win-acts">{actions}</div>}
      </div></>,
    document.body,
  );
}
