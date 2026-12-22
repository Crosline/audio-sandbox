<script lang="ts">
  import { clipDuration } from '@audiosandbox/engine';
  import type { Project } from '@audiosandbox/engine';

  interface Props {
    project: Project;
    pxPerSec: number;
    totalDuration: number;
    scrollLeft: number;
    /** Lane viewport width in CSS px (scroller width minus header column). */
    viewportWidth: number;
    /** Height per track in px, keyed by track id. Missing entries are at TrackRow's default, 110. */
    trackHeights: Map<string, number>;
    /** Accent color per track (parallel to project.tracks). */
    trackColors: string[];
    onscroll: (scrollLeft: number) => void;
  }

  let {
    project,
    pxPerSec,
    totalDuration,
    scrollLeft,
    viewportWidth,
    trackHeights,
    trackColors,
    onscroll,
  }: Props = $props();

  const W = 200;
  const H = 48;

  let canvas = $state<HTMLCanvasElement>();
  let pointerPressed = false;

  // Total pixel width of the full project at current zoom.
  const totalPx = $derived(Math.max(1, totalDuration * pxPerSec));
  // Total stacked height of all tracks in px.
  const totalTrackH = $derived(
    project.tracks.reduce((sum, t) => sum + (trackHeights.get(t.id) ?? 110), 0) || 1,
  );
  // Scale factors: map project-space px → minimap px.
  const scaleX = $derived(W / totalPx);
  const scaleY = $derived(H / totalTrackH);

  $effect(() => {
    if (!canvas) return;
    draw();
  });

  function draw(): void {
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.clearRect(0, 0, W, H);

    let yOffset = 0;
    for (let i = 0; i < project.tracks.length; i++) {
      const track = project.tracks[i]!;
      const th = trackHeights.get(track.id) ?? 110;
      const ty = yOffset * scaleY;
      const th2 = th * scaleY - 1; // 1px of ink between tracks

      ctx.fillStyle = trackColors[i]!;
      for (const clip of track.clips) {
        const cx = clip.start * pxPerSec * scaleX;
        const cw = Math.max(1, clipDuration(clip) * pxPerSec * scaleX);
        ctx.fillRect(cx, ty, cw, th2);
      }

      yOffset += th;
    }

    // Viewport rectangle: a paper line in an ink casing, so it reads over any track color.
    const vx = Math.max(0, scrollLeft * scaleX);
    const vw = Math.min(W - vx, viewportWidth * scaleX);
    const css = getComputedStyle(canvas);
    for (const [name, lineWidth] of [['--color-ink', 6], ['--color-paper', 2]] as const) {
      ctx.strokeStyle = css.getPropertyValue(name);
      ctx.lineWidth = lineWidth;
      ctx.strokeRect(vx + 1, 1, Math.max(2, vw - 2), H - 2);
    }
  }

  function pointerToScrollLeft(offsetX: number): number {
    const fraction = Math.max(0, Math.min(1, offsetX / W));
    const centerPx = fraction * totalPx;
    return Math.max(0, centerPx - viewportWidth / 2);
  }

  function onPointerDown(e: PointerEvent): void {
    pointerPressed = true;
    canvas?.setPointerCapture(e.pointerId);
    onscroll(pointerToScrollLeft(e.offsetX));
  }

  function onPointerMove(e: PointerEvent): void {
    if (!pointerPressed) return;
    onscroll(pointerToScrollLeft(e.offsetX));
  }

  function onPointerUp(): void {
    pointerPressed = false;
  }
</script>

{#if project.tracks.length > 0}
  <div class="absolute max-sm:hidden right-4 bottom-4 z-30 border border-rule-ink bg-ink">
    <canvas
      bind:this={canvas}
      width={W}
      height={H}
      class="block cursor-pointer"
      onpointerdown={onPointerDown}
      onpointermove={onPointerMove}
      onpointerup={onPointerUp}
      onpointercancel={onPointerUp}
      onpointerleave={onPointerUp}
    ></canvas>
  </div>
{/if}
