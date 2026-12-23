<script lang="ts">
  import { projectDuration } from '@audiosandbox/engine';
  import type { Studio } from '../lib/studio.svelte.js';
  import { formatTime } from '../lib/time.js';
  import Icon from './Icon.svelte';

  interface Props {
    studio: Studio;
    fxOpen?: boolean;
    onToggleFx?: () => void;
  }

  let { studio, fxOpen = false, onToggleFx }: Props = $props();

  let isPlaying = $derived(studio.transportState === 'playing');
  let sel = $derived(studio.selection);
</script>

<div class="ground-paper mx-3 flex shrink-0 flex-wrap items-center gap-x-6 gap-y-3 rounded-control px-5 py-3">
  <!-- LEFT: timecode + selection readout. Fixed width, so running digits never push the keys. -->
  <div class="w-60">
    <!-- Anton has no tabular figures, so each digit gets a fixed cell to stop it jittering. -->
    <div class="font-display text-[2rem] leading-tight" data-testid="timecode">
      {#each formatTime(studio.playhead) as ch}<span
          class={/\d/.test(ch) ? 'inline-block w-[0.49em] text-center' : ''}>{ch}</span
        >{/each}
    </div>
    <div class="text-xs text-ink-muted" data-testid="selection-readout">
      {#if sel && sel.end > sel.start}
        <span class="font-semibold text-ink">Sel</span>
        {formatTime(sel.start)} – {formatTime(sel.end)}
        <span class="font-semibold text-ink">· {(sel.end - sel.start).toFixed(3)}s</span>
      {:else}
        No selection
      {/if}
    </div>
  </div>

  <!-- CENTER: transport keys -->
  <div class="flex flex-1 items-center justify-center gap-4">
    <button class="key label" title="Stop" aria-label="Stop" onclick={() => studio.stop()}>
      <Icon name="stop" size={14} />
      Stop
    </button>
    <button
      class="key label w-28 {isPlaying ? 'lit' : ''}"
      title={isPlaying ? 'Pause' : 'Play'}
      aria-label={isPlaying ? 'Pause' : 'Play'}
      disabled={projectDuration(studio.project) === 0}
      onclick={() => (isPlaying ? studio.pause() : studio.play())}
    >
      <Icon name={isPlaying ? 'pause' : 'play'} size={14} />
      {isPlaying ? 'Pause' : 'Play'}
    </button>
  </div>

  <!-- RIGHT: tempo + master volume + FX toggle -->
  <div class="flex flex-wrap items-center gap-x-5 gap-y-3">
    <span class="label text-ink-muted">{studio.project.bpm} BPM</span>
    <span class="label text-ink-muted">
      {studio.project.timeSignature[0]}/{studio.project.timeSignature[1]}
    </span>

    <div class="flex items-center gap-2">
      <Icon name="volume" size={16} class="shrink-0" />
      <input
        type="range"
        min="0"
        max="100"
        aria-label="Master volume"
        value={studio.masterVolume}
        class="w-28"
        oninput={(e) => studio.setMasterVolume(Number(e.currentTarget.value))}
      />
      <span class="w-7 text-right text-xs font-semibold tabular-nums">{studio.masterVolume}</span>
    </div>

    <button
      class="key label {fxOpen ? 'lit' : ''}"
      title="{fxOpen ? 'Hide' : 'Show'} Pedalboard FX"
      aria-label="{fxOpen ? 'Hide' : 'Show'} Pedalboard FX"
      aria-pressed={fxOpen}
      onclick={onToggleFx}
    >
      FX
    </button>
  </div>
</div>
