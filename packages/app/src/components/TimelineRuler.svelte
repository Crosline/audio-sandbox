<script lang="ts">
  /**
   * The timeline ruler: labeled second-markers drawn to a canvas over the visible part of the
   * content, plus click-to-seek. Tick density adapts to zoom so labels stay readable. Lives
   * in the app (it's a view concern); it only takes pixels-per-second and a width in.
   */
  import { canvasSizing, visibleWindow } from '../lib/canvas.js';
  import { tickLabel } from '../lib/time.js';

  interface Props {
    /** CSS pixels per second — the timeline scale. Drives tick spacing. */
    pxPerSec: number;
    /** Full ruler width in CSS px (project duration × pxPerSec). */
    width: number;
    /** The timeline viewport, in CSS px from the ruler's left edge. Only that part is drawn. */
    viewLeft: number;
    viewWidth: number;
    /** Height in CSS px. */
    height?: number;
    /** Called with a time (seconds) when the ruler is clicked. */
    onseek: (seconds: number) => void;
  }

  let { pxPerSec, width, viewLeft, viewWidth, height = 28, onseek }: Props = $props();

  let canvas: HTMLCanvasElement;

  // Candidate tick intervals (seconds), smallest to largest. We pick the smallest whose
  // on-screen spacing clears MIN_LABEL_PX so labels never crowd.
  const TICK_STEPS = [0.1, 0.25, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300];
  const MIN_LABEL_PX = 64;

  /** Pick a "nice" tick interval (seconds) for the current scale. */
  function chooseInterval(pps: number): number {
    for (const step of TICK_STEPS) {
      if (step * pps >= MIN_LABEL_PX) return step;
    }
    return TICK_STEPS[TICK_STEPS.length - 1]!;
  }

  // Two numbers, not one object: equal values must not trigger a redraw.
  const from = $derived(visibleWindow(viewLeft, viewWidth, width).from);
  const to = $derived(visibleWindow(viewLeft, viewWidth, width).to);

  $effect(() => {
    if (!canvas || to <= from) return;
    draw(canvas, from, to - from, height, pxPerSec);
  });

  /** Draw the `w` px of ruler that start at `left`. The context maps ruler px to device px. */
  function draw(cv: HTMLCanvasElement, left: number, w: number, h: number, pps: number): void {
    const dpr = window.devicePixelRatio || 1;
    const { pixelWidth, pixelHeight } = canvasSizing(w, h, dpr);
    cv.width = pixelWidth;
    cv.height = pixelHeight;
    const ctx = cv.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(pixelWidth / w, 0, 0, pixelHeight / h, (-left * pixelWidth) / w, 0);

    const interval = chooseInterval(pps);
    // Minor ticks at half the major interval for a finer grid.
    const minor = interval / 2;
    // One extra step to the left, so a label that starts off canvas still shows its tail.
    const first = Math.max(0, Math.floor(left / pps / interval) - 1);
    const end = (left + w) / pps;
    const css = getComputedStyle(cv);
    const minorColor = css.getPropertyValue('--color-rule-ink');
    const majorColor = css.getPropertyValue('--color-paper-muted');

    ctx.font = `600 11px ${css.fontFamily}`;
    ctx.textBaseline = 'top';

    // Minor ticks.
    ctx.strokeStyle = minorColor;
    ctx.beginPath();
    for (let i = first; i * interval + minor <= end; i++) {
      const px = Math.round((i * interval + minor) * pps) + 0.5;
      ctx.moveTo(px, h - 5);
      ctx.lineTo(px, h);
    }
    ctx.stroke();

    // Major ticks + labels.
    ctx.strokeStyle = majorColor;
    ctx.fillStyle = majorColor;
    ctx.beginPath();
    for (let i = first; i * interval <= end; i++) {
      const px = Math.round(i * interval * pps) + 0.5;
      ctx.moveTo(px, h - 9);
      ctx.lineTo(px, h);
      ctx.fillText(tickLabel(i * interval, interval), px + 3.5, 4);
    }
    ctx.stroke();
  }

  function onClick(e: MouseEvent): void {
    const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
    const x = e.clientX - rect.left;
    onseek(Math.max(0, x) / pxPerSec);
  }
</script>

<!-- The button spans the full content width; offsetX maps directly to time (x=0 → t=0). -->
<button
  type="button"
  class="block shrink-0 cursor-text p-0 -outline-offset-2"
  style="width: {width}px; height: {height}px"
  aria-label="Seek"
  title="Click to seek"
  onclick={onClick}
>
  <canvas bind:this={canvas} class="block h-full" style="margin-left: {from}px; width: {to - from}px"></canvas>
</button>
