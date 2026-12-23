/**
 * Canvas sizing helpers shared by the waveform and ruler.
 *
 * At high zoom a lane can be hundreds of thousands of CSS px wide, so both draw only the part
 * on screen ({@link visibleWindow}). Browsers also blank a canvas whose backing store passes
 * ~32,767 px; {@link canvasSizing} caps it as a backstop for very wide displays.
 */

/** Windows snap to this many px, so a scroll or drag only redraws when it crosses a boundary. */
const WINDOW_STEP = 1024;

/**
 * The slice [from, to) of a `width`-px-wide drawing to render when the viewport shows
 * [viewLeft, viewLeft + viewWidth), all in the drawing's own CSS px. `from === to` when the
 * drawing is entirely off screen.
 */
export function visibleWindow(
  viewLeft: number,
  viewWidth: number,
  width: number,
): { from: number; to: number } {
  const snap = (px: number): number => Math.min(width, Math.max(0, px * WINDOW_STEP));
  return {
    from: snap(Math.floor(viewLeft / WINDOW_STEP)),
    to: snap(Math.ceil((viewLeft + viewWidth) / WINDOW_STEP)),
  };
}

/** Safe max backing-store width in device pixels. Below the ~32,767 px browser ceiling. */
export const MAX_CANVAS_PX = 32_000;

export interface CanvasSizing {
  /** Backing-store width in device pixels (capped). Use this as the peak/tick bin count. */
  pixelWidth: number;
  /** Backing-store height in device pixels. */
  pixelHeight: number;
  /** Horizontal scale to map a unit of backing width back to CSS px (cssWidth / pixelWidth). */
  scaleX: number;
}

/**
 * Compute backing-store dimensions for a canvas displayed at `cssWidth × cssHeight`,
 * honouring device pixel ratio but never exceeding {@link MAX_CANVAS_PX} horizontally.
 *
 * When uncapped, `pixelWidth = cssWidth * dpr` and `scaleX = 1/dpr` (the usual Retina
 * setup). When capped, `pixelWidth = MAX_CANVAS_PX` and `scaleX` widens so drawing spans
 * the full CSS width at lower resolution.
 */
export function canvasSizing(cssWidth: number, cssHeight: number, dpr: number): CanvasSizing {
  const wanted = Math.max(1, Math.floor(cssWidth * dpr));
  const pixelWidth = Math.min(wanted, MAX_CANVAS_PX);
  const pixelHeight = Math.max(1, Math.floor(cssHeight * dpr));
  // CSS px per backing px, so a draw loop over [0, pixelWidth) covers the full cssWidth.
  const scaleX = cssWidth / pixelWidth;
  return { pixelWidth, pixelHeight, scaleX };
}
