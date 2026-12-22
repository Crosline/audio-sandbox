import { describe, expect, it } from 'vitest';
import { formatTime, tickLabel } from './time.js';

describe('formatTime', () => {
  it('formats zero', () => {
    expect(formatTime(0)).toBe('00:00.000');
  });

  it('formats sub-second times with milliseconds', () => {
    expect(formatTime(1.25)).toBe('00:01.250');
  });

  it('does not lose a millisecond to float error', () => {
    expect(formatTime(2.3)).toBe('00:02.300');
  });

  it('rolls over into minutes', () => {
    expect(formatTime(83.5)).toBe('01:23.500');
  });

  it('clamps negative and non-finite values to zero', () => {
    expect(formatTime(-5)).toBe('00:00.000');
    expect(formatTime(NaN)).toBe('00:00.000');
  });
});

describe('tickLabel', () => {
  it('shows quarter-second ticks exactly', () => {
    expect([0.25, 0.5, 0.75].map((t) => tickLabel(t, 0.25))).toEqual(['0.25s', '0.50s', '0.75s']);
  });

  it('formats tenths, seconds and minutes', () => {
    expect(tickLabel(0.3, 0.1)).toBe('0.3s');
    expect(tickLabel(45, 5)).toBe('45s');
    expect(tickLabel(75, 5)).toBe('1:15');
  });
});
