import { expect, test } from '@playwright/test';

// The smallest check that the 3D scene still loads and draws: it fails where a real visit would
// silently fall back to 2D (a module that throws, a shader that no longer links, a model that no
// longer parses). It is not an image or performance check. With a GPU it also walks the stages.
//
// `SMOKE_SWIFTSHADER=1` renders WebGL in software (SwiftShader). A frame there takes seconds, so the
// split warmup (one view and program group per step) does not finish within minutes and a click
// waits for frames: the software run prepares in one go (?warmup=off) and stops at the first drawn
// frame. It is not run in CI: GitHub's runner took about 4.5 minutes to get ready and then fell back
// to 2D under the production load limit (30 s after the last download).
const software = process.env.SMOKE_SWIFTSHADER === '1';
test.use({
  launchOptions: { args: software ? ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] : [] },
});

test('3D loads and draws without falling back to 2D', async ({ page }, info) => {
  test.setTimeout(software ? 300_000 : 90_000);
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text());
  });
  // Light quality draws no shadows or reflections: the fewest programs for software rendering.
  await page.goto(`?sound=off&view=3d&quality=low${software ? '&warmup=off' : ''}`);
  await page.getByRole('button', { name: '入室する', exact: true }).click();
  const scene = page.locator('.sauna-3d-canvas');
  await expect(scene).toHaveAttribute('data-load-ms', /\d+/, { timeout: software ? 240_000 : 30_000 });
  await expect(scene).toHaveAttribute('data-quality', 'low');
  await expect(page.locator('.sauna-3d-canvas canvas')).toHaveCount(1);
  if (!software)
    for (const [button, stage] of [
      ['水風呂へ', 'water'],
      ['外気浴へ', 'totonou'],
      ['もう一度サウナへ', 'sauna'],
    ]) {
      await page.getByRole('button', { name: button, exact: true }).click();
      await expect(scene).toHaveAttribute('data-stage', stage);
    }
  await expect(page.getByText('2Dで続けています')).toHaveCount(0);
  const dataset = await scene.evaluate((element) => ({ ...(element as HTMLElement).dataset }));
  await info.attach('scene-smoke', {
    body: JSON.stringify({ software, browser: page.context().browser()?.version(), dataset }, null, 1),
    contentType: 'application/json',
  });
  expect(Number(dataset.drawCalls)).toBeGreaterThan(0);
  expect(errors).toEqual([]);
});
