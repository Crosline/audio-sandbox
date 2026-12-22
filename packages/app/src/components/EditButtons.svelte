<script lang="ts">
  import type { Studio } from '../lib/studio.svelte.js';
  import Icon from './Icon.svelte';

  interface Props {
    studio: Studio;
  }

  let { studio }: Props = $props();

  let hasRange = $derived(!!studio.selection && studio.selection.end > studio.selection.start);
  let hasObjectClip = $derived(!!studio.selectedClip);
</script>

<!-- Segmented icon-only button group -->
<div class="tools">
  <button
    class="tool"
    title="Copy selection (Ctrl/Cmd+C)"
    aria-label="Copy"
    disabled={!hasRange}
    onclick={() => studio.copy()}
  >
    <Icon name="copy" size={16} />
  </button>
  <button
    class="tool"
    title="Paste at playhead (Ctrl/Cmd+V)"
    aria-label="Paste"
    disabled={!studio.canPaste}
    onclick={() => studio.paste()}
  >
    <Icon name="paste" size={16} />
  </button>
  <button
    class="tool"
    title="Split clip at playhead (Ctrl/Cmd+I) — coming soon"
    aria-label="Split"
    disabled={!hasObjectClip}
    onclick={() => console.warn('Split: not yet implemented')}
  >
    <Icon name="scissors" size={16} />
  </button>
  <button
    class="tool"
    title="Insert silence over selection"
    aria-label="Insert Silence"
    disabled={!hasRange}
    onclick={() => studio.silence()}
  >
    <Icon name="silence" size={16} />
  </button>

  <!-- Hairline divider -->
  <span class="h-9 w-px bg-rule-ink"></span>

  <button
    class="tool"
    title="Undo (Ctrl/Cmd+Z)"
    aria-label="Undo"
    disabled={!studio.canUndo}
    onclick={() => studio.undo()}
  >
    <Icon name="undo" size={16} />
  </button>
  <button
    class="tool"
    title="Redo (Ctrl/Cmd+Shift+Z)"
    aria-label="Redo"
    disabled={!studio.canRedo}
    onclick={() => studio.redo()}
  >
    <Icon name="redo" size={16} />
  </button>
</div>
