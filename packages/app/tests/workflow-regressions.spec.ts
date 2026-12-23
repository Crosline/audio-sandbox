import { expect, test, type Page } from '@playwright/test';
import { clipsOf, loadGeneratedClip } from './helpers/app.js';

/**
 * Regressions in the everyday loop: play, select, edit, navigate. As in edit-regressions, long
 * or exact clips are built through the `__studio` hook rather than imported.
 */

/** Read a value off the Studio. */
const studio = (page: Page, key: string) => page.evaluate((k) => (window as any).__studio[k], key);

/** Add a track holding one constant-level mono clip `a`, starting at 0. Returns the track id. */
function addClip(page: Page, seconds: number): Promise<string> {
  return page.evaluate((sec) => {
    const s = (window as any).__studio;
    const buffer = s.bufferFactory(1, sec * 8000, 8000);
    buffer.getChannelData(0).fill(0.3);
    const t = s.addTrack();
    s.updateTrack({ ...t, clips: [{ id: 'a', name: 'a', start: 0, buffer }] });
    return t.id;
  }, seconds);
}

const scroller = (page: Page) => page.locator('main');
const scrollLeft = (page: Page) => scroller(page).evaluate((el) => el.scrollLeft);

test.beforeEach(({ page }) => page.goto('/'));

test.describe('transport', () => {
  test('an empty project does not play', async ({ page }) => {
    await expect(page.getByRole('button', { name: 'Play', exact: true })).toBeDisabled();
    await page.keyboard.press('Space');
    await page.waitForTimeout(150);
    expect(await studio(page, 'transportState')).toBe('stopped');
    expect(await studio(page, 'playhead')).toBe(0);
  });

  test('play from the very end starts over', async ({ page }) => {
    await addClip(page, 4);
    const state = await page.evaluate(async () => {
      const s = (window as any).__studio;
      s.seek(4);
      await s.play();
      await new Promise((r) => setTimeout(r, 150));
      return { state: s.transportState, playhead: s.playhead };
    });
    expect(state.state).toBe('playing');
    expect(state.playhead).toBeLessThan(2);
  });

  test('stop wins over a play that is still waiting for the audio context', async ({ page }) => {
    await addClip(page, 4);
    const state = await page.evaluate(async () => {
      const s = (window as any).__studio;
      const starting = s.play();
      s.stop();
      await starting;
      return s.transportState;
    });
    expect(state).toBe('stopped');
  });

  test('pausing a selection audition resumes where it paused; a new seek restarts it', async ({ page }) => {
    const trackId = await addClip(page, 4);
    const r = await page.evaluate(async (id) => {
      const s = (window as any).__studio;
      const at = async (action: () => unknown) => {
        await action();
        await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
        return s.playhead;
      };
      s.setSelection({ trackId: id, clipId: 'a', start: 1, end: 3 });
      await s.play();
      await new Promise((done) => setTimeout(done, 500));
      const paused = await at(() => s.pause());
      const resumed = await at(() => s.play());
      s.pause();
      s.seek(2.9);
      const restarted = await at(() => s.play());
      return { paused, resumed, restarted };
    }, trackId);
    expect(r.paused).toBeGreaterThan(1.2);
    expect(r.resumed).toBeGreaterThanOrEqual(r.paused);
    expect(r.restarted).toBeLessThan(1.2);
  });
});

test.describe('editing a selected clip', () => {
  test('Copy and Delete act on the whole clip; undo brings it back', async ({ page }) => {
    await loadGeneratedClip(page, 'clip.wav', { seconds: 3 });
    await page.getByTestId('clip').click();
    await page.keyboard.press('ControlOrMeta+c');
    expect(await studio(page, 'canPaste')).toBe(true);
    await page.keyboard.press('Delete');
    await expect(page.getByTestId('clip')).toHaveCount(0);
    expect(await studio(page, 'selectedClip')).toBeNull();
    await page.keyboard.press('ControlOrMeta+z');
    await expect(page.getByTestId('clip')).toHaveCount(1);
  });

  test('Split cuts at the clicked point, and is one undo step each way', async ({ page }) => {
    await loadGeneratedClip(page, 'clip.wav', { seconds: 4 });
    const split = page.getByRole('button', { name: 'Split' });
    await expect(split).toBeDisabled();
    await page.getByTestId('clip').click(); // selects it, and puts the playhead at ~2s
    await split.click();
    const halves = await clipsOf(page, 0);
    expect(halves).toHaveLength(2);
    expect(halves[1]!.start).toBeCloseTo(2, 1);
    await expect(split).toBeDisabled(); // the playhead now sits on the right half's edge
    await page.keyboard.press('ControlOrMeta+z');
    expect(await clipsOf(page, 0)).toEqual([halves[0]]);
    expect(await studio(page, 'selectedClip')).toBeNull(); // the half it pointed at is gone
    await page.keyboard.press('ControlOrMeta+Shift+z');
    expect(await clipsOf(page, 0)).toEqual(halves);
  });

  test('resizing a clip drops its range selection, which would cover other audio', async ({ page }) => {
    const trackId = await addClip(page, 4);
    await page.evaluate((id) => {
      const s = (window as any).__studio;
      s.setSelection({ trackId: id, clipId: 'a', start: 1, end: 2 });
      s.resizeClip(id, 'a', 'left', 1);
    }, trackId);
    expect(await studio(page, 'selection')).toBeNull();
  });

  test('undo takes back an import, not the edit before it', async ({ page }) => {
    await loadGeneratedClip(page, 'one.wav', { seconds: 1 });
    await loadGeneratedClip(page, 'two.wav', { seconds: 1 });
    const names = () =>
      page.evaluate(() => (window as any).__studio.project.tracks.map((t: any) => t.clips[0]?.name));
    const [one, two] = await names();
    await page.keyboard.press('ControlOrMeta+z');
    expect(await names()).toEqual([one]);
    await page.keyboard.press('ControlOrMeta+Shift+z');
    expect(await names()).toEqual([one, two]);
  });
});

test.describe('navigation', () => {
  test('track headers stay pinned however far the timeline scrolls', async ({ page }) => {
    await addClip(page, 60);
    await scroller(page).evaluate((el) => (el.scrollLeft = 4000));
    const header = (await page.locator('[data-track-id] .sticky').boundingBox())!;
    expect(header.x).toBeCloseTo((await scroller(page).boundingBox())!.x, 0);
  });

  test('empty lane space past a short clip seeks and targets that track', async ({ page }) => {
    const short = await addClip(page, 2);
    await addClip(page, 8);
    const rest = page.locator('[data-lane-rest]').first();
    await rest.click({ position: { x: 100, y: 40 } }); // 1s past the 2s clip
    expect(await studio(page, 'playhead')).toBeCloseTo(3, 1);
    expect(await studio(page, 'lastTrackId')).toBe(short);
  });

  test('the view follows the playhead, but not once the user scrolls away', async ({ page }) => {
    await addClip(page, 60);
    const right = await scroller(page).evaluate((el) => (el.clientWidth - 208) / 100); // seconds
    await page.evaluate((t) => {
      const s = (window as any).__studio;
      s.seek(t);
      return s.play();
    }, right - 0.3);
    await expect.poll(() => scrollLeft(page)).toBeGreaterThan(500);
    await scroller(page).evaluate((el) => (el.scrollLeft = 0));
    await page.waitForTimeout(300);
    expect(await scrollLeft(page)).toBe(0);
  });

  test('zoom buttons keep the playhead where it is on screen', async ({ page }) => {
    await addClip(page, 60);
    await page.evaluate(() => (window as any).__studio.seek(30));
    await scroller(page).evaluate((el) => (el.scrollLeft = 2600));
    const x = () => page.evaluate(() => (window as any).__studio.playhead * (window as any).__studio.pxPerSec - document.querySelector('main')!.scrollLeft);
    const before = await x();
    await page.getByRole('button', { name: 'Zoom in' }).click();
    await expect.poll(async () => Math.abs((await x()) - before)).toBeLessThan(2);
  });

  test('Fit shows all of a ten-minute project', async ({ page }) => {
    await addClip(page, 600);
    await page.getByRole('button', { name: 'Fit project to window' }).click();
    const overflow = await scroller(page).evaluate((el) => el.scrollWidth - el.clientWidth);
    expect(overflow).toBeLessThanOrEqual(1);
  });

  test('waveform and ruler stay at full resolution, and drawn, deep in a zoomed clip', async ({ page }) => {
    await addClip(page, 60);
    await page.evaluate(() => (window as any).__studio.setZoom(50));
    await scroller(page).evaluate((el) => (el.scrollLeft = 200_000));
    const canvases = page.locator('[data-testid=clip] canvas, [aria-label=Seek] canvas');
    await expect(canvases).toHaveCount(2);
    for (const canvas of await canvases.all()) {
      await expect
        .poll(() =>
          canvas.evaluate((cv: HTMLCanvasElement) => {
            const box = cv.getBoundingClientRect();
            const view = document.querySelector('main')!.getBoundingClientRect();
            const { data } = cv.getContext('2d')!.getImageData(0, 0, cv.width, cv.height);
            return {
              sharp: cv.width >= Math.floor(box.width * devicePixelRatio),
              coversView: box.left <= view.left + 208 && box.right >= view.right,
              drawn: data.some((v) => v !== 0),
            };
          }),
        )
        .toEqual({ sharp: true, coversView: true, drawn: true });
    }
  });
});
