<script lang="ts">
  import type { Studio } from '../lib/studio.svelte.js';
  import Icon from './Icon.svelte';

  interface Props {
    studio: Studio;
  }

  let { studio }: Props = $props();

  // Edits act on the selected range, or on the whole of a selected clip.
  let hasTarget = $derived(
    !!studio.selectedClip || (!!studio.selection && studio.selection.end > studio.selection.start),
  );
</script>

<!-- Segmented icon-only button group -->
<div class="tools">
  <button
    class="tool"
    title="Copy selection or clip (Ctrl/Cmd+C)"
    aria-label="Copy"
    disabled={!hasTarget}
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
    title="Split selected clip at playhead (Ctrl/Cmd+I)"
    aria-label="Split"
    disabled={!studio.canSplit}
    onclick={() => studio.split()}
  >
    <Icon name="scissors" size={16} />
  </button>
  <button
    class="tool"
    title="Silence selection or clip"
    aria-label="Insert Silence"
    disabled={!hasTarget}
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
