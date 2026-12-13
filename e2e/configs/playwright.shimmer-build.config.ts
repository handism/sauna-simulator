import { defineConfig } from '@playwright/test';
import { fromRoot } from '../../playwright.config';
import visual from './playwright.visual.config';

// The look-around capture (resolution-shimmer.visual.ts) of another build: for a change no shader
// substitution can undo (generated geometry), the before runs serve the pre-change bundle from
// SHIMMER_BUILD_DIST and the after runs the current dist. Each run is one product capture; compare
// them with summarize_resolution_shimmer.py --baseline.
const dist = process.env.SHIMMER_BUILD_DIST;
const quote = (value: string) => `'${value.replaceAll("'", "'\\''")}'`;
// A single config object replaces the server; defineConfig(base, overrides) concatenates servers.
export default defineConfig({
  ...visual,
  testMatch: '**/resolution-shimmer.visual.ts',
  outputDir: fromRoot(`test-results/shimmer-build-${process.env.SHIMMER_BUILD_RUN ?? 'after1'}`),
  webServer: {
    ...(Array.isArray(visual.webServer) ? visual.webServer[0] : visual.webServer),
    command: `bun run preview -- ${dist ? `--outDir ${quote(dist)} ` : ''}--host 127.0.0.1 --port 4175 --strictPort`,
  },
});
