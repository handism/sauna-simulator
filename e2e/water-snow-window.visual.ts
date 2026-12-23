import { expect, test } from '@playwright/test';
import { chooseSceneSetting } from './settings-controls';
import { rendererCaptureStyle, settleRenderer } from './scene-capture';

// Stills for a before/after comparison (docs/3d-qa/water-snow-window/): the day lamp's image in the
// plunge seen looking down, the loose snow on the winter deck and the moss garden behind the
// courtyard wall's window. One test per stage, so they can run side by side.
test.use({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 });
// [season, lighting, view name, left(-)/right(+) key presses, up(+)/down(-) key presses] per stage.
type Shot = [string, string, string, number, number];
const shots: Record<string, Shot[]> = {
  water: [
    ['summer', 'day', 'front', 0, 0],
    ['summer', 'day', 'down', 0, -6],
    ['summer', 'evening', 'down', 0, -6],
  ],
  totonou: [
    ['summer', 'day', 'window', 34, 0],
    ['summer', 'evening', 'window', 34, 0],
    ['autumn', 'day', 'window', 34, 0],
    ['winter', 'day', 'window', 34, 0],
    ['winter', 'day', 'front', 0, 0],
    ['winter', 'day', 'left', -9, 0],
  ],
};
const NEXT = [
  ['sauna', '水風呂へ'],
  ['water', '外気浴へ'],
  ['totonou', ''],
] as const;
for (const stage of Object.keys(shots))
  test(`water, snow and window ${stage}`, async ({ page }, info) => {
    test.setTimeout(300_000);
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
    for (const [season, lighting, name, yaw, pitch] of shots[stage]) {
      if ((await scene.getAttribute('data-season')) !== season) {
        await chooseSceneSetting(page, '3Dの季節', season);
        await expect(scene).toHaveAttribute('data-season', season);
      }
      if ((await scene.getAttribute('data-lighting')) !== lighting) {
        await chooseSceneSetting(page, '3Dの時間帯', lighting);
        await expect(scene).toHaveAttribute('data-lighting', lighting);
      }
      // Selecting a setting focuses the settings menu: return input to the look surface.
      await scene.focus();
      await press(yaw < 0 ? 'ArrowLeft' : 'ArrowRight', Math.abs(yaw));
      await press(pitch < 0 ? 'ArrowDown' : 'ArrowUp', Math.abs(pitch));
      await settleRenderer(page);
      await scene.locator('canvas').screenshot({
        path: info.outputPath(`${stage}-${season}-${lighting}-${name}.png`),
        style: rendererCaptureStyle,
      });
      await press(yaw < 0 ? 'ArrowRight' : 'ArrowLeft', Math.abs(yaw));
      await press(pitch < 0 ? 'ArrowUp' : 'ArrowDown', Math.abs(pitch));
    }
    expect(errors).toEqual([]);
  });
