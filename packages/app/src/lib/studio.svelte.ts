/**
 * The Studio: the app's single bridge to `@audiosandbox/engine`.
 *
 * It owns the engine objects (audio context, transport) and the project model, and mirrors
 * the bits the UI needs into Svelte 5 runes so components stay reactive. Components call
 * methods here; they never touch engine internals or audio nodes directly. This is the
 * Svelte-side embodiment of the engine/app boundary.
 */
import {
  addEffect,
  amplitudeToDb,
  clampClipStart,
  clipBounds,
  clipDuration,
  copySeconds,
  createClip,
  createContextFactory,
  createProject,
  createTrack,
  cutSeconds,
  encodeWav,
  EngineContext,
  fadeInSeconds,
  fadeOutSeconds,
  History,
  moveEffect,
  peakAmplitude,
  projectDuration,
  removeEffect,
  Renderer,
  resizeClip,
  silenceRegionSeconds,
  splitClip,
  Transport,
  trimSeconds,
  updateEffect,
  type BufferFactory,
  type Clip,
  type EffectKind,
  type EffectPatch,
  type EffectState,
  type Project,
  type Track,
} from '@audiosandbox/engine';

/** A time-range selection (seconds, relative to the clip) on one clip of one track. */
export interface Selection {
  trackId: string;
  clipId: string;
  /** Selection start in seconds from the clip's visible left edge (so excluding head trim). */
  start: number;
  /** Selection end, on the same scale (>= start). */
  end: number;
}

/** A clip was edited in place (buffer, move, resize): undo puts back `clip` as it was. */
interface ClipEdit {
  kind: 'clip';
  trackId: string;
  clip: Clip;
}
/** One clip became two (split): undo/redo swap the track's whole clip list back. */
interface ClipsEdit {
  kind: 'clips';
  trackId: string;
  before: Clip[];
}
/** A clip was added (paste, import): undo removes it, redo re-adds it. */
interface AddClipEdit {
  kind: 'add-clip';
  trackId: string;
  clip: Clip;
  /** The (empty) track created for this clip. Undo also removes that track. */
  createdTrack?: Track;
}
/** A clip was deleted whole: undo re-adds it, redo removes it again. */
interface RemoveClipEdit {
  kind: 'remove-clip';
  trackId: string;
  clip: Clip;
}
/** A track was removed: undo re-inserts it at `index`, redo removes it again. */
interface RemoveTrackEdit {
  kind: 'remove-track';
  track: Track;
  index: number;
}
/** A clip moved across tracks: undo returns it to `fromTrackId`@`fromStart`, redo to `toStart`. */
interface MoveAcrossEdit {
  kind: 'move-across';
  clipId: string;
  fromTrackId: string;
  fromStart: number;
  toTrackId: string;
  toStart: number;
  /** The (empty) track created for this move. Undo also removes that track. */
  createdTrack?: Track;
}
/** A track's effect chain changed: undo/redo swap the whole (small) array back. */
interface EffectsEdit {
  kind: 'effects';
  trackId: string;
  before: EffectState[];
}
type StructuralEdit = AddClipEdit | RemoveClipEdit | RemoveTrackEdit | MoveAcrossEdit;
type Edit = ClipEdit | ClipsEdit | EffectsEdit | StructuralEdit;

/** Rough byte size of an AudioBuffer (Float32 samples), for the history budget. */
function bufferBytes(buffer: AudioBuffer): number {
  return buffer.length * buffer.numberOfChannels * 4;
}

/** Default horizontal scale: 100 CSS px per second of audio (before zoom). */
const BASE_PX_PER_SEC = 100;
/** Zoom is a multiplier on the base scale; clamp to a navigable range (0.5–5000 px/s),
 * which lets Fit show about 40 minutes across a laptop screen. */
const MIN_ZOOM = 0.005;
const MAX_ZOOM = 50;
/** Undo/redo budget: up to 50 edits or ~256 MB of snapshots, whichever binds first. */
const HISTORY_LIMITS = { maxEntries: 50, maxBytes: 256 * 1024 * 1024 };

export class Studio {
  readonly #engine = new EngineContext();
  readonly #transport: Transport;

  /**
   * The project model. Every edit reassigns it, so `raw` is enough for reactivity and avoids
   * wrapping the whole model in deep proxies on each change.
   */
  project = $state.raw<Project>(createProject());
  /** Reactive transport state + playhead, polled while playing. */
  transportState = $state<'stopped' | 'playing' | 'paused'>('stopped');
  playhead = $state(0);
  masterVolume = $state(80);

  /**
   * Horizontal zoom (a multiplier on {@link BASE_PX_PER_SEC}). This is a pure view
   * concern — the engine has no notion of pixels — so it lives here, not in the model.
   */
  zoom = $state(1);

  /** The current time-range selection, or null. Drives the highlight and edit enablement. */
  selection = $state<Selection | null>(null);
  /** A clip selected *as an object* (for move), distinct from the time-range `selection`. */
  selectedClip = $state<{ trackId: string; clipId: string } | null>(null);
  /** The most recently interacted track (clicked clip, seeked lane, dropped file). */
  lastTrackId = $state<string | null>(null);
  /** Mirrors of the history flags so buttons react. Refreshed after every edit/undo/redo. */
  canUndo = $state(false);
  canRedo = $state(false);
  /** Reactive mirror of "is there something to paste?" (the clipboard itself isn't reactive). */
  canPaste = $state(false);

  /** Active clip drag (set by the lane on drag-move start; consumed by the timeline surface). */
  clipDrag = $state<{ fromTrackId: string; clipId: string; grabInClipPx: number } | null>(null);

  /** Bounded undo/redo of clip-buffer edits (see {@link HISTORY_LIMITS}). */
  readonly #history = new History<Edit>(HISTORY_LIMITS);
  /** Cut/copy place the selected slice here; paste reads it. Not reactive. */
  #clipboard: AudioBuffer | null = null;
  /**
   * The open drag gesture (`move:<clipId>`, `resize:<clipId>` or `effect:<effectId>`), so its
   * many updates coalesce into one history entry. Null between gestures.
   */
  #gesture: string | null = null;
  /**
   * Absolute timeline second at which a selection-audition should stop, or null when
   * playing the whole project. Read by the RAF loop; set by {@link play}.
   */
  #playRangeEnd: number | null = null;

  #raf = 0;

  /** CSS pixels per second of audio at the current zoom. The timeline's scale. */
  get pxPerSec(): number {
    return BASE_PX_PER_SEC * this.zoom;
  }

  /** Convert a time (seconds) to a horizontal offset (px) in the timeline. */
  timeToPx(seconds: number): number {
    return seconds * this.pxPerSec;
  }

  /** Convert a horizontal offset (px) in the timeline back to a time (seconds). */
  pxToTime(px: number): number {
    return px / this.pxPerSec;
  }

  /** Set the zoom multiplier, clamped to the navigable range. */
  setZoom(next: number): void {
    this.zoom = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, next));
  }

  constructor() {
    this.#transport = new Transport(this.#engine, () => this.project);
    this.#transport.events.on('statechange', (s) => {
      this.transportState = s;
      if (s === 'playing') this.#startPlayheadLoop();
      else this.#stopPlayheadLoop();
    });
    this.#transport.events.on('seek', (pos) => {
      this.playhead = pos;
    });
    this.#engine.setMasterVolume(this.masterVolume);
  }

  /** A BufferFactory bound to the live audio context, for buffer-ops. */
  get bufferFactory(): BufferFactory {
    return createContextFactory(this.#engine.context);
  }

  // ---- project mutation (reassign to trigger Svelte reactivity) ----

  addTrack(name?: string): Track {
    const track = createTrack(name ?? `Track ${this.project.tracks.length + 1}`);
    this.project = { ...this.project, tracks: [...this.project.tracks, track] };
    return track;
  }

  removeTrack(trackId: string, opts?: { record?: boolean }): void {
    const index = this.project.tracks.findIndex((t) => t.id === trackId);
    if (index < 0) return;
    const track = this.project.tracks[index]!;
    if (opts?.record !== false) {
      const bytes = track.clips.reduce((sum, c) => sum + bufferBytes(c.buffer), 0);
      this.#record('Delete track', { kind: 'remove-track', track, index }, bytes);
    }
    this.project = {
      ...this.project,
      tracks: this.project.tracks.filter((t) => t.id !== trackId),
    };
    this.#transport.releaseTrack(trackId);
    this.#transport.applyTrackLevels(); // it may have been the soloed track
    if (this.lastTrackId === trackId) this.lastTrackId = null;
    if (this.selection?.trackId === trackId) this.clearSelection();
    if (this.selectedClip?.trackId === trackId) this.selectedClip = null;
  }

  /** Replace a track (e.g. after mute/solo/volume change or editing a clip). */
  updateTrack(updated: Track): void {
    this.project = {
      ...this.project,
      tracks: this.project.tracks.map((t) => (t.id === updated.id ? updated : t)),
    };
  }

  toggleMute(trackId: string): void {
    const t = this.project.tracks.find((x) => x.id === trackId);
    if (t) {
      this.updateTrack({ ...t, muted: !t.muted });
      this.#transport.applyTrackLevels();
    }
  }

  toggleSolo(trackId: string): void {
    const t = this.project.tracks.find((x) => x.id === trackId);
    if (t) {
      this.updateTrack({ ...t, soloed: !t.soloed });
      this.#transport.applyTrackLevels();
    }
  }

  setTrackGain(trackId: string, gain: number): void {
    const t = this.project.tracks.find((x) => x.id === trackId);
    if (t) {
      this.updateTrack({ ...t, gain });
      this.#transport.applyTrackLevels();
    }
  }

  renameProject(name: string): void {
    this.project = { ...this.project, name: name.trim() || 'Untitled Project' };
  }

  renameTrack(trackId: string, name: string): void {
    const t = this.project.tracks.find((x) => x.id === trackId);
    if (t) this.updateTrack({ ...t, name });
  }

  setPan(trackId: string, pan: number): void {
    const t = this.project.tracks.find((x) => x.id === trackId);
    if (t) {
      this.updateTrack({ ...t, pan });
      this.#transport.applyTrackLevels();
    }
  }

  // ---- pedalboard effects ----

  /** The track whose pedalboard the UI shows: the last-interacted track, else the first. */
  get pedalboardTrack(): Track | null {
    if (this.lastTrackId) {
      const t = this.project.tracks.find((x) => x.id === this.lastTrackId);
      if (t) return t;
    }
    return this.project.tracks[0] ?? null;
  }

  /**
   * Replace a track's effect chain in the model and re-instantiate its live graph. Records an
   * undo entry snapshotting the PRIOR chain unless `record` is false (used by undo/redo).
   * `paramsOnly` updates the live nodes in place (slider drags) instead of rebuilding.
   */
  #setTrackEffects(
    trackId: string,
    next: EffectState[],
    opts?: { record?: boolean; paramsOnly?: boolean },
  ): void {
    const t = this.project.tracks.find((x) => x.id === trackId);
    if (!t) return;
    if (opts?.record !== false) {
      this.#record('Edit effects', { kind: 'effects', trackId, before: t.effects ?? [] });
    }
    this.updateTrack({ ...t, effects: next });
    this.#transport.applyTrackEffects({ ...t, effects: next }, opts?.paramsOnly ?? false);
  }

  addEffect(trackId: string, kind: EffectKind): void {
    const t = this.project.tracks.find((x) => x.id === trackId);
    if (!t) return;
    this.lastTrackId = trackId;
    this.#setTrackEffects(trackId, addEffect(t.effects ?? [], kind));
  }

  removeEffect(trackId: string, effectId: string): void {
    const t = this.project.tracks.find((x) => x.id === trackId);
    if (!t) return;
    this.#setTrackEffects(trackId, removeEffect(t.effects ?? [], effectId));
  }

  moveEffect(trackId: string, effectId: string, dir: 'up' | 'down'): void {
    const t = this.project.tracks.find((x) => x.id === trackId);
    if (!t) return;
    this.#setTrackEffects(trackId, moveEffect(t.effects ?? [], effectId, dir));
  }

  /**
   * Patch one effect's params. Param drags fire this repeatedly; we coalesce them into ONE
   * history entry per gesture (like {@link moveClip}) via {@link #gesture}, and update
   * the live nodes in place so dragging a knob doesn't rebuild/click. Call {@link endEffectEdit}
   * on pointerup to close the gesture.
   */
  updateEffect(trackId: string, effectId: string, patch: EffectPatch): void {
    const t = this.project.tracks.find((x) => x.id === trackId);
    if (!t) return;
    const gesture = `effect:${effectId}`;
    if (this.#gesture !== gesture) {
      this.#record('Edit effects', { kind: 'effects', trackId, before: t.effects ?? [] });
      this.#gesture = gesture;
    }
    this.#setTrackEffects(trackId, updateEffect(t.effects ?? [], effectId, patch), {
      record: false,
      paramsOnly: true,
    });
  }

  /** Toggle an effect's bypass. Discrete (not coalesced) — each toggle is its own undo entry. */
  toggleEffectBypass(trackId: string, effectId: string): void {
    const t = this.project.tracks.find((x) => x.id === trackId);
    const fx = t?.effects?.find((e) => e.id === effectId);
    if (!t || !fx) return;
    this.#setTrackEffects(trackId, updateEffect(t.effects ?? [], effectId, { bypass: !fx.bypass }));
  }

  /** End a param-drag gesture so the next {@link updateEffect} opens a fresh undo entry. */
  endEffectEdit(): void {
    this.#gesture = null;
  }

  // ---- selection + editing ----

  /** Look up a clip by track + clip id, or undefined if it's gone. */
  #findClip(trackId: string, clipId: string): { track: Track; clip: Clip } | undefined {
    const track = this.project.tracks.find((t) => t.id === trackId);
    const clip = track?.clips.find((c) => c.id === clipId);
    return track && clip ? { track, clip } : undefined;
  }

  /**
   * The selected range as buffer seconds [start, end), clipped to what is visible. Undefined
   * when nothing is selected or the range is under one sample (an empty AudioBuffer is illegal).
   */
  #selectedRange(): { clip: Clip; sel: Selection; start: number; end: number } | undefined {
    const sel = this.selection;
    const clip = sel && this.#findClip(sel.trackId, sel.clipId)?.clip;
    if (!clip) return undefined;
    const end = Math.min(sel.end, clipDuration(clip));
    if ((end - sel.start) * clip.buffer.sampleRate < 1) return undefined;
    const head = clip.trimStart ?? 0; // selections are drawn from the visible left edge
    return { clip, sel, start: head + sel.start, end: head + end };
  }

  /** What an edit acts on: the selected range, or the whole of an object-selected clip. */
  #editTarget(): { clip: Clip; trackId: string; start: number; end: number } | undefined {
    const range = this.#selectedRange();
    if (range) return { ...range, trackId: range.sel.trackId };
    const picked = this.selectedClip;
    const clip = picked && this.#findClip(picked.trackId, picked.clipId)?.clip;
    if (!clip) return undefined;
    const start = clip.trimStart ?? 0;
    return { clip, trackId: picked.trackId, start, end: start + clipDuration(clip) };
  }

  /** Replace a clip (matched by id) on a track. */
  #replaceClip(trackId: string, clip: Clip): void {
    const track = this.project.tracks.find((t) => t.id === trackId);
    if (!track) return;
    this.updateTrack({ ...track, clips: track.clips.map((c) => (c.id === clip.id ? clip : c)) });
  }

  /** Insert a clip onto a track, at the free slot nearest its `start`. Returns it as placed. */
  #insertClip(trackId: string, clip: Clip): Clip {
    const track = this.project.tracks.find((t) => t.id === trackId);
    if (!track) return clip;
    const start = clampClipStart({ ...track, clips: [...track.clips, clip] }, clip.id, clip.start);
    const placed = { ...clip, start };
    this.updateTrack({ ...track, clips: [...track.clips, placed] });
    return placed;
  }

  /** Remove a clip by id from a track. */
  #removeClipFrom(trackId: string, clipId: string): Clip | undefined {
    const found = this.#findClip(trackId, clipId);
    if (!found) return undefined;
    const { track, clip } = found;
    this.updateTrack({ ...track, clips: track.clips.filter((c) => c.id !== clipId) });
    return clip;
  }

  /** Re-insert a whole track at a specific index (remove-track undo). */
  #insertTrackAt(track: Track, index: number): void {
    const tracks = [...this.project.tracks];
    tracks.splice(Math.min(index, tracks.length), 0, track);
    this.project = { ...this.project, tracks };
  }

  /** Set (or clear) the selection, clamping its range to the target clip's duration. */
  setSelection(sel: Selection | null): void {
    if (!sel) {
      this.clearSelection();
      return;
    }
    const found = this.#findClip(sel.trackId, sel.clipId);
    if (!found) return;
    const dur = clipDuration(found.clip);
    const start = Math.max(0, Math.min(sel.start, sel.end));
    const end = Math.min(dur, Math.max(sel.start, sel.end));
    this.selection = { ...sel, start, end };
    this.selectedClip = null;
  }

  clearSelection(): void {
    this.selection = null;
    this.#playRangeEnd = null;
  }

  /**
   * Select a clip as an object (for moving). Optionally seek the playhead to `atSeconds`
   * (the clicked point) while KEEPING the clip selected. Mutually exclusive with the
   * time-range selection.
   */
  selectClip(trackId: string, clipId: string, atSeconds?: number): void {
    this.clearSelection();
    this.selectedClip = { trackId, clipId };
    this.lastTrackId = trackId;
    if (atSeconds !== undefined) this.#seekTransport(atSeconds);
  }

  /** Clear the object-selection (e.g. when a range-select or seek takes over). */
  clearSelectedClip(): void {
    this.selectedClip = null;
  }

  /**
   * Move a clip to a new start offset (clamped ≥0, no overlap on its track). Undoable.
   *
   * A drag fires this many times per gesture; we coalesce them into ONE history entry so a
   * single undo restores the pre-drag position. The first call of a gesture pushes the old
   * start; subsequent calls for the same clip just reposition. {@link endClipMove} closes the
   * gesture so the next move starts a fresh entry.
   */
  moveClip(trackId: string, clipId: string, desiredStart: number): void {
    const found = this.#findClip(trackId, clipId);
    if (!found) return;
    const { track, clip } = found;
    const next = clampClipStart(track, clipId, desiredStart);
    if (next === clip.start) return; // no-op — don't pollute history
    const gesture = `move:${clipId}`;
    if (this.#gesture !== gesture) {
      this.#record('Move clip', { kind: 'clip', trackId, clip });
      this.#gesture = gesture;
    }
    this.#replaceClip(trackId, { ...clip, start: next });
  }

  /** End a drag-move gesture so the next {@link moveClip} opens a fresh, separately-undoable entry. */
  endClipMove(): void {
    if (this.#gesture === null) return;
    this.#gesture = null;
    this.#transport.refresh();
  }

  /**
   * Move a clip to another track at `desiredStart` (clamped no-overlap on the destination).
   * If `toTrackId === fromTrackId`, delegates to the in-track {@link moveClip}. Undoable as a
   * single `move-across` edit committed on drop (not coalesced).
   */
  moveClipToTrack(
    fromTrackId: string,
    clipId: string,
    toTrackId: string,
    desiredStart: number,
    opts?: { createdTrackId?: string },
  ): void {
    if (toTrackId === fromTrackId) {
      this.moveClip(fromTrackId, clipId, desiredStart);
      this.endClipMove();
      return;
    }
    const dest = this.project.tracks.find((t) => t.id === toTrackId);
    if (!dest) return;
    // The drag previewed itself as an in-track move. Take that back first, so the whole drag
    // is one undo step that returns the clip to where it was picked up.
    if (this.#gesture === `move:${clipId}`) this.undo();
    const moved = this.#removeClipFrom(fromTrackId, clipId);
    if (!moved) return;
    const { start: toStart } = this.#insertClip(toTrackId, { ...moved, start: desiredStart });
    this.#record('Move clip to track', {
      kind: 'move-across',
      clipId,
      fromTrackId,
      fromStart: moved.start,
      toTrackId,
      toStart,
      createdTrack: opts?.createdTrackId ? dest : undefined,
    });
    this.selectClip(toTrackId, clipId);
    this.#transport.refresh();
  }

  /**
   * Resize one edge of a clip non-destructively (sets trim; left edge also shifts start).
   * Undoable, coalesced into ONE history entry per drag gesture (like {@link moveClip}).
   * `desiredTrim` is the target trim amount (seconds) from that edge of the buffer.
   */
  resizeClip(
    trackId: string,
    clipId: string,
    edge: 'left' | 'right',
    desiredTrim: number,
  ): void {
    const found = this.#findClip(trackId, clipId);
    if (!found) return;
    const { track, clip } = found;
    const next = resizeClip(clip, edge, desiredTrim, clipBounds(track, clipId));
    if (
      next.start === clip.start &&
      next.trimStart === (clip.trimStart ?? 0) &&
      next.trimEnd === (clip.trimEnd ?? 0)
    ) {
      return; // no change — don't pollute history
    }
    const gesture = `resize:${clipId}`;
    if (this.#gesture !== gesture) {
      this.#record('Resize clip', { kind: 'clip', trackId, clip });
      this.#gesture = gesture;
    }
    this.#replaceClip(trackId, { ...clip, ...next });
    // A range is measured from the clip's left edge, so it would now cover different audio.
    if (this.selection?.clipId === clipId) this.clearSelection();
  }

  /** End a drag-resize gesture so the next {@link resizeClip} opens a fresh undo entry. */
  endClipResize(): void {
    this.endClipMove();
  }

  /**
   * Run a destructive buffer-op against the {@link #editTarget}: snapshot the old clip for undo,
   * transform it, swap in the result. `start`/`end` are buffer seconds. Length-changing edits
   * collapse the selection to its start (the old [start,end) no longer maps onto the new
   * buffer). The shared path for cut/delete/silence/trim/fades, so undo is uniform.
   */
  #editSelectedClip(
    label: string,
    transform: (buffer: AudioBuffer, start: number, end: number, factory: BufferFactory) => Partial<Clip>,
    collapseSelection = true,
  ): void {
    const target = this.#editTarget();
    if (!target) return;
    const { clip, trackId, start, end } = target;
    const after = transform(clip.buffer, start, end, this.bufferFactory);
    this.#record(label, { kind: 'clip', trackId, clip }, bufferBytes(clip.buffer));
    this.#replaceClip(trackId, { ...clip, ...after });
    if (collapseSelection && this.selection) this.selection = { ...this.selection, end: this.selection.start };
    this.#transport.refresh();
  }

  /** Remove the selected range from its clip, or the whole clip if nothing would be left. */
  #removeSelection(label: string): void {
    const target = this.#editTarget();
    if (!target) return;
    const { clip, trackId, start, end } = target;
    const left = clipDuration(clip) - (end - start);
    if (left * clip.buffer.sampleRate >= 1) {
      this.#editSelectedClip(label, (buf, s, e, f) => ({ buffer: cutSeconds(buf, s, e, f).remaining }));
      return;
    }
    this.#record(label, { kind: 'remove-clip', trackId, clip }, bufferBytes(clip.buffer));
    this.#removeClipFrom(trackId, clip.id);
    this.clearSelection();
    this.selectedClip = null;
    this.#transport.refresh();
  }

  copy(): void {
    const target = this.#editTarget();
    if (!target) return;
    this.#clipboard = copySeconds(target.clip.buffer, target.start, target.end, this.bufferFactory);
    this.canPaste = true;
  }

  cut(): void {
    this.copy();
    this.#removeSelection('Cut');
  }

  deleteSelection(): void {
    this.#removeSelection('Delete');
  }

  silence(): void {
    this.#editSelectedClip(
      'Silence',
      (buf, s, e, f) => ({ buffer: silenceRegionSeconds(buf, s, e, f) }),
      false,
    );
  }

  trim(): void {
    // The new buffer is exactly the kept range, so no hidden head/tail remains.
    this.#editSelectedClip('Trim', (buf, s, e, f) => ({
      buffer: trimSeconds(buf, s, e, f),
      trimStart: 0,
      trimEnd: 0,
    }));
  }

  fadeIn(): void {
    this.#editSelectedClip('Fade in', (buf, s, e, f) => ({ buffer: fadeInSeconds(buf, s, e, f) }), false);
  }

  fadeOut(): void {
    this.#editSelectedClip('Fade out', (buf, s, e, f) => ({ buffer: fadeOutSeconds(buf, s, e, f) }), false);
  }

  /** The object-selected clip cut in two at the playhead, or null if the playhead isn't inside it. */
  #splitSelected(): { track: Track; halves: [Clip, Clip] } | null {
    const picked = this.selectedClip;
    const found = picked && this.#findClip(picked.trackId, picked.clipId);
    const halves = found && splitClip(found.clip, this.playhead);
    return halves ? { track: found.track, halves } : null;
  }

  get canSplit(): boolean {
    return this.#splitSelected() !== null;
  }

  /** Split the object-selected clip at the playhead. Non-destructive; the right half stays selected. */
  split(): void {
    const target = this.#splitSelected();
    if (!target) return;
    const { track, halves } = target;
    this.#record('Split clip', { kind: 'clips', trackId: track.id, before: track.clips });
    this.updateTrack({
      ...track,
      clips: track.clips.flatMap((c) => (c.id === halves[0].id ? halves : [c])),
    });
    this.selectedClip = { trackId: track.id, clipId: halves[1].id };
    this.#transport.refresh();
  }

  /**
   * Paste the clipboard as a NEW clip at the playhead. Target track = the object-selected
   * clip's track, else the last-interacted track, else a new track. If the playhead slot on
   * the chosen track is occupied (clamping would shove the clip), create a new track instead.
   */
  paste(): void {
    if (!this.#clipboard) return;
    const at = this.playhead;
    const newClip = createClip(this.#clipboard, 'Pasted', at);

    const targetId = this.selectedClip?.trackId ?? this.lastTrackId;
    const target = this.project.tracks.find((t) => t.id === targetId);
    const slotFree =
      target &&
      Math.abs(clampClipStart({ ...target, clips: [...target.clips, newClip] }, newClip.id, at) - at) < 1e-6;
    const createdTrack = slotFree ? undefined : this.addTrack();
    const trackId = (createdTrack ?? target!).id;

    const clip = this.#insertClip(trackId, newClip);
    this.#record('Paste clip', { kind: 'add-clip', trackId, clip, createdTrack });
    this.selectClip(trackId, clip.id);
    this.#transport.refresh();
  }

  undo(): void {
    this.#step('undo');
  }

  redo(): void {
    this.#step('redo');
  }

  /** Apply the top undo/redo entry and stash its counterpart on the opposite stack. */
  #step(dir: 'undo' | 'redo'): void {
    const edit = (dir === 'undo' ? this.#history.peek() : this.#history.peekRedo())?.state;
    if (!edit) return;
    this.#gesture = null; // a drag still in progress continues as a new entry
    let stash: Edit = edit;
    let bytes = 0;
    switch (edit.kind) {
      case 'clip': {
        const live = this.#findClip(edit.trackId, edit.clip.id)?.clip ?? edit.clip;
        stash = { ...edit, clip: live };
        if (live.buffer !== edit.clip.buffer) bytes = bufferBytes(live.buffer);
        this.#replaceClip(edit.trackId, edit.clip);
        break;
      }
      case 'clips': {
        const track = this.project.tracks.find((t) => t.id === edit.trackId);
        if (!track) break;
        stash = { ...edit, before: track.clips };
        this.updateTrack({ ...track, clips: edit.before });
        break;
      }
      case 'effects':
        stash = { ...edit, before: this.#liveEffects(edit.trackId) };
        this.#setTrackEffects(edit.trackId, edit.before, { record: false });
        break;
      case 'remove-clip':
        bytes = bufferBytes(edit.clip.buffer);
        this.#applyStructural(edit, dir);
        break;
      case 'remove-track':
        bytes = edit.track.clips.reduce((sum, c) => sum + bufferBytes(c.buffer), 0);
        this.#applyStructural(edit, dir);
        break;
      default:
        this.#applyStructural(edit, dir);
    }
    this.#history[dir](stash, bytes);
    this.#refreshHistoryFlags();
    // The step may have removed what was selected.
    const { selection: sel, selectedClip: picked } = this;
    if (sel && !this.#findClip(sel.trackId, sel.clipId)) this.clearSelection();
    if (picked && !this.#findClip(picked.trackId, picked.clipId)) this.selectedClip = null;
    if (edit.kind !== 'effects') this.#transport.refresh();
  }

  /** The live effect chain for a track (a copy, for snapshotting), or [] if the track is gone. */
  #liveEffects(trackId: string): EffectState[] {
    const t = this.project.tracks.find((x) => x.id === trackId);
    return t ? [...(t.effects ?? [])] : [];
  }

  /** Undo or redo an edit that adds, removes or re-parents a clip or track. */
  #applyStructural(edit: StructuralEdit, dir: 'undo' | 'redo'): void {
    const undoing = dir === 'undo';
    switch (edit.kind) {
      case 'add-clip':
        if (undoing) {
          this.#removeClipFrom(edit.trackId, edit.clip.id);
          this.#dropCreatedTrack(edit.createdTrack);
        } else {
          this.#restoreCreatedTrack(edit.createdTrack);
          this.#insertClip(edit.trackId, edit.clip);
        }
        break;
      case 'remove-clip':
        if (undoing) this.#insertClip(edit.trackId, edit.clip);
        else this.#removeClipFrom(edit.trackId, edit.clip.id);
        break;
      case 'remove-track':
        if (undoing) this.#insertTrackAt(edit.track, edit.index);
        else this.removeTrack(edit.track.id, { record: false });
        break;
      case 'move-across': {
        if (!undoing) this.#restoreCreatedTrack(edit.createdTrack);
        const [from, to, start] = undoing
          ? [edit.toTrackId, edit.fromTrackId, edit.fromStart]
          : [edit.fromTrackId, edit.toTrackId, edit.toStart];
        const moved = this.#removeClipFrom(from, edit.clipId);
        if (moved) this.#insertClip(to, { ...moved, start });
        if (undoing) this.#dropCreatedTrack(edit.createdTrack);
        break;
      }
    }
  }

  /** Undo a track an edit created — unless files were imported onto it since. */
  #dropCreatedTrack(created: Track | undefined): void {
    const live = created && this.project.tracks.find((t) => t.id === created.id);
    if (live?.clips.length === 0) this.removeTrack(live.id, { record: false });
  }

  #restoreCreatedTrack(created: Track | undefined): void {
    if (created && !this.project.tracks.some((t) => t.id === created.id)) {
      this.#insertTrackAt(created, this.project.tracks.length);
    }
  }

  /**
   * Record an undo entry. `bytes` is the audio only this entry keeps alive: 0 when the clip's
   * buffer is still in the project, so moving a long clip doesn't evict real edits.
   */
  #record(label: string, edit: Edit, bytes = 0): void {
    this.#gesture = null;
    this.#history.push(label, edit, bytes);
    this.#refreshHistoryFlags();
  }

  #refreshHistoryFlags(): void {
    this.canUndo = this.#history.canUndo;
    this.canRedo = this.#history.canRedo;
  }

  /**
   * Decode an audio file and append it as a new clip on a track (creating a track if none
   * is given). Undoable. Returns the new clip.
   */
  async addFile(file: File, opts?: { trackId?: string; start?: number }): Promise<Clip> {
    const audio = await this.#engine.context.decodeAudioData(await file.arrayBuffer());
    if (audio.length === 0) throw new Error('decoded to an empty buffer');

    const existing = this.project.tracks.find((t) => t.id === opts?.trackId);
    // A track takes the name of the first file loaded onto it.
    const baseName = file.name.replace(/\.[^.]+$/, '');
    if (existing?.clips.length === 0) this.renameTrack(existing.id, baseName);
    const createdTrack = existing ? undefined : this.addTrack(baseName);
    const trackId = (existing ?? createdTrack!).id;

    const clip = this.#insertClip(trackId, createClip(audio, file.name, opts?.start ?? 0));
    this.#record('Import', { kind: 'add-clip', trackId, clip, createdTrack });
    this.lastTrackId = trackId;
    this.#transport.refresh();
    return clip;
  }

  /**
   * Mix the project down to a 16-bit WAV, with the mixer as it stands. Master volume is left
   * out: it is the listening level. `overDb` is how far the mix peaks above full scale, where
   * 16-bit clips; 0 or less is clean.
   */
  async exportWav(): Promise<{ file: File; overDb: number }> {
    const { project } = this;
    const mix = await new Renderer(project).renderMix();
    const channels = Array.from({ length: mix.numberOfChannels }, (_, c) => mix.getChannelData(c));
    const overDb = amplitudeToDb(Math.max(...channels.map(peakAmplitude)));
    return { file: new File([encodeWav(mix)], `${project.name}.wav`, { type: 'audio/wav' }), overDb };
  }

  // ---- transport ----

  async play(): Promise<void> {
    const duration = projectDuration(this.project);
    if (duration === 0) return; // nothing to play; the clock would run forever
    // Auditioning a selection: seek to its start and arrange to stop at its end. Times are
    // absolute on the timeline (clip origin + selection offset), matching the RAF position.
    const target = this.#selectedRange();
    if (target) {
      const { clip, start, end } = target;
      const origin = clip.start - (clip.trimStart ?? 0); // where buffer second 0 sits
      // Paused partway through this same range: carry on from there instead of restarting it.
      const resuming =
        this.transportState === 'paused' &&
        this.#playRangeEnd === origin + end &&
        this.playhead >= origin + start;
      if (!resuming) this.#seekTransport(origin + start); // seek transport only, keep selection
      this.#playRangeEnd = origin + end; // set after seek clears it
    } else {
      this.#playRangeEnd = null;
      if (this.playhead >= duration) this.#seekTransport(0); // parked at the end: start over
    }
    await this.#transport.play();
  }

  pause(): void {
    this.#transport.pause();
  }

  stop(): void {
    this.#transport.stop();
    this.playhead = 0;
    this.#playRangeEnd = null;
  }

  /** Move the playhead WITHOUT touching the object-selection. Internal. */
  #seekTransport(seconds: number): void {
    this.#transport.seek(seconds);
    this.playhead = seconds; // may sit past the project end, where the transport clamps
    this.#playRangeEnd = null;
  }

  seek(seconds: number): void {
    this.#seekTransport(seconds);
    this.selectedClip = null;
  }

  /** Read a track's live gain-node value (for verification / E2E). Undefined if unwired. */
  liveTrackGain(trackId: string): number | undefined {
    return this.#transport.liveTrackGain(trackId);
  }

  /** Whether a track currently has a non-empty live effect chain (for verification / E2E). */
  liveTrackHasEffects(trackId: string): boolean {
    return this.#transport.liveTrackHasEffects(trackId);
  }

  setMasterVolume(volume0to100: number): void {
    this.masterVolume = volume0to100;
    this.#engine.setMasterVolume(volume0to100);
  }

  // ---- playhead animation ----

  #startPlayheadLoop(): void {
    const tick = (): void => {
      const pos = this.#transport.position;
      // Stop at the end of the selection-audition range if one is active, otherwise at the
      // end of the project (reset playhead to 0). The engine's `ended` event is reserved for
      // a future engine-side scheduler; here we detect it from the derived position, which is
      // what the loop already reads.
      const end = this.#playRangeEnd ?? projectDuration(this.project);
      if (pos >= end) {
        this.stop();
        return; // stop() leaves the `playing` state, so the loop ends here.
      }
      this.playhead = pos;
      this.#raf = requestAnimationFrame(tick);
    };
    this.#raf = requestAnimationFrame(tick);
  }

  #stopPlayheadLoop(): void {
    if (this.#raf) cancelAnimationFrame(this.#raf);
    this.#raf = 0;
    this.playhead = this.#transport.position;
  }
}
