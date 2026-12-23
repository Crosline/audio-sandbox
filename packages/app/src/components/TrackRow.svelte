<script lang="ts">
  import { clipDuration, type Track } from '@audiosandbox/engine';
  import type { Studio } from '../lib/studio.svelte.js';
  import Waveform from './Waveform.svelte';
  import Icon from './Icon.svelte';

  interface Props {
    studio: Studio;
    track: Track;
    /** Accent color for this track's waveform. */
    color: string;
    /** The timeline viewport: scroll offset and lane width, in CSS px. */
    viewLeft: number;
    viewWidth: number;
    /** Whether the thing being dragged (a clip or a file) would land on this track. */
    dropTarget?: boolean;
    onheightchange?: (trackId: string, height: number) => void;
  }

  let { studio, track, color, viewLeft, viewWidth, dropTarget = false, onheightchange }: Props = $props();

  // Track height: 110 (default) or 160 (expanded). Toggled by border-drag.
  let trackHeight = $state<110 | 160>(110);

  // Editable copy of the track name; resets if the track is renamed elsewhere (auto-rename).
  let editName = $derived(track.name);

  function commitName(): void {
    const trimmed = editName.trim() || 'Track';
    editName = trimmed;
    studio.renameTrack(track.id, trimmed);
  }

  // dB display helper.
  function gainToDb(gain: number): string {
    if (gain <= 0) return '−∞';
    return (20 * Math.log10(gain)).toFixed(1) + ' dB';
  }

  // Pan display helper.
  function panLabel(pan: number): string {
    if (Math.abs(pan) < 0.005) return 'C';
    return pan < 0
      ? Math.round(Math.abs(pan) * 100) + 'L'
      : Math.round(pan * 100) + 'R';
  }

  function onPanInput(raw: number): void {
    studio.setPan(track.id, Math.abs(raw) < 0.05 ? 0 : raw); // snap to center
  }

  function resetPan(): void {
    studio.setPan(track.id, 0);
  }

  function onGainInput(raw: number): void {
    const snapped = Math.abs(raw - 1) < 0.03 ? 1 : raw;
    studio.setTrackGain(track.id, snapped);
  }

  function resetGain(): void {
    studio.setTrackGain(track.id, 1);
  }

  // Height resize gesture.
  let resizeHandleDown = false;
  let resizePressY = 0;
  let resizePressHeight: 110 | 160 = 110;

  function onResizeHandlePointerDown(e: PointerEvent): void {
    if (e.button !== 0) return;
    e.stopPropagation();
    resizeHandleDown = true;
    resizePressY = e.clientY;
    resizePressHeight = trackHeight;
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
  }

  function onResizeHandlePointerMove(e: PointerEvent): void {
    if (!resizeHandleDown) return;
    const dy = e.clientY - resizePressY;
    if (dy > 32) trackHeight = 160;
    else if (dy < -32) trackHeight = 110;
  }

  function onResizeHandlePointerUp(): void {
    if (!resizeHandleDown) return;
    resizeHandleDown = false;
    if (trackHeight !== resizePressHeight) {
      onheightchange?.(track.id, trackHeight);
    }
  }

  // The track's full extent: the right edge of its furthest clip (trim-aware). 0 when empty.
  let laneWidth = $derived(
    track.clips.reduce((w, c) => Math.max(w, studio.timeToPx(c.start + clipDuration(c))), 0),
  );

  // The time-range highlight, only when the current selection belongs to a clip on this track.
  function selFor(clipId: string) {
    const s = studio.selection;
    return s && s.clipId === clipId ? s : null;
  }
  function isObjectSelected(clipId: string): boolean {
    return studio.selectedClip?.trackId === track.id && studio.selectedClip?.clipId === clipId;
  }

  const DRAG_THRESHOLD = 3;
  let lane: HTMLDivElement;

  // Per-gesture state (one pointer at a time).
  let pressX = 0; // x within the lane (px)
  let grabInClip = 0; // x within the pressed clip (px) — the drag handle offset
  let pressClipId: string | null = null;
  let pressWasSelected = false;
  let dragging = false;
  let pointerDown = false;

  // Resize gesture state.
  let resizing: 'left' | 'right' | null = null;
  let resizeClipId: string | null = null;
  let resizePressX = 0;
  let resizeOrigTrim = 0; // the edge's trim at press time

  function laneX(e: PointerEvent): number {
    return e.clientX - lane.getBoundingClientRect().left;
  }

  function onClipPointerDown(e: PointerEvent, clip: { id: string; start: number }): void {
    if (e.button !== 0) return;
    e.stopPropagation(); // don't let the lane background also handle it (that path seeks)
    pointerDown = true;
    dragging = false;
    pressClipId = clip.id;
    pressWasSelected = isObjectSelected(clip.id);
    pressX = laneX(e);
    grabInClip = pressX - studio.timeToPx(clip.start);
    try {
      lane.setPointerCapture(e.pointerId);
    } catch {
      /* capture is a nicety */
    }
  }

  function onPointerMove(e: PointerEvent): void {
    if (resizing) { onResizeMove(e); return; }
    if (!pointerDown || !pressClipId) return;
    const x = laneX(e);
    if (!dragging && Math.abs(x - pressX) < DRAG_THRESHOLD) return;
    dragging = true;
    if (pressWasSelected) {
      if (!studio.clipDrag) {
        studio.clipDrag = { fromTrackId: track.id, clipId: pressClipId, grabInClipPx: grabInClip };
      }
      // App's window listener positions the clip (it knows the row under the pointer).
      return;
    } else {
      // Drag on a not-yet-object-selected clip → time-range select on that clip.
      const clip = track.clips.find((c) => c.id === pressClipId);
      if (!clip) return;
      const pressT = studio.pxToTime(pressX) - clip.start;
      const t = studio.pxToTime(x) - clip.start;
      studio.setSelection({
        trackId: track.id,
        clipId: pressClipId,
        start: Math.min(pressT, t),
        end: Math.max(pressT, t),
      });
    }
  }

  function onPointerUp(e: PointerEvent): void {
    if (studio.clipDrag) { pointerDown = false; dragging = false; pressClipId = null; return; }
    if (resizing) { onResizeUp(e); return; }
    if (!pointerDown) return;
    pointerDown = false;
    try {
      lane.releasePointerCapture(e.pointerId);
    } catch {
      /* never captured */
    }
    if (!dragging && pressClipId) {
      // Click on a clip → select it AND move the playhead to the exact clicked point.
      const clip = track.clips.find((c) => c.id === pressClipId);
      const atSeconds = clip ? clip.start + studio.pxToTime(grabInClip) : undefined;
      studio.selectClip(track.id, pressClipId, atSeconds);
    }
    studio.endClipMove(); // close any drag-move gesture so its undo is one step
    dragging = false;
    pressClipId = null;
  }

  // The browser took the pointer (touch scroll, app switch): end the gesture, but don't treat
  // it as a click. App's own listener closes a clip drag.
  function onPointerCancel(e: PointerEvent): void {
    onResizeUp(e);
    pointerDown = false;
    dragging = false;
    pressClipId = null;
  }

  function onResizeDown(
    e: PointerEvent,
    clip: { id: string; start: number; buffer: AudioBuffer; trimStart?: number; trimEnd?: number },
    edge: 'left' | 'right',
  ): void {
    if (e.button !== 0) return;
    e.stopPropagation();
    resizing = edge;
    resizeClipId = clip.id;
    resizePressX = laneX(e);
    resizeOrigTrim = (edge === 'left' ? clip.trimStart : clip.trimEnd) ?? 0;
    try {
      lane.setPointerCapture(e.pointerId);
    } catch {
      /* nicety */
    }
  }

  function onResizeMove(e: PointerEvent): void {
    if (!resizing || !resizeClipId) return;
    const dxSec = studio.pxToTime(laneX(e) - resizePressX);
    // Dragging the LEFT edge right (positive dx) ADDS head trim; the RIGHT edge left
    // (negative dx) ADDS tail trim. So left uses +dx, right uses -dx.
    const desiredTrim = resizeOrigTrim + (resizing === 'left' ? dxSec : -dxSec);
    studio.resizeClip(track.id, resizeClipId, resizing, desiredTrim);
  }

  function onResizeUp(e: PointerEvent): void {
    if (!resizing) return;
    resizing = null;
    resizeClipId = null;
    studio.endClipResize();
    try {
      lane.releasePointerCapture(e.pointerId);
    } catch {
      /* never captured */
    }
  }

  // Click on the lane *background* (not on a clip box) → clear object-selection and seek.
  function onLaneBackgroundDown(e: PointerEvent): void {
    if (e.button !== 0) return;
    studio.clearSelectedClip();
    studio.clearSelection();
    studio.lastTrackId = track.id;
    studio.seek(studio.pxToTime(laneX(e)));
  }
</script>

<div class="flex flex-col" data-track-id={track.id} style="--track: {color}">
  <!-- main track row: header + lane side by side -->
  <div class="relative flex">
    <!-- Track header — pinned to the left while the lane scrolls horizontally. -->
    <div
      class="group sticky left-0 z-20 flex w-52 shrink-0 flex-col justify-center gap-1 border-r border-rule-ink bg-ink px-3"
      style="height: {trackHeight}px"
      role="group"
      aria-label={track.name}
      onpointerdown={() => (studio.lastTrackId = track.id)}
      onfocusin={() => (studio.lastTrackId = track.id)}
    >
      <!-- Row 1: color swatch + editable name + delete -->
      <div class="flex items-center gap-1">
        <span class="h-3 w-3 shrink-0 bg-(--track)"></span>
        <input
          type="text"
          class="min-w-0 flex-1 truncate rounded-control border border-transparent bg-transparent px-1 text-sm font-semibold hover:border-rule-ink"
          aria-label="Track name"
          bind:value={editName}
          onblur={commitName}
          onkeydown={(e) => {
            if (e.key === 'Escape') editName = track.name;
            if (e.key === 'Enter' || e.key === 'Escape') { e.preventDefault(); e.currentTarget.blur(); }
          }}
        />
        <button
          class="grid h-6 w-6 shrink-0 place-items-center rounded-control text-paper-muted opacity-0 group-hover:opacity-100 [@media(hover:none)]:opacity-100 hover:bg-red-deep hover:text-paper focus-visible:opacity-100"
          title="Delete track"
          aria-label="Delete track"
          data-testid="delete-track"
          onclick={() => studio.removeTrack(track.id)}
        >
          <Icon name="x" size={12} strokeWidth={2.5} />
        </button>
      </div>

      <!-- Row 2: Volume -->
      <div class="flex items-center gap-2">
        <span class="w-6 shrink-0 text-[11px] font-semibold text-paper-muted">VOL</span>
        <input
          type="range"
          min="0"
          max="1.5"
          aria-label="Volume"
          step="0.01"
          value={track.gain}
          class="flex-1"
          oninput={(e) => onGainInput(Number(e.currentTarget.value))}
          ondblclick={resetGain}
        />
        <span class="w-12 shrink-0 text-right text-[11px] font-semibold text-paper-muted">
          {gainToDb(track.gain)}
        </span>
      </div>

      <!-- Row 3: Pan L/R -->
      <div class="flex items-center gap-2">
        <span class="w-6 shrink-0 text-[11px] font-semibold text-paper-muted">L/R</span>
        <input
          type="range"
          min="-1"
          aria-label="Pan"
          max="1"
          step="0.01"
          value={track.pan}
          class="flex-1"
          oninput={(e) => onPanInput(Number(e.currentTarget.value))}
          ondblclick={resetPan}
        />
        <span class="w-12 shrink-0 text-right text-[11px] font-semibold text-paper-muted">
          {panLabel(track.pan)}
        </span>
      </div>

      <!-- Row 4: M / S buttons -->
      <div class="flex items-center gap-1">
        <button
          class="grid h-6 w-7 place-items-center rounded-control border text-xs font-bold
            {track.muted
              ? 'border-red-deep bg-red-deep text-paper'
              : 'border-rule-ink text-paper-muted hover:border-paper-muted hover:text-paper'}"
          title="Mute"
          aria-pressed={track.muted}
          onclick={() => studio.toggleMute(track.id)}
        >M</button>
        <button
          class="grid h-6 w-7 place-items-center rounded-control border text-xs font-bold
            {track.soloed
              ? 'border-paper bg-paper text-ink'
              : 'border-rule-ink text-paper-muted hover:border-paper-muted hover:text-paper'}"
          title="Solo"
          aria-pressed={track.soloed}
          onclick={() => studio.toggleSolo(track.id)}
        >S</button>
      </div>
    </div>

    <!-- Waveform lane — full track width; clips are positioned boxes. Background click seeks. -->
    <div
      bind:this={lane}
      class="relative {track.clips.length ? 'cursor-text' : ''}"
      style="height: {trackHeight}px; width: {laneWidth}px"
      data-lane
      role="presentation"
      onpointerdown={onLaneBackgroundDown}
      onpointermove={onPointerMove}
      onpointerup={onPointerUp}
      onpointercancel={onPointerCancel}
    >
      {#each track.clips as clip (clip.id)}
        {@const objSel = isObjectSelected(clip.id)}
        {@const waveLeft = studio.timeToPx(clip.start - (clip.trimStart ?? 0))}
        <div
          class="absolute inset-y-0 overflow-hidden rounded-control border bg-[color-mix(in_srgb,var(--track)_10%,var(--color-ink))]
            {objSel
              ? 'cursor-grab border-paper outline-2 -outline-offset-2 outline-paper'
              : 'border-[color-mix(in_srgb,var(--track)_45%,var(--color-ink))] hover:border-(--track)'}"
          style="left: {studio.timeToPx(clip.start)}px; width: {studio.timeToPx(clipDuration(clip))}px"
          data-testid="clip"
          data-clip-id={clip.id}
          role="presentation"
          onpointerdown={(e) => onClipPointerDown(e, clip)}
        >
          <!-- Selected range: a flat field behind the waveform, which is drawn on clear canvas. -->
          {#if selFor(clip.id)}
            {@const sel = selFor(clip.id)!}
            <div
              class="pointer-events-none absolute inset-y-0 border-x border-paper bg-[color-mix(in_srgb,var(--track)_30%,var(--color-ink))]"
              data-testid="selection"
              style="left: {studio.timeToPx(sel.start)}px; width: {Math.max(
                1,
                studio.timeToPx(sel.end - sel.start),
              )}px"
            ></div>
          {/if}
          <div class="absolute inset-y-0" style="left: {-studio.timeToPx(clip.trimStart ?? 0)}px">
            <Waveform buffer={clip.buffer} width={studio.timeToPx(clip.buffer.duration)} viewLeft={viewLeft - waveLeft} {viewWidth} {color} height={trackHeight} />
          </div>
          <!-- edge resize handles -->
          <div
            class="absolute inset-y-0 left-0 w-1.5 cursor-ew-resize"
            data-testid="resize-left"
            role="presentation"
            onpointerdown={(e) => onResizeDown(e, clip, 'left')}
          ></div>
          <div
            class="absolute inset-y-0 right-0 w-1.5 cursor-ew-resize"
            data-testid="resize-right"
            role="presentation"
            onpointerdown={(e) => onResizeDown(e, clip, 'right')}
          ></div>
        </div>
      {/each}
    </div>
    <!-- The rest of the row, past the last clip, behaves like the lane's background. -->
    <div class="flex-1 cursor-text" role="presentation" data-lane-rest onpointerdown={onLaneBackgroundDown}></div>
    {#if dropTarget}
      <!-- On top of the header and the clips, so a full track still shows it. -->
      <div class="pointer-events-none absolute inset-0 z-20 border-2 border-paper"></div>
    {/if}
  </div>
  <!-- Resize handle: drag down >32px → 160px, drag up >32px → 110px -->
  <div
    class="h-1 cursor-ns-resize border-b border-rule-ink hover:bg-paper-muted"
    role="separator"
    aria-label="Resize track"
    onpointerdown={onResizeHandlePointerDown}
    onpointermove={onResizeHandlePointerMove}
    onpointerup={onResizeHandlePointerUp}
    onpointercancel={onResizeHandlePointerUp}
  ></div>
</div>
