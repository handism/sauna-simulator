import { expect, test } from '@playwright/test';
import { chooseSceneSetting } from './settings-controls';
import { rendererCaptureStyle, settleRenderer } from './scene-capture';

// Stills for a before/after comparison (docs/3d-qa/overcast-light/): the garden's light on a rainy or
// snowy day, and the falling snow in front of the lamplit wall at night, with clear views as controls.
// One test per stage, so they can run side by side (--fully-parallel --workers=3).
// OVERCAST_OUT is the folder the images go to (the test's own output by default).
test.use({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 });
// [season, lighting, weather, view name, left(-)/right(+) key presses, up(+)/down(-) key presses].
type Shot = [string, string, string, string, number, number];
const shots: Record<string, Shot[]> = {
  sauna: [
    ['summer', 'day', 'clear', 'front', 0, 0],
    ['summer', 'day', 'rain', 'front', 0, 0],
    ['summer', 'day', 'rain', 'right', 9, 0],
    ['winter', 'day', 'snow', 'front', 0, 0],
    ['winter', 'night', 'snow', 'front', 0, 0],
  ],
  water: [
    ['summer', 'day', 'clear', 'front', 0, 0],
    ['summer', 'day', 'rain', 'front', 0, 0],
    ['summer', 'day', 'rain', 'left', -9, 0],
    ['winter', 'day', 'snow', 'front', 0, 0],
    ['winter', 'night', 'snow', 'left', -9, 0],
  ],
  totonou: [
    ['summer', 'day', 'clear', 'front', 0, 0],
    ['summer', 'day', 'rain', 'front', 0, 0],
    ['summer', 'day', 'rain', 'left', -9, 0],
    ['summer', 'day', 'rain', 'back', 18, 0],
    ['summer', 'night', 'rain', 'left', -9, 0],
    ['autumn', 'day', 'rain', 'front', 0, 0],
    ['winter', 'day', 'snow', 'front', 0, 0],
    ['winter', 'day', 'snow', 'left', -9, 0],
    ['winter', 'evening', 'snow', 'left', -9, 0],
    ['winter', 'night', 'snow', 'left', -9, 0],
    ['winter', 'night', 'snow', 'front', 0, 0],
  ],
};
const NEXT = [
  ['sauna', '水風呂へ'],
  ['water', '外気浴へ'],
  ['totonou', ''],
] as const;
for (const stage of Object.keys(shots))
  test(`overcast light ${stage}`, async ({ page }, info) => {
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('console', (m) => {
      if (m.type() === 'error') errors.push(m.text());
    });
    await page.goto('?sound=off&view=3d&quality=standard&resolution=fixed&frameRate=full');
    await page.getByRole('button', { name: '入室する', exact: true }).click();
    const scene = page.locator('.sauna-3d-canvas');
    await expect(scene).toHaveAttribute('data-garden', 'ready', { timeout: 120_000 });
    for (const [current, next] of NEXT) {
      await expect(scene).toHaveAttribute('data-stage', current);
      if (current === stage) break;
      await page.getByRole('button', { name: next, exact: true }).click();
    }
    await page.getByRole('button', { name: '景色だけ見る', exact: true }).click();
    const press = async (key: string, times: number) => {
      for (let i = 0; i < times; i++) await page.keyboard.press(key);
    };
    for (const [season, lighting, weather, name, yaw, pitch] of shots[stage]) {
      if ((await scene.getAttribute('data-season')) !== season) {
        await chooseSceneSetting(page, '3Dの季節', season);
        await expect(scene).toHaveAttribute('data-season', season, { timeout: 30_000 });
      }
      if ((await scene.getAttribute('data-lighting')) !== lighting) {
        await chooseSceneSetting(page, '3Dの時間帯', lighting);
        await expect(scene).toHaveAttribute('data-lighting', lighting);
      }
      if ((await scene.getAttribute('data-weather')) !== weather) {
        await chooseSceneSetting(page, '天気', weather);
        await expect(scene).toHaveAttribute('data-weather', weather);
      }
      // Selecting a setting focuses the settings menu: return input to the look surface.
      await scene.focus();
      await press(yaw < 0 ? 'ArrowLeft' : 'ArrowRight', Math.abs(yaw));
      await press(pitch < 0 ? 'ArrowDown' : 'ArrowUp', Math.abs(pitch));
      await settleRenderer(page);
      const file = `${stage}-${season}-${lighting}-${weather}-${name}.png`;
      await scene.locator('canvas').screenshot({
        path: process.env.OVERCAST_OUT ? `${process.env.OVERCAST_OUT}/${file}` : info.outputPath(file),
        style: rendererCaptureStyle,
      });
      await press(yaw < 0 ? 'ArrowRight' : 'ArrowLeft', Math.abs(yaw));
      await press(pitch < 0 ? 'ArrowUp' : 'ArrowDown', Math.abs(pitch));
    }
    expect(errors).toEqual([]);
  });
