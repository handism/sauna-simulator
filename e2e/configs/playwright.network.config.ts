import { defineConfig } from '@playwright/test';
import base, { fromRoot } from '../../playwright.config';

export default defineConfig(base, {
  testMatch: '**/*.network.ts',
  timeout: 90_000,
  outputDir: fromRoot('test-results/network'),
  use: { trace: 'off', serviceWorkers: 'block', deviceScaleFactor: 1 },
});
