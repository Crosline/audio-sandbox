<script lang="ts">
  import { extractChannelPeaks } from '@audiosandbox/engine';
  import { canvasSizing, visibleWindow } from '../lib/canvas.js';

  interface Props {
    buffer: AudioBuffer;
    /** Width in CSS pixels. Driven by duration × pxPerSec. */
    width: number;
    /** The timeline viewport, in CSS px from this waveform's left edge. Only that part is drawn. */
    viewLeft: number;
    viewWidth: number;
    /** CSS color for the filled waveform. */
    color?: string;
    /** Height in CSS pixels. */
    height?: number;
  }

  let { buffer, width, viewLeft, viewWidth, color = '#f2efe6', height = 96 }: Props = $props();

  // A drag replaces the clip object many times a second but keeps its buffer. The $derived
  // stops that churn here, so a waveform only redraws when its audio really changed.
  const audio = $derived(buffer);
  // Stereo stacks L over R with a 1px divider; anything else draws channel 0 full height.
  const lanes = $derived(audio.numberOfChannels >= 2 ? 2 : 1);
  const laneHeight = $derived(lanes === 2 ? Math.floor((height - 1) / 2) : height);

  // Two numbers, not one object: equal values must not trigger a redraw.
  const from = $derived(visibleWindow(viewLeft, viewWidth, width).from);
  const to = $derived(visibleWindow(viewLeft, viewWidth, width).to);

  let canvases = $state<(HTMLCanvasElement | undefined)[]>([]);

  $effect(() => {
    if (to <= from) return;
    for (let c = 0; c < lanes; c++) {
      const cv = canvases[c];
      if (cv) draw(cv, visibleSamples(c), to - from, laneHeight, color);
    }
  });

  function visibleSamples(channel: number): Float32Array {
    const samplesPerPx = audio.length / width;
    return audio
      .getChannelData(channel)
      .subarray(Math.floor(from * samplesPerPx), Math.ceil(to * samplesPerPx));
  }

  function draw(cv: HTMLCanvasElement, samples: Float32Array, w: number, h: number, fill: string): void {
    const { pixelWidth, pixelHeight } = canvasSizing(w, h, window.devicePixelRatio || 1);
    cv.width = pixelWidth; // also clears the canvas
    cv.height = pixelHeight;
    const ctx = cv.getContext('2d');
    if (!ctx) return;
    const { min, max } = extractChannelPeaks(samples, pixelWidth);
    const mid = pixelHeight / 2;
    ctx.fillStyle = fill;
    for (let x = 0; x < pixelWidth; x++) {
      // Fill out to the midline, so deep zoom shows a solid shape rather than loose dots.
      const yTop = mid - Math.max(0, max[x]!) * mid;
      const yBottom = mid - Math.min(0, min[x]!) * mid;
      ctx.fillRect(x, yTop, 1, Math.max(1, yBottom - yTop));
    }
  }
</script>

<div class="relative" style="width: {width}px; height: {height}px">
  {#each { length: lanes } as _, c}
    {#if c > 0}
      <div class="w-full bg-rule-ink" style="height: 1px"></div>
    {/if}
    <canvas bind:this={canvases[c]} class="block" style="margin-left: {from}px; width: {to - from}px; height: {laneHeight}px"></canvas>
  {/each}
</div>
