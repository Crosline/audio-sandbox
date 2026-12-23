import { readFile } from 'node:fs/promises';
import { expect, test, type Page } from '@playwright/test';
import { loadGeneratedClip } from './helpers/app.js';

const exportButton = (page: Page) => page.getByRole('button', { name: 'Export WAV' });

/** Click Export, and read back the file the browser saved. */
async function exportWav(page: Page) {
  const [download] = await Promise.all([page.waitForEvent('download'), exportButton(page).click()]);
  const bytes = await readFile(await download.path());
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const tag = (at: number) => bytes.toString('latin1', at, at + 4);
  const sampleRate = view.getUint32(24, true);
  const bytesPerSecond = view.getUint32(28, true);
  /** Loudest sample (0..1) between two times, in seconds. */
  const peak = (from: number, to: number) => {
    let max = 0;
    for (let i = Math.round(from * sampleRate) * 4; i < Math.round(to * sampleRate) * 4; i += 2) {
      max = Math.max(max, Math.abs(view.getInt16(44 + i, true)) / 32768);
    }
    return max;
  };
  return {
    name: download.suggestedFilename(),
    size: bytes.length,
    header: {
      tags: [tag(0), tag(8), tag(12), tag(36)],
      format: view.getUint16(20, true),
      channels: view.getUint16(22, true),
      bits: view.getUint16(34, true),
      dataSize: view.getUint32(40, true),
    },
    seconds: view.getUint32(40, true) / bytesPerSecond,
    peak,
  };
}

test.describe('export', () => {
  test.beforeEach(({ page }) => page.goto('/'));

  test('is disabled until there is something to export', async ({ page }) => {
    await expect(exportButton(page)).toBeDisabled();
    await loadGeneratedClip(page, 'a.wav', { seconds: 1 });
    await expect(exportButton(page)).toBeEnabled();
  });

  test('saves the mix as a 16-bit stereo WAV named after the project', async ({ page }) => {
    await loadGeneratedClip(page, 'a.wav', { seconds: 1.5 });
    await page.getByLabel('Project name').fill('Boss hit v1.2');
    const wav = await exportWav(page);
    expect(wav.name).toBe('Boss hit v1.2.wav');
    expect(wav.header).toEqual({
      tags: ['RIFF', 'WAVE', 'fmt ', 'data'],
      format: 1,
      channels: 2,
      bits: 16,
      dataSize: wav.size - 44,
    });
    expect(wav.seconds).toBeCloseTo(1.5, 2);
    expect(wav.peak(0, 1.5)).toBeGreaterThan(0.3);
    await expect(page.getByRole('alert')).toHaveCount(0);
  });

  test('keeps the echo that rings past the last clip', async ({ page }) => {
    await loadGeneratedClip(page, 'a.wav', { seconds: 1 });
    await page.evaluate(() => {
      const s = (window as any).__studio;
      const { id } = s.project.tracks[0];
      s.addEffect(id, 'delay');
      s.updateEffect(id, s.project.tracks[0].effects[0].id, { time: 0.5, feedback: 0 });
    });
    const wav = await exportWav(page);
    expect(wav.seconds).toBeCloseTo(1.5, 2);
    expect(wav.peak(1.1, 1.5)).toBeGreaterThan(0.1);
  });

  test('says by how much a mix over full scale is clipped', async ({ page }) => {
    // Two full-scale tones, each 3 dB down from the centre pan: 3 dB over when summed.
    await loadGeneratedClip(page, 'a.wav', { seconds: 1, amplitude: 1 });
    await loadGeneratedClip(page, 'b.wav', { seconds: 1, amplitude: 1 });
    const wav = await exportWav(page);
    expect(wav.peak(0, 1)).toBeGreaterThan(0.999);
    await expect(page.getByRole('alert')).toContainText(/3\.\d dB/);
  });

  test('shows it is busy, then reports a failed render and recovers', async ({ page }) => {
    await loadGeneratedClip(page, 'a.wav', { seconds: 1 });
    await page.evaluate(() => {
      const original = OfflineAudioContext.prototype.startRendering;
      OfflineAudioContext.prototype.startRendering = () =>
        new Promise((_, reject) => {
          (window as any).failRender = () => {
            OfflineAudioContext.prototype.startRendering = original;
            reject(new Error('out of memory'));
          };
        });
    });
    await exportButton(page).click();
    await expect(page.getByRole('button', { name: 'Exporting…' })).toBeDisabled();
    await page.evaluate(() => (window as any).failRender());
    await expect(page.getByRole('alert')).toContainText('out of memory');
    await exportWav(page);
    await expect(page.getByRole('alert')).toHaveCount(0);
  });
});
