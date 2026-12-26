import { expect, test, type Locator, type Page } from '@playwright/test';
import { timeFrames } from './gpu-timer';
import { chooseSceneSetting } from './settings-controls';

// A still view draws at 30 fps, a turning one and the löyly's steam at the display's rate
// (src/components/3d/frameRate.ts); the light quality draws them at 20 and 30 fps. Compared with
// the animation frames the browser gives, so a slow headless display rate does not fail it. Not a
// power or GPU time measurement.

type Counted = Window & { suiMeasure?: boolean; suiFrameAt: number[]; suiTicks?: number };

/** Drawn frames and animation frames over `ms`, while `during` runs. */
async function count(page: Page, ms: number, during: () => Promise<void> = () => page.waitForTimeout(ms)) {
  await page.evaluate(() => {
    const w = window as unknown as Counted;
    w.suiFrameAt.length = 0;
    w.suiTicks = 0;
    w.suiMeasure = true;
    const tick = () => {
      if (!w.suiMeasure) return;
      w.suiTicks!++;
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
  await during();
  return page.evaluate(() => {
    const w = window as unknown as Counted;
    w.suiMeasure = false;
    return { drawn: w.suiFrameAt.length, ticks: w.suiTicks! };
  });
}

/** Turns the view for about two seconds. */
async function drag(page: Page, scene: Locator) {
  const box = (await scene.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  for (let i = 0; i < 40; i++) {
    await page.mouse.move(box.x + box.width / 2 + i * 4, box.y + box.height / 2);
    await page.waitForTimeout(50);
  }
  await page.mouse.up();
}

test('a still view draws every other frame, a turn and the steam every frame', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.addInitScript(timeFrames);
  await page.goto('?sound=off&quality&view=3d');
  await page.getByRole('button', { name: '入室する', exact: true }).click();
  const scene = page.locator('.sauna-3d-canvas');
  await expect(scene).toHaveAttribute('data-load-ms', /\d+/, { timeout: 30_000 });
  await expect(scene).toHaveAttribute('data-frame-rate', 'auto');
  await expect(scene).toHaveAttribute('data-quality', 'standard');
  await page.waitForTimeout(1500);

  const still = await count(page, 2000);
  expect(still.ticks).toBeGreaterThan(40);
  expect(still.drawn / still.ticks).toBeGreaterThan(0.35);
  expect(still.drawn / still.ticks).toBeLessThan(0.65);

  // The stage's panels cover the middle of the scene.
  await page.getByRole('button', { name: '景色だけ見る', exact: true }).click();
  const turn = await count(page, 2000, () => drag(page, scene));
  expect(turn.drawn / turn.ticks).toBeGreaterThan(0.85);

  await page.getByRole('button', { name: '操作を表示', exact: true }).click();
  await page.waitForTimeout(1500);
  const steam = await count(page, 2000, async () => {
    await page.getByRole('button', { name: 'ロウリュ' }).click();
    await page.waitForTimeout(2000);
  });
  expect(steam.drawn / steam.ticks).toBeGreaterThan(0.85);
  expect(errors).toEqual([]);
});

test('the light quality draws a still view at 20 fps and a turning one at 30', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.addInitScript(timeFrames);
  // The setting a visitor has, without ?quality.
  await page.goto('?sound=off&view=3d');
  await chooseSceneSetting(page, '3Dの画質', 'low');
  await page.getByRole('button', { name: '入室する', exact: true }).click();
  const scene = page.locator('.sauna-3d-canvas');
  await expect(scene).toHaveAttribute('data-garden', 'ready', { timeout: 30_000 });
  await expect(scene).toHaveAttribute('data-quality', 'low');
  await expect(scene).toHaveAttribute('data-pixel-ratio', '0.75');
  await page.getByRole('button', { name: '景色だけ見る', exact: true }).click();
  await page.waitForTimeout(1500);
  const still = await count(page, 2000);
  expect(still.drawn).toBeGreaterThan(20);
  expect(still.drawn).toBeLessThanOrEqual(44);
  const turn = await count(page, 2000, () => drag(page, scene));
  // The drag takes a little over two seconds.
  expect(turn.drawn).toBeGreaterThan(still.drawn);
  expect(turn.drawn / turn.ticks).toBeLessThan(0.65);
  expect(errors).toEqual([]);
});

test('?frameRate=full draws every frame of a still view', async ({ page }) => {
  await page.addInitScript(timeFrames);
  await page.goto('?sound=off&quality&view=3d&frameRate=full');
  await page.getByRole('button', { name: '入室する', exact: true }).click();
  const scene = page.locator('.sauna-3d-canvas');
  await expect(scene).toHaveAttribute('data-load-ms', /\d+/, { timeout: 30_000 });
  await expect(scene).toHaveAttribute('data-frame-rate', 'full');
  await chooseSceneSetting(page, '3Dの画質', 'low');
  await expect(scene).toHaveAttribute('data-quality', 'low');
  await page.waitForTimeout(1500);
  const still = await count(page, 2000);
  expect(still.drawn / still.ticks).toBeGreaterThan(0.85);
});
