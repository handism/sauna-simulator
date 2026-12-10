import { fileURLToPath } from 'node:url';
import { defineConfig } from '@playwright/test';

// Playwright resolves relative paths from the config file that was loaded, and the other
// configs live in e2e/configs/: every path here is absolute from the repository root.
const root = fileURLToPath(new URL('.', import.meta.url));
export const fromRoot = (path: string) => fileURLToPath(new URL(path, new URL('.', import.meta.url)));

export default defineConfig({
  testDir: fromRoot('e2e'),
  testMatch: '**/*.e2e.ts',
  timeout: 90_000,
  workers: 1,
  // A sibling of the other configs' folders: the default test-results/ is wiped on every run.
  outputDir: fromRoot('test-results/e2e'),
  use: {
    channel: 'chrome',
    baseURL: 'http://127.0.0.1:4175/sauna-simulator/',
    viewport: { width: 1280, height: 800 },
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  webServer: {
    command: 'bun run preview -- --host 127.0.0.1 --port 4175 --strictPort',
    cwd: root,
    url: 'http://127.0.0.1:4175/sauna-simulator/',
    reuseExistingServer: false,
  },
});
