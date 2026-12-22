<script lang="ts">
  // Four equalizer bars on a silkscreen-red plate. The bars animate while the
  // transport is playing, so the brand itself is a level meter.
  let { playing = false, size = 30 }: { playing?: boolean; size?: number } = $props();

  const BARS = [
    { h: 38, delay: 0.0, dur: 0.9 },
    { h: 78, delay: 0.25, dur: 0.7 },
    { h: 55, delay: 0.1, dur: 1.1 },
    { h: 68, delay: 0.4, dur: 0.8 },
  ];
</script>

<div class="badge" class:playing style="width:{size}px;height:{size}px" aria-hidden="true">
  {#each BARS as bar}
    <span
      class="bar"
      style="height:{bar.h}%;animation-delay:{bar.delay}s;animation-duration:{bar.dur}s"
    ></span>
  {/each}
</div>

<style>
  .badge {
    display: flex;
    flex-shrink: 0;
    align-items: center;
    justify-content: center;
    gap: 2px;
    border-radius: var(--radius-control);
    background: var(--color-red);
  }
  .bar {
    width: 3px;
    background: var(--color-paper);
    transform-origin: center;
  }
  .playing .bar {
    animation-name: eq-bar;
    animation-timing-function: ease-in-out;
    animation-iteration-count: infinite;
  }
</style>
