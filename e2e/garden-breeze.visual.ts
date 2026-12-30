import { expect, test } from '@playwright/test';
import { chooseSceneSetting } from './settings-controls';
import { rendererCaptureStyle } from './scene-capture';

// The garden's breeze (breeze.ts) from the rest area: six stills 0.35 s and a capture apart, in
// summer by day and dusk and in winter, for a look at what moves and by how much
// (docs/3d-qa/garden-breeze/). The config's reduced motion, which holds the garden still, is off here.
test.use({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 });

test('garden breeze', async ({ page }, info) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text());
  });
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.goto('?sound=off&view=3d&quality=standard&resolution=fixed&frameRate=full');
  await page.getByRole('button', { name: '入室する', exact: true }).click();
  const scene = page.locator('.sauna-3d-canvas');
  await expect(scene).toHaveAttribute('data-garden', 'ready', { timeout: 120_000 });
  for (const [stage, next] of [
    ['sauna', '水風呂へ'],
    ['water', '外気浴へ'],
  ]) {
    await expect(scene).toHaveAttribute('data-stage', stage);
    await page.getByRole('button', { name: next, exact: true }).click();
  }
  await expect(scene).toHaveAttribute('data-stage', 'totonou');
  await page.getByRole('button', { name: '景色だけ見る', exact: true }).click();
  for (const [season, lighting] of [
    ['summer', 'day'],
    ['summer', 'evening'],
    ['winter', 'day'],
  ]) {
    await chooseSceneSetting(page, '3Dの季節', season);
    await expect(scene).toHaveAttribute('data-season', season);
    await chooseSceneSetting(page, '3Dの時間帯', lighting);
    await expect(scene).toHaveAttribute('data-lighting', lighting);
    // Past the season's and the light's change, and the temporal history of the still view.
    await page.waitForTimeout(4500);
    for (let i = 0; i < 6; i++) {
      await scene.locator('canvas').screenshot({
        path: info.outputPath(`${season}-${lighting}-${i}.png`),
        style: rendererCaptureStyle,
      });
      await page.waitForTimeout(350);
    }
  }
  expect(errors).toEqual([]);
});
