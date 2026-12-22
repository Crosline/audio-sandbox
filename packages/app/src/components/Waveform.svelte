<script lang="ts">
  import { extractChannelPeaks } from '@audiosandbox/engine';
  import { canvasSizing } from '../lib/canvas.js';

  interface Props {
    buffer: AudioBuffer;
    /** Width in CSS pixels. Driven by duration × pxPerSec. */
    width: number;
    /** CSS color for the filled waveform. */
    color?: string;
    /** Height in CSS pixels. */
    height?: number;
  }

  let { buffer, width, color = '#7c5cff', height = 96 }: Props = $props();

  // A drag replaces the clip object many times a second but keeps its buffer. The $derived
  // stops that churn here, so a waveform only redraws when its audio really changed.
  const audio = $derived(buffer);
  // Stereo stacks L over R with a 1px divider; anything else draws channel 0 full height.
  const lanes = $derived(audio.numberOfChannels >= 2 ? 2 : 1);
  const laneHeight = $derived(lanes === 2 ? Math.floor((height - 1) / 2) : height);

  let canvases = $state<(HTMLCanvasElement | undefined)[]>([]);

  $effect(() => {
    if (width <= 0) return;
    for (let c = 0; c < lanes; c++) {
      const cv = canvases[c];
      if (cv) draw(cv, audio.getChannelData(c), width, laneHeight, color);
    }
  });

  /**
   * Mix a hex color ~45% toward white.
   * Input: '#rrggbb' or '#rgb'. Output: '#rrggbb'.
   */
  function brighten(hex: string): string {
    // Normalise to 6-digit form.
    let h = hex.replace('#', '');
    if (h.length === 3) h = h[0]! + h[0]! + h[1]! + h[1]! + h[2]! + h[2]!;
    const r = parseInt(h.slice(0, 2), 16);
    const g = parseInt(h.slice(2, 4), 16);
    const b = parseInt(h.slice(4, 6), 16);
    const t = 0.45; // mix toward white
    const mix = (c: number) => Math.round(c + (255 - c) * t).toString(16).padStart(2, '0');
    return '#' + mix(r) + mix(g) + mix(b);
  }

  /** Build a vertical linear gradient for a canvas context spanning pixelHeight. */
  function makeGradient(ctx: CanvasRenderingContext2D, fill: string, pixelHeight: number): CanvasGradient {
    const grad = ctx.createLinearGradient(0, 0, 0, pixelHeight);
    grad.addColorStop(0, fill);
    grad.addColorStop(0.5, brighten(fill));
    grad.addColorStop(1, fill);
    return grad;
  }

  function draw(cv: HTMLCanvasElement, samples: Float32Array, w: number, h: number, fill: string): void {
    const { pixelWidth, pixelHeight } = canvasSizing(w, h, window.devicePixelRatio || 1);
    cv.width = pixelWidth; // also clears the canvas
    cv.height = pixelHeight;
    const ctx = cv.getContext('2d');
    if (!ctx) return;
    const { min, max } = extractChannelPeaks(samples, pixelWidth);
    const mid = pixelHeight / 2;
    ctx.fillStyle = makeGradient(ctx, fill, pixelHeight);
    for (let x = 0; x < pixelWidth; x++) {
      // Fill out to the midline, so deep zoom shows a solid shape rather than loose dots.
      const yTop = mid - Math.max(0, max[x]!) * mid;
      const yBottom = mid - Math.min(0, min[x]!) * mid;
      ctx.fillRect(x, yTop, 1, Math.max(1, yBottom - yTop));
    }
    // 1px horizontal midline across the full width.
    ctx.fillStyle = 'rgba(255,255,255,0.22)';
    ctx.fillRect(0, Math.round(mid), pixelWidth, 1);
  }
</script>

<div class="relative" style="width: {width}px; height: {height}px">
  {#each { length: lanes } as _, c}
    {#if c > 0}
      <div class="w-full bg-[var(--color-border)]" style="height: 1px"></div>
    {/if}
    <canvas bind:this={canvases[c]} class="block w-full" style="height: {laneHeight}px"></canvas>
  {/each}
</div>
