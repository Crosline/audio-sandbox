<script lang="ts">
  import { fly } from 'svelte/transition';
  import { tick } from 'svelte';
  import { clipEnd, projectDuration, VERSION } from '@audiosandbox/engine';
  import EditButtons from './components/EditButtons.svelte';
  import Icon from './components/Icon.svelte';
  import Logo from './components/Logo.svelte';
  import Minimap from './components/Minimap.svelte';
  import Pedalboard from './components/Pedalboard.svelte';
  import TimelineRuler from './components/TimelineRuler.svelte';
  import TrackRow from './components/TrackRow.svelte';
  import TransportBar from './components/TransportBar.svelte';
  import { Studio } from './lib/studio.svelte.js';

  const studio = new Studio();

  // Read-only test hook: lets E2E specs inspect live audio-graph state (e.g. per-track
  // gain) that has no visible DOM representation. Harmless in prod; it only exposes the
  // same Studio the UI already drives.
  (globalThis as unknown as { __studio?: Studio }).__studio = studio;

  // Flat inks, each at least 3:1 on the ink ground and on its own selection field.
  // No amber or red: amber is the playhead, red is the brand.
  const TRACK_COLORS = ['#f2efe6', '#6b7fb5', '#2f9e6b', '#d98a7a', '#4fa3a5', '#a488c9'];
  function colorFor(index: number): string {
    return TRACK_COLORS[index % TRACK_COLORS.length]!;
  }

  let duration = $derived(projectDuration(studio.project));
  let dragging = $state(false);
  let fxOpen = $state(false);
  let alertText = $state<string | null>(null);
  /** Files still being read and decoded; a long one takes seconds. */
  let importing = $state(0);
  let exporting = $state(false);
  /** The track a dragged clip or file would land on, for the drop highlight. */
  let dropTrackId = $state<string | null>(null);
  let fileInput: HTMLInputElement;
  let scroller: HTMLElement;

  // Bar heights (%) of the idle waveform on the empty screen: three decaying hits.
  const IDLE_BARS = Array.from({ length: 72 }, (_, i) =>
    Math.round(4 + 96 * Math.exp(-(i % 24) / 7) * (0.55 + 0.45 * Math.abs(Math.cos((i % 24) * (2 + i / 90))))),
  );

  /** Current horizontal scroll offset of the timeline scroller (CSS px). */
  let scrollerLeft = $state(0);

  /** Track height map — populated by TrackRow onheightchange callbacks. */
  let trackHeights = $state(new Map<string, number>());

  function onTrackHeightChange(trackId: string, height: number): void {
    trackHeights = new Map(trackHeights).set(trackId, height);
  }

  // The waveform lane starts after the 208px (w-52) track header.
  const HEADER_W = 208;

  // Total timeline width in px: project duration at the current scale. Lanes, ruler, and
  // playhead all live in this coordinate space, which may exceed the viewport (→ scroll).
  let contentWidth = $derived(studio.timeToPx(duration));

  // Width of the scroller, and of the lane viewport inside it (minus the pinned header).
  let scrollerWidth = $state(0);
  let laneViewportWidth = $derived(Math.max(1, scrollerWidth - HEADER_W));

  /** Zoom while the second at `anchorX` (px from the lane viewport's left edge) stays put. */
  function zoomAt(factor: number, anchorX: number): void {
    const anchorTime = studio.pxToTime(anchorX + scroller.scrollLeft);
    studio.setZoom(studio.zoom * factor);
    // Wait for the DOM to grow/shrink to the new content width first, otherwise the browser
    // clamps scrollLeft to the stale (smaller) range.
    void tick().then(() => {
      scroller.scrollLeft = studio.timeToPx(anchorTime) - anchorX;
    });
  }

  /** Zoom from the toolbar: around the playhead if it is on screen, else around the middle. */
  function zoomBy(factor: number): void {
    const x = studio.timeToPx(studio.playhead) - scroller.scrollLeft;
    zoomAt(factor, x >= 0 && x <= laneViewportWidth ? x : laneViewportWidth / 2);
  }

  /** Fit the whole project into the visible lane width. */
  function fitToWindow(): void {
    if (duration <= 0) return;
    const targetPxPerSec = laneViewportWidth / duration;
    studio.setZoom(targetPxPerSec / studio.pxPerSec * studio.zoom);
  }

  // Ctrl/Cmd + wheel zooms, anchored at the cursor: the second under the pointer stays put.
  function onWheel(e: WheelEvent): void {
    if (!(e.ctrlKey || e.metaKey)) return; // plain wheel scrolls normally
    e.preventDefault();
    // A trackpad pinch sends many small deltas and a wheel notch one big one: scale with the
    // delta, capped so a notch is about 15%.
    const delta = e.deltaMode === WheelEvent.DOM_DELTA_PIXEL ? e.deltaY : e.deltaY * 16;
    const factor = Math.exp(-Math.max(-14, Math.min(14, delta)) / 100);
    zoomAt(factor, Math.max(0, e.clientX - scroller.getBoundingClientRect().left - HEADER_W));
  }

  // Follow the playhead: page the view when it runs off the right edge, or when playback starts
  // out of view. Only a crossing pages, so scrolling away while playing is left alone.
  let lastX = 0;
  let wasPlaying = false;
  $effect(() => {
    const x = studio.timeToPx(studio.playhead);
    const playing = studio.transportState === 'playing';
    const right = scrollerLeft + laneViewportWidth;
    const crossed = lastX <= right && x > right;
    const startedOffScreen = !wasPlaying && (x < scrollerLeft || x > right);
    if (playing && (crossed || startedOffScreen)) scroller.scrollLeft = x;
    lastX = x;
    wasPlaying = playing;
  });

  function onRulerSeek(seconds: number): void {
    studio.seek(Math.max(0, seconds));
  }

  /**
   * Import files in order: each onto its own new track, or, given `at`, end to end on one
   * track from that time (each clamped so nothing overlaps).
   */
  async function importFiles(files: FileList, at?: { trackId: string; start: number }): Promise<void> {
    alertText = null;
    const failures: string[] = [];
    const list = Array.from(files);
    importing += list.length;
    for (const file of list) {
      try {
        const clip = await studio.addFile(file, at);
        if (at) at = { ...at, start: clipEnd(clip) };
      } catch (err) {
        failures.push(`${file.name}: ${err instanceof Error ? err.message : String(err)}`);
        alertText = failures.join(' · ');
      }
      importing--;
    }
  }

  /** Render the mix and hand it to the browser as a download. */
  async function exportWav(): Promise<void> {
    alertText = null;
    exporting = true;
    try {
      const { file, overDb } = await studio.exportWav();
      const url = URL.createObjectURL(file);
      const link = document.createElement('a');
      link.href = url;
      link.download = file.name;
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 60_000); // the browser may still be reading it
      if (overDb > 0) {
        const db = (Math.ceil(overDb * 10) / 10).toFixed(1); // round up: this much is enough
        alertText = `Exported, but the mix is ${db} dB too loud and its peaks are clipped. Turn the tracks down and export again.`;
      }
    } catch (err) {
      alertText = `Export failed: ${err instanceof Error ? err.message : String(err)}`;
    } finally {
      exporting = false;
    }
  }

  /** Id of the track under a clientY, or null when a drop there would make a new one. */
  function existingTrackAtY(clientY: number): string | null {
    const over = trackAtY(clientY);
    return over === 'new' ? null : over;
  }

  function onDrop(e: DragEvent): void {
    dragging = false;
    dropTrackId = null;
    const files = e.dataTransfer?.files;
    if (!files?.length) return;
    const trackId = existingTrackAtY(e.clientY);
    void importFiles(files, trackId ? { trackId, start: laneTimeAt(e.clientX) } : undefined);
  }

  // Resolve the track under a clientY: an existing row id, 'new' for empty space below the
  // last row, or null if above the first row / outside.
  function trackAtY(clientY: number): string | 'new' | null {
    const rows = scroller?.querySelectorAll<HTMLElement>('[data-track-id]') ?? [];
    let lastBottom = -Infinity;
    for (const row of rows) {
      const r = row.getBoundingClientRect();
      if (clientY >= r.top && clientY <= r.bottom) return row.dataset.trackId ?? null;
      lastBottom = Math.max(lastBottom, r.bottom);
    }
    if (clientY > lastBottom && rows.length) return 'new';
    return null;
  }

  function laneTimeAt(clientX: number): number {
    if (!scroller) return 0;
    const rect = scroller.getBoundingClientRect();
    const laneX = clientX - rect.left - HEADER_W + scroller.scrollLeft;
    return Math.max(0, studio.pxToTime(laneX));
  }

  function onClipDragMove(e: PointerEvent): void {
    const drag = studio.clipDrag;
    if (!drag) return;
    const targetStart = laneTimeAt(e.clientX) - studio.pxToTime(drag.grabInClipPx);
    // Live preview: move within the source track so the clip follows cursor x
    studio.moveClip(drag.fromTrackId, drag.clipId, Math.max(0, targetStart));
    const over = existingTrackAtY(e.clientY);
    dropTrackId = over === drag.fromTrackId ? null : over;
  }

  function onClipDragUp(e: PointerEvent): void {
    const drag = studio.clipDrag;
    if (!drag) return;
    const targetStart = Math.max(0, laneTimeAt(e.clientX) - studio.pxToTime(drag.grabInClipPx));
    const over = trackAtY(e.clientY);
    if (over === 'new') {
      const fresh = studio.addTrack();
      studio.moveClipToTrack(drag.fromTrackId, drag.clipId, fresh.id, targetStart, { createdTrackId: fresh.id });
    } else if (over && over !== drag.fromTrackId) {
      studio.moveClipToTrack(drag.fromTrackId, drag.clipId, over, targetStart);
    } else {
      studio.endClipMove(); // same-track drag already applied via preview
    }
    studio.clipDrag = null;
    dropTrackId = null;
  }

  // The browser took the pointer mid-drag: leave the clip where the preview put it.
  function onClipDragCancel(): void {
    studio.endClipMove();
    studio.clipDrag = null;
    dropTrackId = null;
  }

  $effect(() => {
    if (!studio.clipDrag) return;
    window.addEventListener('pointermove', onClipDragMove);
    window.addEventListener('pointerup', onClipDragUp);
    window.addEventListener('pointercancel', onClipDragCancel);
    return () => {
      window.removeEventListener('pointermove', onClipDragMove);
      window.removeEventListener('pointerup', onClipDragUp);
      window.removeEventListener('pointercancel', onClipDragCancel);
    };
  });

  // Editing keyboard shortcuts, scoped to the window. Skip fields that use these keys
  // themselves; a slider doesn't, and keeps focus after a drag, so it must not block them.
  function onKeydown(e: KeyboardEvent): void {
    const el = e.target as HTMLElement | null;
    if (el?.closest?.('input:not([type="range"]), textarea, select, [contenteditable]')) return;
    if (e.key === ' ') {
      e.preventDefault();
      if (e.repeat) return; // holding Space must not flicker play/pause
      if (studio.transportState === 'playing') studio.pause();
      else void studio.play();
      return;
    }
    const mod = e.metaKey || e.ctrlKey;
    if (mod && e.key.toLowerCase() === 'z') {
      e.preventDefault();
      if (e.shiftKey) studio.redo();
      else studio.undo();
    } else if (mod && e.key.toLowerCase() === 'y') {
      e.preventDefault();
      studio.redo();
    } else if (mod && e.key.toLowerCase() === 'x') {
      e.preventDefault();
      studio.cut();
    } else if (mod && e.key.toLowerCase() === 'c') {
      e.preventDefault();
      studio.copy();
    } else if (mod && e.key.toLowerCase() === 'v') {
      e.preventDefault();
      studio.paste();
    } else if (mod && e.key.toLowerCase() === 'i') {
      e.preventDefault();
      studio.split();
    } else if (e.key === 'Escape') {
      studio.clearSelection();
      studio.clearSelectedClip();
    } else if (e.key === 'Delete' || e.key === 'Backspace') {
      if (studio.selection || studio.selectedClip) {
        e.preventDefault();
        studio.deleteSelection();
      }
    }
  }
</script>

<!-- A file dropped outside the timeline would make the browser open it, replacing the page
     and losing the project. -->
<svelte:window
  onkeydown={onKeydown}
  ondragover={(e) => e.preventDefault()}
  ondrop={(e) => e.preventDefault()}
  onbeforeunload={(e) => {
    if (duration > 0) e.preventDefault(); // nothing is saved: make the browser ask first
  }}
/>

<div class="flex h-full flex-col overflow-y-auto">
  <header class="flex min-h-14 shrink-0 flex-wrap items-center gap-x-5 gap-y-2 border-b border-rule-ink px-4 py-2">
    <!-- Left cluster: logo + wordmark + project name -->
    <div class="flex items-center gap-3">
      <Logo playing={studio.transportState === 'playing'} size={32} />
      <h1 class="head text-xl whitespace-nowrap">Audio Sandbox</h1>
      <!-- Editable project name — ghost input style. No type attr: E2E locates the
           track-name input via `input[type="text"]` .first(), which must not match this. -->
      <input
        class="ml-1 w-36 rounded-control border border-transparent bg-transparent px-2 py-1 text-sm text-paper-muted hover:border-rule-ink hover:text-paper focus:text-paper"
        aria-label="Project name"
        spellcheck="false"
        value={studio.project.name}
        onblur={(e) => studio.renameProject(e.currentTarget.value)}
        onkeydown={(e) => {
          if (e.key === 'Enter') { e.preventDefault(); e.currentTarget.blur(); }
          if (e.key === 'Escape') { e.currentTarget.value = studio.project.name; e.currentTarget.blur(); }
        }}
      />
    </div>

    <EditButtons {studio} />

    <!-- Right cluster: zoom + add track + export + import -->
    <div class="ml-auto flex flex-wrap items-center gap-2">
      <div class="tools">
        <button class="tool" title="Zoom out" aria-label="Zoom out" onclick={() => zoomBy(0.8)}>
          <Icon name="zoom-out" size={16} />
        </button>
        <span class="w-16 text-center text-xs font-semibold tabular-nums text-paper-muted" title="Pixels per second">
          {Math.round(studio.pxPerSec)} px/s
        </span>
        <button class="tool" title="Zoom in" aria-label="Zoom in" onclick={() => zoomBy(1.25)}>
          <Icon name="zoom-in" size={16} />
        </button>
        <button
          class="tool"
          title="Fit project to window"
          aria-label="Fit project to window"
          disabled={duration === 0}
          onclick={fitToWindow}
        >
          <Icon name="fit" size={16} />
        </button>
      </div>

      <button class="tool label border border-rule-ink px-3" onclick={() => (studio.lastTrackId = studio.addTrack().id)}>
        + Track
      </button>

      <button
        class="tool label border border-rule-ink px-3"
        disabled={duration === 0 || exporting}
        onclick={() => void exportWav()}
      >
        <Icon name="download" size={14} />
        {exporting ? 'Exporting…' : 'Export WAV'}
      </button>

      <button class="tool label bg-red-deep px-3" onclick={() => fileInput.click()}>
        <Icon name="upload" size={14} />
        {importing > 0 ? 'Importing…' : 'Import audio'}
      </button>
      <input
        bind:this={fileInput}
        type="file"
        accept="audio/*"
        multiple
        class="hidden"
        onchange={(e) => {
          if (e.currentTarget.files) void importFiles(e.currentTarget.files);
          e.currentTarget.value = ''; // so picking the same file again still fires `change`
        }}
      />
    </div>
  </header>

  <!-- The screen. The wrapper pins the minimap to the timeline, clear of the panels below;
       the floor keeps a track visible when a short window opens the pedalboard. -->
  <div class="relative min-h-40 flex-1 basis-0">
    <main
      bind:this={scroller}
      bind:clientWidth={scrollerWidth}
      class="relative h-full overflow-auto {dragging ? 'outline-4 -outline-offset-4 outline-red' : ''}"
      role="region"
      aria-label="Timeline"
      aria-busy={importing > 0}
      ondragover={(e) => { dragging = true; dropTrackId = existingTrackAtY(e.clientY); }}
      ondragleave={() => { dragging = false; dropTrackId = null; }}
      ondrop={onDrop}
      onwheel={onWheel}
      onscroll={() => { scrollerLeft = scroller?.scrollLeft ?? 0; }}
    >
      {#if studio.project.tracks.length === 0}
        <!-- Empty state: an idle waveform, so the screen shows what it is for. -->
        <div class="flex h-full flex-col items-center justify-center gap-6 px-4 text-center">
          <div class="flex h-40 w-full max-w-3xl items-center gap-0.5 sm:gap-1" aria-hidden="true">
            {#each IDLE_BARS as h}
              <span class="flex-1 bg-paper" style="height: {h}%"></span>
            {/each}
          </div>
          <p class="head text-3xl sm:text-5xl sm:[text-shadow:var(--offset-1)_var(--color-red)]">Drop an audio file here</p>
          <p class="label text-paper-muted">WAV · MP3 · AAC</p>
        </div>
      {:else}
        <!-- Timeline ruler row: pinned label + scrolling tick ruler. -->
        <div class="flex min-w-fit border-b border-rule-ink">
          <div class="label sticky left-0 z-20 flex w-52 shrink-0 items-center border-r border-rule-ink bg-ink px-3 text-paper-muted">
            Timeline
          </div>
          <TimelineRuler
            pxPerSec={studio.pxPerSec}
            width={contentWidth}
            viewLeft={scrollerLeft}
            viewWidth={laneViewportWidth}
            onseek={onRulerSeek}
          />
        </div>

        {#each studio.project.tracks as track, i (track.id)}
          <!-- As wide as the content: a sticky header only stays pinned inside its own row. -->
          <div style="min-width: {HEADER_W + contentWidth}px" transition:fly={{ y: 8, duration: 150 }}>
            <TrackRow
              {studio}
              {track}
              color={colorFor(i)}
              viewLeft={scrollerLeft}
              viewWidth={laneViewportWidth}
              dropTarget={dropTrackId === track.id}
              onheightchange={onTrackHeightChange}
            />
          </div>
        {/each}

        <!-- Playhead: the one amber thing on screen, because it is the live edge. -->
        {#if duration > 0}
          <div
            class="pointer-events-none absolute inset-y-0 z-10 w-0.5 -translate-x-1/2 bg-amber"
            style="left: {HEADER_W + studio.timeToPx(studio.playhead)}px"
          >
            <div class="absolute top-0 left-1/2 h-2.5 w-3 -translate-x-1/2 bg-amber [clip-path:polygon(0_0,100%_0,50%_100%)]"></div>
          </div>
        {/if}
      {/if}
    </main>

    <Minimap
      project={studio.project}
      pxPerSec={studio.pxPerSec}
      totalDuration={duration}
      scrollLeft={scrollerLeft}
      viewportWidth={laneViewportWidth}
      {trackHeights}
      trackColors={studio.project.tracks.map((_, i) => colorFor(i))}
      onscroll={(sl) => { if (scroller) scroller.scrollLeft = Math.max(0, sl); }}
    />
  </div>

  {#if alertText}
    <div
      class="mb-3 flex shrink-0 items-center gap-2 bg-red-deep px-4 py-2 text-sm font-semibold"
      role="alert"
      transition:fly={{ y: 8, duration: 150 }}
    >
      <Icon name="x" size={16} class="shrink-0" />
      {alertText}
      <button class="ml-auto shrink-0 underline" onclick={() => (alertText = null)}>Dismiss</button>
    </div>
  {/if}

  {#if fxOpen}
    <Pedalboard {studio} />
  {/if}

  <TransportBar {studio} {fxOpen} onToggleFx={() => (fxOpen = !fxOpen)} />

  <div class="px-4 py-1 text-right text-[11px] text-paper-muted">engine v{VERSION}</div>
</div>
