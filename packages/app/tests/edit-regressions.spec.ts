import { expect, test, type Page } from '@playwright/test';
import { clipsOf, loadGeneratedClip } from './helpers/app.js';

/**
 * Regressions around editing, undo and the live audio graph. These drive the Studio through
 * the `__studio` hook because the states they need (trimmed clips, exact neighbors, live
 * signal levels) are awkward or impossible to reach precisely with the mouse.
 */
test.describe('edit regressions', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/');
    await page.evaluate(() => {
      const s = (window as any).__studio;
      const createBuffer = s.bufferFactory;
      const w = window as any;
      /** A mono clip whose samples are all `value`. */
      w.mkClip = (id: string, start: number, seconds: number, extra = {}, value = 0.5) => {
        const buffer = createBuffer(1, seconds * 48000, 48000);
        buffer.getChannelData(0).fill(value);
        return { id, name: id, start, buffer, ...extra };
      };
      w.mkTrack = (...clips: any[]) => {
        const t = s.addTrack();
        s.updateTrack({ ...t, clips });
        return t.id;
      };
    });
  });

  test('editing a trimmed clip hits the audio under the selection', async ({ page }) => {
    const r = await page.evaluate(() => {
      const w = window as any;
      const s = w.__studio;
      const trackId = w.mkTrack(w.mkClip('a', 0, 3, { trimStart: 1 }));
      s.setSelection({ trackId, clipId: 'a', start: 0, end: 0.5 });
      s.silence();
      const d = s.project.tracks[0].clips[0].buffer.getChannelData(0);
      return { hidden: d[24000], selected: d[60000], after: d[80000] };
    });
    expect(r).toEqual({ hidden: 0.5, selected: 0, after: 0.5 });
  });

  test('Trim on a trimmed clip leaves no hidden audio; undo restores the trim', async ({ page }) => {
    const r = await page.evaluate(() => {
      const w = window as any;
      const s = w.__studio;
      const trackId = w.mkTrack(w.mkClip('a', 0, 3, { trimStart: 1, trimEnd: 0.5 }));
      s.setSelection({ trackId, clipId: 'a', start: 0.25, end: 0.75 });
      const pick = () => {
        const c = s.project.tracks[0].clips[0];
        return [c.buffer.duration, c.trimStart, c.trimEnd];
      };
      s.trim();
      const trimmed = pick();
      s.undo();
      const undone = pick();
      s.redo();
      return { trimmed, undone, redone: pick() };
    });
    expect(r).toEqual({ trimmed: [0.5, 0, 0], undone: [3, 1, 0.5], redone: [0.5, 0, 0] });
  });

  test('deleting a whole clip removes it, and undo/redo follow', async ({ page }) => {
    await page.evaluate(() => {
      const w = window as any;
      const trackId = w.mkTrack(w.mkClip('a', 0, 1));
      w.__studio.setSelection({ trackId, clipId: 'a', start: 0, end: 1 });
    });
    await page.keyboard.press('Delete');
    expect(await clipsOf(page, 0)).toEqual([]);
    await page.keyboard.press('ControlOrMeta+z');
    expect(await clipsOf(page, 0)).toEqual([{ id: 'a', start: 0 }]);
    await page.keyboard.press('ControlOrMeta+Shift+z');
    expect(await clipsOf(page, 0)).toEqual([]);
  });

  test('cut, copy and delete on a collapsed selection do nothing', async ({ page }) => {
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    const duration = () =>
      page.evaluate(() => (window as any).__studio.project.tracks[0].clips[0].buffer.duration);
    await page.evaluate(() => {
      const w = window as any;
      const trackId = w.mkTrack(w.mkClip('a', 0, 2));
      w.__studio.setSelection({ trackId, clipId: 'a', start: 0, end: 1 });
      w.__studio.deleteSelection(); // collapses the selection
    });
    for (const key of ['Delete', 'ControlOrMeta+c', 'ControlOrMeta+x']) await page.keyboard.press(key);
    expect(errors).toEqual([]);
    expect(await duration()).toBe(1);
  });

  test('growing an edge stops at the neighbor instead of jumping the clip past it', async ({ page }) => {
    const r = await page.evaluate(() => {
      const w = window as any;
      const s = w.__studio;
      const trackId = w.mkTrack(w.mkClip('a', 0, 3, { trimEnd: 2.5 }), w.mkClip('n', 1, 1));
      s.resizeClip(trackId, 'a', 'right', 0);
      const { start, trimEnd } = s.project.tracks[0].clips[0];
      return { start, trimEnd };
    });
    expect(r).toEqual({ start: 0, trimEnd: 2 });
  });

  test('a cross-track drag is one undo step, and redo keeps the drop position', async ({ page }) => {
    await page.evaluate(() => {
      const w = window as any;
      const s = w.__studio;
      const from = w.mkTrack(w.mkClip('a', 1, 1));
      const to = w.mkTrack();
      s.moveClip(from, 'a', 2); // the drag's live preview…
      s.moveClip(from, 'a', 4);
      s.moveClipToTrack(from, 'a', to, 5); // …then the drop
      s.undo();
    });
    expect(await clipsOf(page, 0)).toEqual([{ id: 'a', start: 1 }]);
    expect(await page.evaluate(() => (window as any).__studio.canUndo)).toBe(false);
    await page.evaluate(() => (window as any).__studio.redo());
    expect(await clipsOf(page, 1)).toEqual([{ id: 'a', start: 5 }]);
  });

  test('undoing a paste keeps its track once another file is on it', async ({ page }) => {
    const r = await page.evaluate(async () => {
      const w = window as any;
      const s = w.__studio;
      const trackId = w.mkTrack(w.mkClip('a', 0, 2));
      s.setSelection({ trackId, clipId: 'a', start: 0, end: 1 });
      s.copy();
      s.paste(); // slot at 0 is taken → creates track 2
      const created = s.project.tracks[1];
      s.updateTrack({ ...created, clips: [...created.clips, w.mkClip('imported', 5, 1)] });
      s.undo();
      return s.project.tracks.map((t: any) => t.clips.map((c: any) => c.id));
    });
    expect(r).toEqual([['a'], ['imported']]);
  });

  test('moving a long clip does not use up the undo budget', async ({ page }) => {
    const steps = await page.evaluate(() => {
      const w = window as any;
      const s = w.__studio;
      const trackId = w.mkTrack({ id: 'a', name: 'a', start: 0, buffer: s.bufferFactory(2, 180 * 48000, 48000) });
      for (let i = 1; i <= 10; i++) {
        s.moveClip(trackId, 'a', i);
        s.endClipMove();
      }
      let n = 0;
      for (; s.canUndo; n++) s.undo();
      return n;
    });
    expect(steps).toBe(10);
  });

  test('dragging a clip does not redraw its waveform', async ({ page }) => {
    const redraws = await page.evaluate(async () => {
      const w = window as any;
      const s = w.__studio;
      const frame = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      const trackId = w.mkTrack(w.mkClip('a', 0, 5));
      await frame();
      let n = 0;
      const proto = HTMLCanvasElement.prototype;
      const width = Object.getOwnPropertyDescriptor(proto, 'width')!;
      Object.defineProperty(proto, 'width', {
        ...width,
        set(v) {
          if ((this as HTMLElement).closest('[data-testid=clip]')) n++;
          width.set!.call(this, v);
        },
      });
      for (let i = 1; i <= 5; i++) {
        s.moveClip(trackId, 'a', i);
        await frame();
      }
      return n;
    });
    expect(redraws).toBe(0);
  });
});

/** Peak level reaching the speakers, sampled from a tap beside the destination. */
async function installTap(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const w = window as any;
    w.starts = 0;
    const start = AudioBufferSourceNode.prototype.start;
    AudioBufferSourceNode.prototype.start = function (...a: any[]) {
      w.starts++;
      return (start as any).apply(this, a);
    };
    const connect = AudioNode.prototype.connect as any;
    (AudioNode.prototype as any).connect = function (dst: any, ...a: any[]) {
      if (dst instanceof AudioDestinationNode) {
        w.tap = new AnalyserNode(this.context, { fftSize: 2048 });
        connect.call(this, w.tap);
      }
      return connect.call(this, dst, ...a);
    };
    w.level = () => {
      const f = new Float32Array(2048);
      w.tap.getFloatTimeDomainData(f);
      return Math.max(...f.map(Math.abs));
    };
  });
}

test.describe('live playback regressions', () => {
  test.beforeEach(async ({ page }) => {
    await installTap(page);
    await page.goto('/');
    await loadGeneratedClip(page, 'long.wav', { seconds: 20 });
  });

  const level = (page: Page) => page.evaluate(() => (window as any).level() as number);

  test('two quick play() calls schedule the audio once', async ({ page }) => {
    await page.evaluate(async () => {
      const s = (window as any).__studio;
      await Promise.all([s.play(), s.play()]);
    });
    expect(await page.evaluate(() => (window as any).starts)).toBe(1);
  });

  test('adding an effect while playing does not silence the track', async ({ page }) => {
    await page.evaluate(() => (window as any).__studio.play());
    await expect.poll(() => level(page)).toBeGreaterThan(0.2);
    await page.evaluate(() => {
      const s = (window as any).__studio;
      s.addEffect(s.project.tracks[0].id, 'eq');
    });
    await page.waitForTimeout(300); // let the old chain's last samples leave the tap
    expect(await level(page)).toBeGreaterThan(0.2);
  });

  test('an edit is heard without restarting playback', async ({ page }) => {
    await page.evaluate(() => (window as any).__studio.play());
    await expect.poll(() => level(page)).toBeGreaterThan(0.2);
    await page.evaluate(() => {
      const s = (window as any).__studio;
      const t = s.project.tracks[0];
      s.setSelection({ trackId: t.id, clipId: t.clips[0].id, start: 0, end: 20 });
      s.silence();
    });
    await expect.poll(() => level(page)).toBe(0);
    expect(await page.evaluate(() => (window as any).__studio.transportState)).toBe('playing');
  });

  test('deleting the soloed track lets the others be heard again', async ({ page }) => {
    await page.evaluate(async () => {
      const s = (window as any).__studio;
      s.toggleSolo(s.addTrack().id);
      await s.play();
    });
    expect(await level(page)).toBe(0);
    await page.evaluate(() => {
      const s = (window as any).__studio;
      s.removeTrack(s.project.tracks[1].id);
    });
    await expect.poll(() => level(page)).toBeGreaterThan(0.2);
  });

  test('effects survive deleting a track, undoing, then touching a fader', async ({ page }) => {
    const live = await page.evaluate(() => {
      const s = (window as any).__studio;
      const { id } = s.project.tracks[0];
      s.addEffect(id, 'filter');
      s.removeTrack(id);
      s.undo();
      s.setPan(id, 0.5);
      return s.liveTrackHasEffects(id);
    });
    expect(live).toBe(true);
  });

  test('Space still plays after dragging a slider', async ({ page }) => {
    await page.getByLabel('Master volume').focus();
    await page.keyboard.press('Space');
    await expect(page.getByRole('button', { name: 'Pause', exact: true })).toBeVisible();
  });
});

test.describe('import regressions', () => {
  test('a file dropped outside the timeline does not navigate away', async ({ page }) => {
    await page.goto('/');
    const prevented = await page.evaluate(() =>
      ['dragover', 'drop'].map(
        (type) => !document.querySelector('header')!.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true })),
      ),
    );
    expect(prevented).toEqual([true, true]);
  });

  test('the same file can be imported twice, and a bad file is named in the error', async ({ page }) => {
    await page.goto('/');
    const input = page.locator('input[type=file]');
    const bad = { name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('not audio') };
    await input.setInputFiles(bad);
    await expect(page.getByRole('alert')).toContainText('notes.txt');
    expect(await input.inputValue()).toBe('');
  });
});
