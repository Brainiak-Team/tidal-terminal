/**
 * The on-screen keyboard (0.5.1). Some phones pan the whole page up instead of shrinking it, which pushes the header
 * off the screen. The app then follows the part of the page that is visible. Zooming in is left alone.
 */
export function followViewport(): () => void {
  const vv = window.visualViewport;
  if (!vv) return () => {};
  const root = document.documentElement;
  const fit = () => {
    const shifted = Math.abs(vv.scale - 1) < 0.01 && (vv.offsetTop > 0.5 || vv.height < innerHeight - 1);
    if (shifted) {
      root.style.setProperty("--view-h", `${vv.height}px`);
      root.style.setProperty("--view-top", `${vv.offsetTop}px`);
    } else {
      root.style.removeProperty("--view-h");
      root.style.removeProperty("--view-top");
    }
  };
  fit();
  vv.addEventListener("resize", fit);
  vv.addEventListener("scroll", fit);
  return () => { vv.removeEventListener("resize", fit); vv.removeEventListener("scroll", fit); };
}

let tallest = { w: 0, h: 0 };
/** Is the on-screen keyboard up for this field? Android can close it and leave the field focused, so the height counts too. */
export function keyboardOpen(field: HTMLElement | null): boolean {
  const vv = window.visualViewport, h = vv?.height ?? innerHeight, w = vv?.width ?? innerWidth;
  if (w !== tallest.w || h > tallest.h) tallest = { w, h: w === tallest.w ? h : Math.max(h, screen.width === w ? screen.height * 0.8 : h) };
  return !!field && document.activeElement === field && h < tallest.h - 120;
}
