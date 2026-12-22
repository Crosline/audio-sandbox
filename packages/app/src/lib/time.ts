/** Format a duration in seconds as `MM:SS.mmm` (the transport/timecode display format). */
export function formatTime(seconds: number): string {
  const safe = Number.isFinite(seconds) && seconds > 0 ? seconds : 0;
  // Work in whole ms: `2.3 % 1 * 1000` is 299.99…, which would floor to 299. The epsilon
  // absorbs the same float error in the product.
  const total = Math.floor(safe * 1000 + 1e-6);
  const m = Math.floor(total / 60_000);
  const s = Math.floor(total / 1000) % 60;
  const ms = total % 1000;
  return (
    `${String(m).padStart(2, '0')}:` +
    `${String(s).padStart(2, '0')}.` +
    `${String(ms).padStart(3, '0')}`
  );
}

/** Format a ruler tick: whole seconds as `Ns` / `M:SS`, sub-second intervals as decimals. */
export function tickLabel(seconds: number, interval: number): string {
  if (interval < 1) return `${seconds.toFixed(interval === 0.25 ? 2 : 1)}s`;
  const m = Math.floor(seconds / 60);
  const s = Math.floor(seconds % 60);
  return m > 0 ? `${m}:${String(s).padStart(2, '0')}` : `${s}s`;
}
