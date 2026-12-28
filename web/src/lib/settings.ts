import { useEffect, useState, useSyncExternalStore } from "react";
import type { CornerRule } from "./corner.ts";

/** Per-device settings (§9): kept in this browser only, so the phone and the laptop can differ. */
export type Theme = "dark" | "light";
export type Motion = "system" | "reduce" | "full";
/** `returnSends` (D8): with a keyboard on a touch screen, Return sends and Shift+Return makes a line. */
export interface DeviceSettings { theme: Theme; motion: Motion; returnSends: boolean; /** Item 27's experiments: what the corner does while a voice note records. */ corner: CornerRule; /** 1.0.0 item 15. */ soundSend: boolean; soundReply: boolean }

const KEY = "tidal.device";
const DEFAULTS: DeviceSettings = { theme: "dark", motion: "system", returnSends: false, corner: "0", soundSend: true, soundReply: true };

function read(): DeviceSettings {
  try { return { ...DEFAULTS, ...JSON.parse(localStorage.getItem(KEY) ?? "{}") }; } catch { return DEFAULTS; }
}

function media(query: string): boolean {
  return typeof matchMedia === "function" && matchMedia(query).matches;
}

function useMedia(query: string): boolean {
  return useSyncExternalStore(
    (cb) => { const m = matchMedia(query); m.addEventListener("change", cb); return () => m.removeEventListener("change", cb); },
    () => media(query),
  );
}

/** The device settings, applied to the page: `data-theme`, and `data-motion=reduce` when motion is off. */
export function useDeviceSettings(): [DeviceSettings, (s: Partial<DeviceSettings>) => void, boolean] {
  const [settings, setSettings] = useState(read);
  const systemReduce = useMedia("(prefers-reduced-motion: reduce)");
  const reduce = settings.motion === "reduce" || (settings.motion === "system" && systemReduce);
  useEffect(() => {
    const root = document.documentElement;
    root.dataset.theme = settings.theme;
    root.dataset.motion = reduce ? "reduce" : "full";
    document.querySelector('meta[name="theme-color"]')?.setAttribute("content", settings.theme === "dark" ? "#0a0e13" : "#e9edf1");
  }, [settings.theme, reduce]);
  const update = (s: Partial<DeviceSettings>) => setSettings((old) => {
    const next = { ...old, ...s };
    localStorage.setItem(KEY, JSON.stringify(next));
    return next;
  });
  return [settings, update, reduce];
}

/**
 * The layout (D47–D49): "wide" is the laptop grid (laptop, tablet landscape); "compact" is full-screen chat with a
 * drawer (phone, tablet portrait). `touch` decides the composer: the send-switcher on touch screens, Enter on a laptop.
 */
export function useLayout(): { layout: "wide" | "compact"; touch: boolean } {
  const narrow = useMedia("(max-width: 899px)");
  const portraitTablet = useMedia("(max-width: 1099px) and (orientation: portrait)");
  const touch = useMedia("(pointer: coarse)");
  return { layout: narrow || portraitTablet ? "compact" : "wide", touch };
}
