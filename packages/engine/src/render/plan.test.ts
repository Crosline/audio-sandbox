import { describe, expect, it } from 'vitest';
import { defaultEffect } from '../effects/chain.js';
import { createClip, createProject, createTrack } from '../model/project.js';
import { makeMono } from '../test-helpers.js';
import { resolveRenderPlan } from './plan.js';
import type { DelayEffect } from '../effects/types.js';
import type { Track } from '../model/types.js';

/** A 1-second mono buffer (8000 frames @ 8000 Hz) of constant value. */
function oneSec(value = 1): AudioBuffer {
  return makeMono(new Array(8000).fill(value), 8000);
}

describe('resolveRenderPlan — window + scheduling', () => {
  it('schedules a single clip at its start over the full project window', () => {
    const clip = createClip(oneSec(), 'a', 2); // starts at t=2s, 1s long → ends at 3s
    const project = createProject('p', [createTrack('T1', [clip])]);
    const plan = resolveRenderPlan(project);

    expect(plan.start).toBe(0);
    expect(plan.end).toBe(3); // projectDuration
    expect(plan.sampleRate).toBe(8000);
    expect(plan.channels).toBe(2);
    expect(plan.lengthSamples).toBe(3 * 8000);
    expect(plan.tracks).toHaveLength(1);
    expect(plan.tracks[0]!.clips).toHaveLength(1);
    expect(plan.tracks[0]!.clips[0]).toMatchObject({ when: 2, offset: 0, duration: 1 });
  });

  it('carries each track\'s effect chain into its TrackPlan verbatim', () => {
    const fx = defaultEffect('filter');
    const track = { ...createTrack('T1', [createClip(oneSec(), 'a', 0)]), effects: [fx] };
    const plan = resolveRenderPlan(createProject('p', [track]));
    expect(plan.tracks[0]!.effects).toEqual([fx]);
  });

  it('defaults a track with no effects field to an empty chain', () => {
    const track: Track = { ...createTrack('T1', [createClip(oneSec(), 'a', 0)]) };
    delete track.effects;
    const plan = resolveRenderPlan(createProject('p', [track]));
    expect(plan.tracks[0]!.effects).toEqual([]);
  });

  it('crops a clip that straddles the window start (offset into the buffer)', () => {
    const clip = createClip(oneSec(), 'a', 0); // 0..1s
    const project = createProject('p', [createTrack('T1', [clip])]);
    const plan = resolveRenderPlan(project, { start: 0.25, end: 0.75 });

    expect(plan.start).toBe(0.25);
    expect(plan.end).toBe(0.75);
    expect(plan.lengthSamples).toBe(Math.round(0.5 * 8000));
    const sched = plan.tracks[0]!.clips[0]!;
    expect(sched.when).toBeCloseTo(0); // clip already playing at window start
    expect(sched.offset).toBeCloseTo(0.25); // skip first 0.25s of the buffer
    expect(sched.duration).toBeCloseTo(0.5); // only the windowed half plays
  });

  it('drops clips entirely outside the window', () => {
    const inside = createClip(oneSec(), 'in', 0); // 0..1
    const outside = createClip(oneSec(), 'out', 5); // 5..6
    const project = createProject('p', [createTrack('T1', [inside, outside])]);
    const plan = resolveRenderPlan(project, { start: 0, end: 1 });
    expect(plan.tracks[0]!.clips).toHaveLength(1);
    expect(plan.tracks[0]!.clips[0]!.when).toBe(0);
  });

  it('returns an empty plan for a project with no clips', () => {
    const project = createProject('p', [createTrack('T1', [])]);
    const plan = resolveRenderPlan(project);
    expect(plan.lengthSamples).toBe(0);
    expect(plan.tracks).toHaveLength(1);
    expect(plan.tracks[0]!.clips).toHaveLength(0);
  });

  it('honors trimStart/trimEnd: visible duration shrinks and buffer offset is shifted', () => {
    // 1s buffer, 0.25s trimmed from each end → 0.5s visible, starting at t=0 on timeline.
    const clip = { ...createClip(oneSec(), 'a', 0), trimStart: 0.25, trimEnd: 0.25 };
    const project = createProject('p', [createTrack('T1', [clip as never])]);
    const plan = resolveRenderPlan(project);

    const sched = plan.tracks[0]!.clips[0]!;
    expect(sched.when).toBe(0); // starts at window origin
    expect(sched.offset).toBeCloseTo(0.25); // buffer read starts at the trimStart position
    expect(sched.duration).toBeCloseTo(0.5); // only the visible 0.5s is played
  });

  it('trimStart only: offset shifts but tail is unaffected', () => {
    // 1s buffer, 0.3s head trimmed → 0.7s visible. No tail trim so trimEnd=0.
    const clip = { ...createClip(oneSec(), 'a', 0), trimStart: 0.3 };
    const project = createProject('p', [createTrack('T1', [clip as never])]);
    const plan = resolveRenderPlan(project);

    const sched = plan.tracks[0]!.clips[0]!;
    expect(sched.offset).toBeCloseTo(0.3);
    expect(sched.duration).toBeCloseTo(0.7);
  });

  it('trimEnd only: tail is cut but offset stays at buffer start', () => {
    // 1s buffer, 0.4s tail trimmed → 0.6s visible. trimStart=0 so offset must be 0.
    const clip = { ...createClip(oneSec(), 'a', 0), trimEnd: 0.4 };
    const project = createProject('p', [createTrack('T1', [clip as never])]);
    const plan = resolveRenderPlan(project);

    const sched = plan.tracks[0]!.clips[0]!;
    expect(sched.offset).toBeCloseTo(0);
    expect(sched.duration).toBeCloseTo(0.6);
  });

  it('window crop + trimStart combined: offset accumulates both', () => {
    // 1s buffer, 0.2s head trimmed → visible window is [0.2, 1.0) of the buffer.
    // Clip starts at t=0 on the timeline. Export window starts at t=0.1 (inside the visible part).
    // into = 0.1s elapsed in the visible window → buffer offset = trimStart(0.2) + into(0.1) = 0.3.
    const clip = { ...createClip(oneSec(), 'a', 0), trimStart: 0.2 };
    const project = createProject('p', [createTrack('T1', [clip as never])]);
    const plan = resolveRenderPlan(project, { start: 0.1, end: 0.8 });

    const sched = plan.tracks[0]!.clips[0]!;
    expect(sched.when).toBeCloseTo(0); // clip already playing at window start
    expect(sched.offset).toBeCloseTo(0.3); // trimStart(0.2) + elapsed(0.1)
    expect(sched.duration).toBeCloseTo(0.7); // visible end is t=0.8 on timeline (1.0 - 0.2 trimEnd=0)
  });

  it('trimmed clip whose visible portion ends before the window is dropped', () => {
    // 1s buffer at t=0, 0.6s tail trimmed → visible only covers [0, 0.4) on the timeline.
    // Export window starts at t=0.5 — fully after the visible portion ends.
    const clipped = { ...createClip(oneSec(), 'a', 0), trimEnd: 0.6 };
    const normal = createClip(oneSec(), 'b', 1); // inside the window for reference
    const project = createProject('p', [createTrack('T1', [clipped as never, normal])]);
    const plan = resolveRenderPlan(project, { start: 0.5, end: 2 });

    expect(plan.tracks[0]!.clips).toHaveLength(1);
    expect(plan.tracks[0]!.clips[0]!.when).toBeCloseTo(0.5); // the normal clip, not the trimmed one
  });
});

/** A track with one full-window 1s clip and explicit mixer state. */
function trackWith(
  name: string,
  state: Partial<Pick<Track, 'gain' | 'muted' | 'soloed'>> = {},
): Track {
  const t = createTrack(name, [createClip(oneSec(), name, 0)]);
  return { ...t, ...state };
}

/** Find a track's plan entry by name (tracks keep model order). */
function gainOf(plan: ReturnType<typeof resolveRenderPlan>, index: number): number | undefined {
  return plan.tracks[index]?.gain;
}

describe('resolveRenderPlan — mixer resolution', () => {
  it('uses each track gain by default', () => {
    const project = createProject('p', [trackWith('A', { gain: 0.5 }), trackWith('B', { gain: 0.8 })]);
    const plan = resolveRenderPlan(project);
    expect(plan.tracks).toHaveLength(2);
    expect(gainOf(plan, 0)).toBe(0.5);
    expect(gainOf(plan, 1)).toBe(0.8);
  });

  it('excludes muted tracks', () => {
    const project = createProject('p', [trackWith('A', { muted: true }), trackWith('B')]);
    const plan = resolveRenderPlan(project);
    expect(plan.tracks).toHaveLength(1);
    expect(plan.tracks[0]!.trackId).toBe(project.tracks[1]!.id);
  });

  it('includes muted tracks when includeMuted is set', () => {
    const project = createProject('p', [trackWith('A', { muted: true, gain: 0.3 })]);
    const plan = resolveRenderPlan(project, { includeMuted: true });
    expect(plan.tracks).toHaveLength(1);
    expect(gainOf(plan, 0)).toBe(0.3);
  });

  it('renders only soloed tracks when any track is soloed', () => {
    const project = createProject('p', [trackWith('A', { soloed: true }), trackWith('B')]);
    const plan = resolveRenderPlan(project);
    expect(plan.tracks).toHaveLength(1);
    expect(plan.tracks[0]!.trackId).toBe(project.tracks[0]!.id);
  });

  it('forces unity gain on included tracks when unityGain is set', () => {
    const project = createProject('p', [trackWith('A', { gain: 0.2 }), trackWith('B', { gain: 0.9 })]);
    const plan = resolveRenderPlan(project, { unityGain: true });
    expect(gainOf(plan, 0)).toBe(1);
    expect(gainOf(plan, 1)).toBe(1);
  });

  it('applies per-track overrides last (gain wins over unityGain)', () => {
    const project = createProject('p', [trackWith('A', { gain: 0.2 })]);
    const overrides = new Map([[project.tracks[0]!.id, { gain: 0.42 }]]);
    const plan = resolveRenderPlan(project, { unityGain: true, overrides });
    expect(gainOf(plan, 0)).toBe(0.42);
  });

  it('an override can un-mute a track', () => {
    const project = createProject('p', [trackWith('A', { muted: true, gain: 0.7 })]);
    const overrides = new Map([[project.tracks[0]!.id, { muted: false }]]);
    const plan = resolveRenderPlan(project, { overrides });
    expect(plan.tracks).toHaveLength(1);
    expect(gainOf(plan, 0)).toBe(0.7);
  });

  it('onlyTrackId renders a single track even past another track being soloed', () => {
    const project = createProject('p', [trackWith('A', { soloed: true }), trackWith('B', { gain: 0.6 })]);
    const planB = resolveRenderPlan(project, {}, project.tracks[1]!.id);
    expect(planB.tracks).toHaveLength(1);
    expect(planB.tracks[0]!.trackId).toBe(project.tracks[1]!.id);
    expect(gainOf(planB, 0)).toBe(0.6);
  });

  it('onlyTrackId still excludes the track if it is muted', () => {
    const project = createProject('p', [trackWith('A', { muted: true })]);
    const plan = resolveRenderPlan(project, {}, project.tracks[0]!.id);
    expect(plan.tracks).toHaveLength(0);
  });

  it('carries each track pan into its TrackPlan', () => {
    const t = { ...trackWith('A'), pan: -0.5 };
    const plan = resolveRenderPlan(createProject('p', [t]));
    expect(plan.tracks[0]!.pan).toBe(-0.5);
  });

  it('defaults pan to 0 when the track has no pan field', () => {
    const { pan: _pan, ...t } = trackWith('A');
    const plan = resolveRenderPlan(createProject('p', [t as Track]));
    expect(plan.tracks[0]!.pan).toBe(0);
  });
});

describe('resolveRenderPlan — delay tail', () => {
  /** A track with one 1s clip and a single-echo delay (0.5s, no feedback) unless overridden. */
  function delayed(patch: Partial<DelayEffect> = {}, state: Partial<Track> = {}): Track {
    const fx = { ...defaultEffect('delay'), time: 0.5, feedback: 0, ...patch } as DelayEffect;
    return { ...trackWith('D'), effects: [fx], ...state };
  }

  it('extends the default end so the echo after the last clip is rendered', () => {
    const plan = resolveRenderPlan(createProject('p', [delayed()]));
    expect(plan.end).toBe(1.5);
    expect(plan.lengthSamples).toBe(1.5 * 8000);
  });

  it('leaves an explicit end alone', () => {
    expect(resolveRenderPlan(createProject('p', [delayed()]), { end: 1 }).end).toBe(1);
  });

  it('measures the tail from the delayed track, not from the end of the project', () => {
    const long = createTrack('L', [createClip(oneSec(), 'l', 4)]); // ends at 5s
    expect(resolveRenderPlan(createProject('p', [delayed(), long])).end).toBe(5);
  });

  it('ignores delays on muted and clip-less tracks', () => {
    const project = createProject('p', [trackWith('A'), delayed({}, { muted: true }), delayed({}, { clips: [] })]);
    expect(resolveRenderPlan(project).end).toBe(1);
  });
});
