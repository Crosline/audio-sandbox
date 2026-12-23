<script lang="ts">
  import type { EffectState } from '@audiosandbox/engine';
  import type { Studio } from '../lib/studio.svelte.js';
  import { fly } from 'svelte/transition';
  import Icon from './Icon.svelte';

  interface Props {
    studio: Studio;
    trackId: string;
    effect: EffectState;
    index: number;
    count: number;
  }

  let { studio, trackId, effect, index, count }: Props = $props();

  const LABELS: Record<EffectState['kind'], string> = {
    filter: 'Filter',
    distortion: 'Distortion',
    delay: 'Delay',
    eq: 'EQ',
  };

  // A param drag fires updateEffect repeatedly (coalesced into one undo entry); pointerup /
  // change closes the gesture via endEffectEdit so the next drag is separately undoable.
  function patch(p: Parameters<Studio['updateEffect']>[2]): void {
    studio.updateEffect(trackId, effect.id, p);
  }
  // Pitch is heard in octaves, so the cutoff fader (0..1) is logarithmic from 20 Hz to 18 kHz.
  const CUTOFF_RATIO = 18000 / 20;
  const cutoffToFader = (hz: number): number => Math.log(hz / 20) / Math.log(CUTOFF_RATIO);
  const faderToCutoff = (pos: number): number => 20 * CUTOFF_RATIO ** pos;

  function endEdit(): void {
    studio.endEffectEdit();
  }
</script>

<!-- A lit pedal is a paper plate; a bypassed one goes dark. -->
<div
  class="flex h-fit min-h-full w-52 shrink-0 flex-col gap-2 rounded-control border p-3
    {effect.bypass ? 'ground-ink border-rule-ink text-paper-muted' : 'ground-paper border-paper'}"
  data-effect-id={effect.id}
  data-effect-kind={effect.kind}
  in:fly={{ y: 8, duration: 150 }}
>
  <!-- Card header: kind name + bypass toggle -->
  <div class="flex items-center justify-between">
    <h3 class="font-display text-lg leading-none uppercase">{LABELS[effect.kind]}</h3>
    <button
      class="grid h-7 w-7 place-items-center rounded-control border
        {effect.bypass
          ? 'border-paper-muted hover:text-paper'
          : 'border-red-deep bg-red-deep text-paper hover:border-ink hover:bg-ink'}"
      title={effect.bypass ? 'Enable effect' : 'Bypass effect'}
      aria-label={effect.bypass ? 'Enable' : 'Bypass'}
      aria-pressed={!effect.bypass}
      onclick={() => studio.toggleEffectBypass(trackId, effect.id)}
    >
      <Icon name="power" size={14} strokeWidth={2.5} />
    </button>
  </div>

  <div class="flex flex-col gap-1">
    <!-- Kind-specific params -->
    {#if effect.kind === 'filter'}
      <label class="param">
        Type
        <select
          class="rounded-control border border-current bg-transparent px-1 py-0.5"
          value={effect.filterType}
          aria-label="Filter type"
          onchange={(e) => { patch({ filterType: e.currentTarget.value as typeof effect.filterType }); endEdit(); }}
        >
          <option value="lowpass">Low-pass</option>
          <option value="highpass">High-pass</option>
          <option value="bandpass">Band-pass</option>
        </select>
      </label>
      <label class="param">
        Cutoff <span>{Math.round(effect.frequency)} Hz</span>
        <input
          type="range" min="0" max="1" step="0.001" value={cutoffToFader(effect.frequency)}
          aria-label="Cutoff frequency"
          aria-valuetext="{Math.round(effect.frequency)} Hz"
          oninput={(e) => patch({ frequency: faderToCutoff(+e.currentTarget.value) })} onchange={endEdit}
        />
      </label>
      <label class="param">
        Resonance <span>{effect.q.toFixed(1)}</span>
        <input
          type="range" min="0.1" max="20" step="0.1" value={effect.q}
          aria-label="Resonance"
          oninput={(e) => patch({ q: +e.currentTarget.value })} onchange={endEdit}
        />
      </label>
    {:else if effect.kind === 'distortion'}
      <label class="param">
        Drive <span>{Math.round(effect.drive * 100)}%</span>
        <input
          type="range" min="0" max="1" step="0.01" value={effect.drive}
          aria-label="Drive"
          oninput={(e) => patch({ drive: +e.currentTarget.value })} onchange={endEdit}
        />
      </label>
    {:else if effect.kind === 'delay'}
      <label class="param">
        Time <span>{Math.round(effect.time * 1000)} ms</span>
        <input
          type="range" min="0" max="2" step="0.01" value={effect.time}
          aria-label="Delay time"
          oninput={(e) => patch({ time: +e.currentTarget.value })} onchange={endEdit}
        />
      </label>
      <label class="param">
        Feedback <span>{Math.round(effect.feedback * 100)}%</span>
        <input
          type="range" min="0" max="0.95" step="0.01" value={effect.feedback}
          aria-label="Feedback"
          oninput={(e) => patch({ feedback: +e.currentTarget.value })} onchange={endEdit}
        />
      </label>
    {:else if effect.kind === 'eq'}
      {#each [['low', 'Low'], ['mid', 'Mid'], ['high', 'High']] as const as [key, label] (key)}
        <label class="param">
          {label} <span>{effect[key] > 0 ? '+' : ''}{effect[key].toFixed(0)} dB</span>
          <input
            type="range" min="-24" max="24" step="1" value={effect[key]}
            aria-label="{label} gain"
            oninput={(e) => patch({ [key]: +e.currentTarget.value })} onchange={endEdit}
          />
        </label>
      {/each}
    {/if}

    <!-- Dry/wet mix — set apart by a hairline -->
    <div class="border-t pt-2 {effect.bypass ? 'border-rule-ink' : 'border-rule-paper'}">
      <label class="param">
        Mix <span>{Math.round(effect.wet * 100)}% wet</span>
        <input
          type="range" min="0" max="1" step="0.01" value={effect.wet}
          aria-label="Dry/wet mix"
          oninput={(e) => patch({ wet: +e.currentTarget.value })} onchange={endEdit}
        />
      </label>
    </div>
  </div>

  <!-- Reorder + remove -->
  <div class="mt-auto flex items-center justify-between">
    <div class="flex gap-1">
      <button
        class="grid h-7 w-7 place-items-center rounded-control hover:not-disabled:bg-ink hover:not-disabled:text-paper disabled:opacity-30"
        title="Move left" aria-label="Move effect left"
        disabled={index === 0}
        onclick={() => studio.moveEffect(trackId, effect.id, 'up')}
      >
        <Icon name="chevron-left" size={14} strokeWidth={2.5} />
      </button>
      <button
        class="grid h-7 w-7 place-items-center rounded-control hover:not-disabled:bg-ink hover:not-disabled:text-paper disabled:opacity-30"
        title="Move right" aria-label="Move effect right"
        disabled={index === count - 1}
        onclick={() => studio.moveEffect(trackId, effect.id, 'down')}
      >
        <Icon name="chevron-right" size={14} strokeWidth={2.5} />
      </button>
    </div>
    <button
      class="grid h-7 w-7 place-items-center rounded-control hover:bg-red-deep hover:text-paper"
      title="Remove effect" aria-label="Remove effect"
      onclick={() => studio.removeEffect(trackId, effect.id)}
    >
      <Icon name="x" size={14} strokeWidth={2.5} />
    </button>
  </div>
</div>
