import { chooseSceneSetting } from './settings-controls';
import { expect, test, type Page } from '@playwright/test';

// Dynamic resolution (src/components/3d/dynamicResolution.ts) on a display of ratio 1.5 at the
// standard quality: frames made slower at a larger pixel ratio (3 display frames each at 1.5, 2 at
// 1.25 and 1 at 1, set by window.suiSlow) step the pixel ratio down to 1, and frames within 60 fps again
// bring a trial step up after RAISE_AFTER_MS (10 s). Animation frames held at 30 fps (window.suiCap,
// as a low power mode does) are as slow at any ratio: the step down is undone.
// The frames are told a clock of their own (window.suiClock) that moves by the interval each stands
// for. On the display's clock the step up needed ten seconds of real frames within the budget, and
// failed whenever another program on the machine used the GPU meanwhile. A check of the control
// loop, not of a GPU's frame budget (frame-cost.gpu.ts measures that).
test.use({ viewport: { width: 1200, height: 800 }, deviceScaleFactor: 1.5, reducedMotion: 'reduce', trace: 'off' });

function slowFrames() {
  const w = window as unknown as { suiSlow?: boolean; suiCap?: boolean; suiClock: number };
  const request = window.requestAnimationFrame.bind(window);
  w.suiClock = performance.now();
  let lastTime = -1;
  const frame = (callback: FrameRequestCallback) => (time: number) => {
    // Once per display frame, whoever asks for it.
    if (time !== lastTime) {
      lastTime = time;
      const canvas = document.querySelector<HTMLCanvasElement>('.sauna-3d-canvas canvas');
      const every =
        w.suiSlow && canvas?.clientWidth
          ? Math.max(1, Math.round((4 * canvas.width) / canvas.clientWidth) - 3)
          : w.suiCap
            ? 2
            : 1;
      w.suiClock += (every * 1000) / 60;
    }
    callback(w.suiClock);
  };
  window.requestAnimationFrame = (callback) => request(frame(callback));
}

async function enter(page: Page, query: string) {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.addInitScript(slowFrames);
  await page.goto(`?sound=off&quality&view=3d&frameRate=full${query}`);
  await page.getByRole('button', { name: '入室する', exact: true }).click();
  const scene = page.locator('.sauna-3d-canvas');
  await expect(scene).toHaveAttribute('data-load-ms', /\d+/, { timeout: 30_000 });
  await chooseSceneSetting(page, '3Dの画質', 'standard');
  await expect(scene).toHaveAttribute('data-pixel-ratio', '1.5');
  const slow = (on: boolean) =>
    page.evaluate((value) => ((window as unknown as { suiSlow: boolean }).suiSlow = value), on);
  const cap = (on: boolean) =>
    page.evaluate((value) => ((window as unknown as { suiCap: boolean }).suiCap = value), on);
  return { scene, errors, slow, cap };
}

test('slow frames step the pixel ratio down and a run within 60 fps tries it back up', async ({ page }) => {
  test.setTimeout(150_000);
  const { scene, errors, slow } = await enter(page, '');
  await expect(scene).toHaveAttribute('data-resolution', 'auto');
  await slow(true);
  await expect(scene).toHaveAttribute('data-pixel-ratio', '1.25', { timeout: 10_000 });
  await expect(scene).toHaveAttribute('data-pixel-ratio', '1', { timeout: 10_000 });
  // The canvas follows: 1200×800 CSS pixels at ratio 1.
  expect(await scene.locator('canvas').evaluate((canvas: HTMLCanvasElement) => canvas.width)).toBe(1200);
  await slow(false);
  // 600 frames within the budget, however long the machine takes over them.
  await expect(scene).toHaveAttribute('data-pixel-ratio', '1.25', { timeout: 60_000 });
  // A quality change returns to its ratio at once.
  await chooseSceneSetting(page, '3Dの画質', 'low');
  await expect(scene).toHaveAttribute('data-pixel-ratio', '0.75');
  await chooseSceneSetting(page, '3Dの画質', 'standard');
  await expect(scene).toHaveAttribute('data-pixel-ratio', '1.5');
  expect(errors).toEqual([]);
});

test('frames held at 30 fps undo the step down and keep the quality ratio', async ({ page }) => {
  test.setTimeout(90_000);
  const { scene, errors, cap } = await enter(page, '');
  await cap(true);
  await expect(scene).toHaveAttribute('data-pixel-ratio', '1.25', { timeout: 10_000 });
  await expect(scene).toHaveAttribute('data-pixel-ratio', '1.5', { timeout: 10_000 });
  // Held (HOLD_MS, 10 s at first): no further step down in 6 s of the frames' clock.
  await page.evaluate(() => {
    const w = window as unknown as { suiClock: number; suiUntil: number };
    w.suiUntil = w.suiClock + 6_000;
  });
  await page.waitForFunction(() => {
    const w = window as unknown as { suiClock: number; suiUntil: number };
    return w.suiClock >= w.suiUntil;
  });
  await expect(scene).toHaveAttribute('data-pixel-ratio', '1.5');
  expect(errors).toEqual([]);
});

test('?resolution=fixed keeps the quality pixel ratio under slow frames', async ({ page }) => {
  test.setTimeout(60_000);
  const { scene, errors, slow } = await enter(page, '&resolution=fixed');
  await expect(scene).toHaveAttribute('data-resolution', 'fixed');
  await slow(true);
  await page.waitForTimeout(6_000);
  await expect(scene).toHaveAttribute('data-pixel-ratio', '1.5');
  expect(errors).toEqual([]);
});
