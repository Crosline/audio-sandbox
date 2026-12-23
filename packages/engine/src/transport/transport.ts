/**
 * Transport: play / pause / stop / seek (play-from-point) / loop.
 *
 * The transport schedules an `AudioBufferSourceNode` per audible clip against the audio
 * clock, and derives the live playhead from the clock using the pure helpers in `clock.ts`.
 * Because the playhead is *derived* (not ticked manually), it stays sample-accurate.
 *
 * This class drives the Web Audio API and is verified in the app; its timing logic lives in
 * the unit-tested `clock.ts`.
 */
import { Emitter } from '../core/emitter.js';
import type { EngineContext } from '../core/engine-context.js';
import { buildChain, type BuiltChain } from '../effects/nodes.js';
import { anyTrackSoloed, clipDuration, projectDuration, trackTargetGain } from '../model/project.js';
import type { Project, Track } from '../model/types.js';
import {
  clampSeek,
  currentPosition,
  normalizeLoop,
  type LoopRegion,
  type PlayAnchor,
} from './clock.js';

export type TransportState = 'stopped' | 'playing' | 'paused';

export interface TransportEvents extends Record<string, unknown> {
  statechange: TransportState;
  /** Fired on seek with the new position (seconds). */
  seek: number;
  /** Fired when playback reaches the project end (non-looping). */
  ended: void;
}

/** One track's live nodes, wired head → chain → gain → panner → master (post-fader). */
interface TrackGraph {
  /** Where sources connect. Outlives chain rebuilds, so playing sources are never cut off. */
  head: GainNode;
  chain: BuiltChain;
  gain: GainNode;
  panner: StereoPannerNode;
}

export class Transport {
  readonly events = new Emitter<TransportEvents>();

  #ctx: EngineContext;
  #getProject: () => Project;

  #state: TransportState = 'stopped';
  #position = 0; // playhead when stopped/paused (seconds)
  #anchor: PlayAnchor | null = null;
  #loop: LoopRegion | null = null;
  #sources: AudioBufferSourceNode[] = [];
  /** Bumped by play/pause/stop, so a play() still waiting on the context knows it is stale. */
  #playRequest = 0;
  /** Per-track graphs, keyed by track id. Created lazily. */
  #graphs = new Map<string, TrackGraph>();

  /** Declick ramp time constant (seconds) for live gain changes — ~10 ms, no clicks. */
  static readonly #RAMP = 0.01;

  constructor(ctx: EngineContext, getProject: () => Project) {
    this.#ctx = ctx;
    this.#getProject = getProject;
  }

  get state(): TransportState {
    return this.#state;
  }

  get loop(): LoopRegion | null {
    return this.#loop;
  }

  /** Set (or clear) the loop region. Normalized; an empty/inverted region clears it. */
  setLoop(loop: LoopRegion | null): void {
    this.#loop = normalizeLoop(loop);
  }

  /** The live playhead position in seconds. Derived from the audio clock while playing. */
  get position(): number {
    if (this.#state === 'playing' && this.#anchor) {
      return currentPosition(this.#anchor, this.#ctx.currentTime, this.#loop);
    }
    return this.#position;
  }

  /** Start playback from the current position (resumes the context first). */
  async play(): Promise<void> {
    if (this.#state === 'playing') return;
    const request = ++this.#playRequest;
    await this.#ctx.resume();
    if (request !== this.#playRequest) return; // play, pause or stop was called while we awaited
    this.#startSources(this.#position);
    this.#setState('playing');
  }

  /** Pause: stop sources but keep the current playhead position. */
  pause(): void {
    this.#playRequest++;
    if (this.#state !== 'playing') return;
    this.#position = this.position; // freeze derived position
    this.#stopSources();
    this.#setState('paused');
  }

  /** Stop: stop sources and reset the playhead to 0. */
  stop(): void {
    this.#playRequest++;
    this.#stopSources();
    this.#position = 0;
    this.#anchor = null;
    this.#setState('stopped');
  }

  /** Seek to a position (play-from-point). Reschedules if currently playing. */
  seek(position: number): void {
    const pos = clampSeek(position, projectDuration(this.#getProject()));
    this.#position = pos;
    if (this.#state === 'playing') {
      this.#stopSources();
      this.#startSources(pos);
    }
    this.events.emit('seek', pos);
  }

  /** Reschedule from the current model so a clip edit is heard mid-playback. No-op if idle. */
  refresh(): void {
    if (this.#state !== 'playing') return;
    const pos = this.position;
    this.#stopSources();
    this.#startSources(pos);
  }

  /** Schedule a source per audible clip so that the playhead lands at `fromPosition`. */
  #startSources(fromPosition: number): void {
    const ctx = this.#ctx.context;
    const startClock = ctx.currentTime;
    this.#anchor = { startPosition: fromPosition, startClock };

    const project = this.#getProject();

    for (const track of project.tracks) {
      // Audibility is now carried by the per-track gain node (set via applyTrackLevels),
      // so we schedule sources for every track and let the live gain mute/solo them. This
      // is what lets mute/solo/volume changes take effect mid-playback.
      const { head } = this.#ensureTrackGraph(track);
      for (const clip of track.clips) {
        const trimStart = clip.trimStart ?? 0;
        const visible = clipDuration(clip);
        if (visible <= 0) continue; // skip corrupt/zero-length clips
        const clipStart = clip.start;
        const clipEndPos = clipStart + visible;
        if (clipEndPos <= fromPosition) continue; // already past this clip

        const node = ctx.createBufferSource();
        node.buffer = clip.buffer;
        node.connect(head);

        if (fromPosition <= clipStart) {
          // Clip begins in the future: start after the lead-in, read the trimmed window.
          node.start(startClock + (clipStart - fromPosition), trimStart, visible);
        } else {
          // Playhead is inside the clip: start now, offset past the head trim + elapsed.
          const into = fromPosition - clipStart;
          node.start(startClock, trimStart + into, visible - into);
        }
        this.#sources.push(node);
      }
    }

    // Initialise the per-track levels for this playback pass (mute/solo/volume).
    this.applyTrackLevels();
  }

  /**
   * Get a track's graph, building it from the model on first use. It starts at its target
   * level: ramping down from the default gain of 1 would leak a blip of a muted track.
   */
  #ensureTrackGraph(track: Track): TrackGraph {
    const existing = this.#graphs.get(track.id);
    if (existing) return existing;
    const ctx = this.#ctx.context;
    const head = ctx.createGain();
    const chain = buildChain(ctx, track.effects ?? []);
    const gain = ctx.createGain();
    gain.gain.value = trackTargetGain(track, anyTrackSoloed(this.#getProject().tracks));
    const panner = ctx.createStereoPanner();
    panner.pan.value = track.pan;
    head.connect(chain.input);
    chain.output.connect(gain);
    gain.connect(panner);
    panner.connect(this.#ctx.master);
    const graph = { head, chain, gain, panner };
    this.#graphs.set(track.id, graph);
    return graph;
  }

  /**
   * Rebuild (or param-update) a track's pedalboard chain from the model. A full rebuild handles
   * add/remove/reorder; pass `paramsOnly` to update existing nodes in place (slider drags)
   * without reconnecting.
   */
  applyTrackEffects(track: Track, paramsOnly = false): void {
    const effects = track.effects ?? [];
    const graph = this.#graphs.get(track.id);
    // No graph yet → build it with this chain (e.g. editing before first play).
    if (!graph) {
      this.#ensureTrackGraph(track);
      return;
    }
    if (paramsOnly && graph.chain.effects.length === effects.length) {
      // Same shape: update params in place (declicked), no reconnection.
      for (let i = 0; i < effects.length; i++) {
        const built = graph.chain.effects[i]!;
        if (built.id === effects[i]!.id) built.update(effects[i]!);
      }
      return;
    }
    // Structural change: swap the chain segment between head and gain.
    const next = buildChain(this.#ctx.context, effects);
    graph.head.disconnect();
    graph.chain.dispose();
    graph.head.connect(next.input);
    next.output.connect(graph.gain);
    graph.chain = next;
  }

  /** Whether a track currently has a non-empty live effect chain (read-only, for E2E). */
  liveTrackHasEffects(trackId: string): boolean {
    return (this.#graphs.get(trackId)?.chain.effects.length ?? 0) > 0;
  }

  /**
   * Recompute every track's live gain from the current model and ramp the per-track gain
   * nodes to it. Call after any mute / solo / volume change so it is heard immediately —
   * whether or not playback is running (when stopped it just sets the next play's targets).
   */
  applyTrackLevels(): void {
    const project = this.#getProject();
    const soloed = anyTrackSoloed(project.tracks);
    const now = this.#ctx.currentTime;
    for (const track of project.tracks) {
      const target = trackTargetGain(track, soloed);
      const { gain, panner } = this.#ensureTrackGraph(track);
      gain.gain.setTargetAtTime(target, now, Transport.#RAMP);
      panner.pan.setTargetAtTime(track.pan, now, Transport.#RAMP);
    }
  }

  /**
   * The current value of a track's live gain node, or `undefined` if no node exists yet.
   * Read-only — exposed for verification (tests / debugging), not for control.
   */
  liveTrackGain(trackId: string): number | undefined {
    return this.#graphs.get(trackId)?.gain.gain.value;
  }

  /** Release a removed track's nodes to avoid a graph leak. */
  releaseTrack(trackId: string): void {
    const graph = this.#graphs.get(trackId);
    if (!graph) return;
    graph.head.disconnect();
    graph.chain.dispose();
    graph.gain.disconnect();
    graph.panner.disconnect();
    this.#graphs.delete(trackId);
  }

  #stopSources(): void {
    for (const node of this.#sources) {
      try {
        node.stop();
      } catch {
        // already stopped — ignore
      }
      node.disconnect();
    }
    this.#sources = [];
  }

  #setState(state: TransportState): void {
    if (this.#state === state) return;
    this.#state = state;
    this.events.emit('statechange', state);
  }

  dispose(): void {
    this.#stopSources();
    for (const id of [...this.#graphs.keys()]) this.releaseTrack(id);
    this.events.clear();
  }
}
