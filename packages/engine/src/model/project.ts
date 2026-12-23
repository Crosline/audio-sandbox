/**
 * Pure constructors and queries over the project model. No audio nodes, no context —
 * just data in, data out, so every function here is trivially unit-testable.
 */
import type { Clip, Id, Project, Track } from './types.js';

/** Generate a unique id. Uses the platform `crypto.randomUUID` (Node 20+ and browsers). */
export function createId(): Id {
  return crypto.randomUUID();
}

/** Default linear gain for a new track: unity (1.0 → 0.0 dB). */
export const DEFAULT_GAIN = 1.0;

export function createClip(buffer: AudioBuffer, name: string, start = 0): Clip {
  return { id: createId(), buffer, name, start };
}

/** Smallest visible/audible clip length (seconds) a resize may leave. */
export const MIN_CLIP_DURATION = 0.02;

/** A clip's visible/audible length on the timeline, honoring non-destructive trim. */
export function clipDuration(clip: Pick<Clip, 'buffer' | 'trimStart' | 'trimEnd'>): number {
  return clip.buffer.duration - (clip.trimStart ?? 0) - (clip.trimEnd ?? 0);
}

/** A clip's end position on the timeline: start + visible duration. */
export function clipEnd(clip: Pick<Clip, 'buffer' | 'start' | 'trimStart' | 'trimEnd'>): number {
  return clip.start + clipDuration(clip);
}

/**
 * The free space around a clip on its track: from the previous clip's end (or 0) to the next
 * clip's start (or Infinity). Bounds an edge resize so it cannot grow over a neighbor.
 */
export function clipBounds(track: Pick<Track, 'clips'>, clipId: Id): { lo: number; hi: number } {
  const clip = track.clips.find((c) => c.id === clipId);
  let lo = 0;
  let hi = Infinity;
  if (!clip) return { lo, hi };
  for (const c of track.clips) {
    if (c.id === clipId) continue;
    if (c.start < clip.start) lo = Math.max(lo, clipEnd(c));
    else hi = Math.min(hi, c.start);
  }
  return { lo, hi };
}

/**
 * Geometry for a non-destructive edge resize. `desiredTrim` is the target trim amount
 * (seconds) measured from the named edge of the buffer; negative means grow the clip back
 * out toward the buffer's natural edge. Returns the clip's new `start`/`trimStart`/`trimEnd`.
 *
 * - Right edge: only `trimEnd` changes; `start` and `trimStart` are untouched.
 * - Left edge: `trimStart` changes AND `start` moves by the same delta, so the audio under
 *   the kept region stays fixed on the timeline (the clip's left face slides, the audio does
 *   not).
 *
 * Trims are clamped to `[0, buffer.duration - opposite - MIN_CLIP_DURATION]` so the clip
 * never inverts and visible duration stays >= MIN_CLIP_DURATION. Growth also stops at
 * `bounds` (see {@link clipBounds}); without it, `start` may come back negative.
 */
export function resizeClip(
  clip: Pick<Clip, 'buffer' | 'start' | 'trimStart' | 'trimEnd'>,
  edge: 'left' | 'right',
  desiredTrim: number,
  bounds: { lo: number; hi: number } = { lo: -Infinity, hi: Infinity },
): { start: number; trimStart: number; trimEnd: number } {
  const total = clip.buffer.duration;
  const curStart = clip.trimStart ?? 0;
  const curEnd = clip.trimEnd ?? 0;

  // `room` is how far the edge may still grow; never negative, so a clip that already
  // overlaps a neighbor is left alone rather than shrunk.
  if (edge === 'right') {
    const room = Math.max(0, bounds.hi - clipEnd(clip));
    const minEnd = Math.max(0, curEnd - room);
    const maxEnd = Math.max(0, total - curStart - MIN_CLIP_DURATION);
    const trimEnd = Math.min(Math.max(minEnd, desiredTrim), maxEnd);
    return { start: clip.start, trimStart: curStart, trimEnd };
  }
  // left edge
  const room = Math.max(0, clip.start - bounds.lo);
  const minStart = Math.max(0, curStart - room);
  const maxStart = Math.max(0, total - curEnd - MIN_CLIP_DURATION);
  const trimStart = Math.min(Math.max(minStart, desiredTrim), maxStart);
  const delta = trimStart - curStart; // how much the left face moved
  return { start: Math.max(bounds.lo, clip.start + delta), trimStart, trimEnd: curEnd };
}

/**
 * Split a clip in two at timeline second `at`, without touching the audio: both halves keep the
 * same buffer and differ only in trim. The left half keeps the clip's id. The cut lands on a
 * whole sample, so playing across it is seamless. Returns null when either half would be
 * shorter than MIN_CLIP_DURATION.
 */
export function splitClip(clip: Clip, at: number): [Clip, Clip] | null {
  if (at - clip.start < MIN_CLIP_DURATION || clipEnd(clip) - at < MIN_CLIP_DURATION) return null;
  const { sampleRate, duration } = clip.buffer;
  const head = clip.trimStart ?? 0;
  const cut = Math.round((head + at - clip.start) * sampleRate) / sampleRate; // buffer seconds
  return [
    { ...clip, trimEnd: duration - cut },
    { ...clip, id: createId(), start: clip.start + cut - head, trimStart: cut },
  ];
}

export function createTrack(name: string, clips: Clip[] = []): Track {
  return {
    id: createId(),
    name,
    clips,
    gain: DEFAULT_GAIN,
    pan: 0,
    muted: false,
    soloed: false,
    effects: [],
  };
}

export function createProject(name = 'Untitled Project', tracks: Track[] = []): Project {
  return {
    id: createId(),
    name,
    tracks,
    bpm: 120,
    timeSignature: [4, 4],
  };
}

/**
 * Whether a track should be heard, accounting for solo. The rule (matching DAWs):
 * if ANY track is soloed, only soloed tracks play; a muted track is never heard.
 *
 * @param track  the track to test
 * @param anySoloed  whether any track in the project is currently soloed
 */
export function isTrackAudible(track: Pick<Track, 'muted' | 'soloed'>, anySoloed: boolean): boolean {
  if (track.muted) return false;
  if (anySoloed) return track.soloed;
  return true;
}

/** True if any track in the list is soloed. */
export function anyTrackSoloed(tracks: readonly Pick<Track, 'soloed'>[]): boolean {
  return tracks.some((t) => t.soloed);
}

/**
 * The linear gain a track's live gain node should carry, given the project's solo state:
 * `0` when the track is not audible (muted, or un-soloed while something else is soloed),
 * otherwise the track's own linear `gain`. Pure so the transport's level logic is
 * unit-testable without an AudioContext.
 */
export function trackTargetGain(
  track: Pick<Track, 'muted' | 'soloed' | 'gain'>,
  anySoloed: boolean,
): number {
  return isTrackAudible(track, anySoloed) ? track.gain : 0;
}

/** Total project duration in seconds: the end of the latest clip across all tracks. */
export function projectDuration(project: Pick<Project, 'tracks'>): number {
  let end = 0;
  for (const track of project.tracks) {
    for (const clip of track.clips) {
      end = Math.max(end, clipEnd(clip));
    }
  }
  return end;
}

/**
 * The nearest legal start (seconds) for a clip being moved on its track: never below 0, and
 * never overlapping another clip on the same track. A dragged clip stops flush against the
 * neighbor it would otherwise collide with. The moving clip is excluded from the neighbor set.
 *
 * Pure (no AudioContext / DOM) so it unit-tests without a browser.
 */
export function clampClipStart(track: Track, clipId: Id, desiredStart: number): number {
  const moving = track.clips.find((c) => c.id === clipId);
  if (!moving) return Math.max(0, desiredStart);
  const dur = clipDuration(moving);
  const others = track.clips
    .filter((c) => c.id !== clipId)
    .map((c) => ({ lo: c.start, hi: clipEnd(c) }));

  // Touching edges is allowed; the epsilon absorbs float error in `lo - dur + dur`.
  const EPS = 1e-9;
  const isFree = (s: number): boolean =>
    s >= -EPS && others.every((o) => s >= o.hi - EPS || s + dur <= o.lo + EPS);

  const want = Math.max(0, desiredStart);
  if (isFree(want)) return want;
  // The nearest legal start is flush against some neighbor's edge. Right edges come first so
  // they win a distance tie; the last clip's right edge is always free, so one always exists.
  const nearest = [...others.map((o) => o.hi), ...others.map((o) => o.lo - dur)]
    .filter(isFree)
    .reduce((best, s) => (Math.abs(s - want) < Math.abs(best - want) ? s : best));
  return Math.max(0, nearest);
}
