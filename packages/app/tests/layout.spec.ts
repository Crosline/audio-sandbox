import { expect, test } from '@playwright/test';
import { loadGeneratedClip } from './helpers/app.js';

test.describe('layout', () => {
  test('nothing spills sideways and the timeline survives an open pedalboard', async ({ page }) => {
    await page.goto('/');
    await loadGeneratedClip(page, 'a.wav', { seconds: 3 });
    await page.getByLabel('Show Pedalboard FX').click();
    for (const width of [1440, 768, 390, 320]) {
      await page.setViewportSize({ width, height: 700 });
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      );
      expect(overflow, `sideways overflow at ${width}px`).toBe(0);
      const header = await page.locator('header').evaluate((el) => el.scrollHeight - el.clientHeight);
      expect(header, `header rows hidden at ${width}px`).toBe(0);
      const timeline = (await page.getByLabel('Timeline', { exact: true }).boundingBox())!;
      expect(timeline.height, `timeline height at ${width}px`).toBeGreaterThanOrEqual(150);
    }
  });

  test('the minimap stays clear of the pedalboard', async ({ page }) => {
    await page.goto('/');
    await loadGeneratedClip(page, 'a.wav', { seconds: 3 });
    await page.getByLabel('Show Pedalboard FX').click();
    const map = (await page.locator('canvas[width="200"][height="48"]').boundingBox())!;
    const pedals = (await page.locator('[data-pedalboard]').boundingBox())!;
    expect(map.y + map.height).toBeLessThanOrEqual(pedals.y);
  });

  test('a running clock does not jitter', async ({ page }) => {
    await page.goto('/');
    const lastDigitX = () =>
      page.locator('[data-testid=timecode] span').last().evaluate((el) => el.getBoundingClientRect().x);
    await loadGeneratedClip(page, 'a.wav', { seconds: 12 });
    const atZero = await lastDigitX();
    await page.evaluate(() =>
      (window as unknown as { __studio: { seek(s: number): void } }).__studio.seek(11.111),
    );
    await expect(page.getByTestId('timecode')).toHaveText('00:11.111');
    expect(await lastDigitX()).toBeCloseTo(atZero, 1);
  });
});
