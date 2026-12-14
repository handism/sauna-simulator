import { expect, test } from '@playwright/test';
import { chooseSceneSetting } from './settings-controls';
import { rendererCaptureStyle, settleRenderer } from './scene-capture';

// One run of a before/after still comparison of the stove's stones and the open deck's boards
// (docs/3d-qa/stove-deck/): the stove by day, at dusk and night, the deck from the totonou deck ahead,
// down at the boards and to the side, by day and at dusk, and the plunge's view. Shot at DPR 2, as
// the detail is near and fine. The run label comes from REVIEW_RUN; REVIEW_STAGES (comma separated)
// limits the stages shot.
const run = process.env.REVIEW_RUN ?? 'after1';
test.use({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 2 });
test(`stove deck ${run}`, async ({ page, browser }, info) => {
  test.setTimeout(600_000);
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text());
  });
  await page.goto('?sound=off&view=3d&quality=standard&resolution=fixed&frameRate=full');
  await page.getByRole('button', { name: '入室する', exact: true }).click();
  const scene = page.locator('.sauna-3d-canvas');
  const canvas = scene.locator('canvas');
  await expect(scene).toHaveAttribute('data-garden', 'ready', { timeout: 120_000 });
  const capture = async (file: string) => {
    await settleRenderer(page);
    await canvas.screenshot({ path: info.outputPath(file), style: rendererCaptureStyle });
  };
  const look = async (yaw: number, pitch: number, shoot: () => Promise<void>) => {
    // Selecting a setting focuses the settings menu: return input to the look surface.
    await scene.focus();
    const press = async (key: string, times: number) => {
      for (let i = 0; i < times; i++) await page.keyboard.press(key);
    };
    await press(yaw < 0 ? 'ArrowLeft' : 'ArrowRight', Math.abs(yaw));
    await press(pitch < 0 ? 'ArrowDown' : 'ArrowUp', Math.abs(pitch));
    await shoot();
    await press(yaw < 0 ? 'ArrowRight' : 'ArrowLeft', Math.abs(yaw));
    await press(pitch < 0 ? 'ArrowUp' : 'ArrowDown', Math.abs(pitch));
  };
  // [season, lighting, view name, left(-)/right(+) key presses, up(+)/down(-) key presses] per stage.
  const shots = {
    sauna: [
      ['summer', 'day', 'stove', 0, -3],
      ['summer', 'day', 'front', 0, 0],
      ['summer', 'evening', 'stove', 0, -3],
      ['summer', 'night', 'stove', 0, -3],
    ],
    water: [['summer', 'day', 'front', 0, 0]],
    totonou: [
      ['summer', 'day', 'front', 0, 0],
      ['summer', 'day', 'down', 0, -3],
      ['summer', 'day', 'left', -5, -2],
      ['summer', 'evening', 'front', 0, 0],
      ['summer', 'night', 'down', 0, -3],
    ],
  } as const;
  const stages = process.env.REVIEW_STAGES ? process.env.REVIEW_STAGES.split(',') : undefined;
  for (const [stage, next] of [
    ['sauna', '水風呂へ'],
    ['water', '外気浴へ'],
    ['totonou', null],
  ] as const) {
    await expect(scene).toHaveAttribute('data-stage', stage);
    await page.getByRole('button', { name: '景色だけ見る', exact: true }).click();
    for (const [season, lighting, name, yaw, pitch] of stages && !stages.includes(stage) ? [] : shots[stage]) {
      if ((await scene.getAttribute('data-season')) !== season) {
        await chooseSceneSetting(page, '3Dの季節', season);
        await expect(scene).toHaveAttribute('data-season', season);
      }
      if ((await scene.getAttribute('data-lighting')) !== lighting) {
        await chooseSceneSetting(page, '3Dの時間帯', lighting);
        await expect(scene).toHaveAttribute('data-lighting', lighting);
      }
      await look(yaw, pitch, () => capture(`${stage}-${season}-${lighting}-${name}.png`));
    }
    await chooseSceneSetting(page, '3Dの季節', 'summer');
    await expect(scene).toHaveAttribute('data-season', 'summer');
    await page.getByRole('button', { name: '操作を表示', exact: true }).click();
    if (next) await page.getByRole('button', { name: next, exact: true }).click();
  }
  expect(errors).toEqual([]);
  await info.attach('stove-deck', {
    contentType: 'application/json',
    body: JSON.stringify({ run, browser: browser.version(), errors }),
  });
});
