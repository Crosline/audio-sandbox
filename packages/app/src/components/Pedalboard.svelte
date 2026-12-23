<script lang="ts">
  import type { EffectKind } from '@audiosandbox/engine';
  import type { Studio } from '../lib/studio.svelte.js';
  import { fly } from 'svelte/transition';
  import EffectCard from './EffectCard.svelte';
  import Icon from './Icon.svelte';

  interface Props {
    studio: Studio;
  }

  let { studio }: Props = $props();

  // The pedalboard always edits one track: the last-interacted one (else the first).
  let track = $derived(studio.pedalboardTrack);
  let effects = $derived(track?.effects ?? []);

  let addMenuOpen = $state(false);
  const KINDS: { kind: EffectKind; label: string }[] = [
    { kind: 'filter', label: 'Filter' },
    { kind: 'distortion', label: 'Distortion' },
    { kind: 'delay', label: 'Delay' },
    { kind: 'eq', label: 'EQ' },
  ];

  function add(kind: EffectKind): void {
    if (track) studio.addEffect(track.id, kind);
    addMenuOpen = false;
  }
</script>

<svelte:window onkeydown={(e) => { if (e.key === 'Escape') addMenuOpen = false; }} />

<section
  class="flex max-h-88 shrink-0 flex-col border-t border-rule-ink"
  aria-label="Pedalboard"
  data-pedalboard
>
  <!-- Panel header: title + which track + add menu -->
  <div class="flex items-center gap-4 px-4 py-3">
    <h2 class="head text-xl">Pedalboard</h2>
    {#if track}
      <span class="truncate text-sm text-paper-muted" data-pedalboard-track>{track.name}</span>
    {/if}

    <div class="relative ml-auto">
      <button
        class="tool label border border-rule-ink px-3"
        title="Add an effect to this track"
        aria-label="Add effect"
        aria-haspopup="menu"
        aria-expanded={addMenuOpen}
        disabled={!track}
        onclick={() => (addMenuOpen = !addMenuOpen)}
      >
        <Icon name="plus" size={14} />
        FX
      </button>
      {#if addMenuOpen}
        <!-- Click-away backdrop -->
        <button
          class="fixed inset-0 z-30 cursor-default"
          aria-label="Close menu"
          tabindex="-1"
          onclick={() => (addMenuOpen = false)}
        ></button>
        <div
          class="ground-paper absolute right-0 z-40 mt-1 flex w-40 flex-col rounded-control border border-ink p-1"
          role="menu"
          transition:fly={{ y: -4, duration: 120 }}
        >
          {#each KINDS as { kind, label } (kind)}
            <button
              class="rounded-[3px] px-3 py-2 text-left text-sm font-semibold hover:bg-ink hover:text-paper"
              role="menuitem"
              onclick={() => add(kind)}
            >
              {label}
            </button>
          {/each}
        </div>
      {/if}
    </div>
  </div>

  <!-- Chain row -->
  <div class="flex min-h-0 flex-1 gap-3 overflow-auto px-4 pb-4">
    {#if !track}
      <p class="py-4 text-sm text-paper-muted">Add a track to start building a chain.</p>
    {:else if effects.length === 0}
      <p class="py-4 text-sm text-paper-muted">No effects yet.</p>
    {:else}
      {#each effects as effect, i (effect.id)}
        <EffectCard {studio} trackId={track.id} {effect} index={i} count={effects.length} />
      {/each}
    {/if}
  </div>
</section>
