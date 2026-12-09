import { describe, expect, it } from 'vitest';
import { createDownloadProgress, sceneAssetFiles } from './sceneAssets';

describe('createDownloadProgress', () => {
  const sizes = { 'a.glb': 300, 'b.bin': 100 };
  it('counts the received bytes of the given files against their built sizes', () => {
    const progress = createDownloadProgress(['a.glb', 'b.bin'], sizes);
    expect(progress.fraction()).toBe(0);
    progress.add('a.glb', 0);
    progress.add('a.glb', 150);
    expect(progress.fraction()).toBe(0.375);
    progress.add('b.bin', 100);
    progress.add('a.glb', 150);
    expect(progress.fraction()).toBe(1);
  });
  it('ignores other files and never counts a file past its size', () => {
    const progress = createDownloadProgress(['a.glb'], sizes);
    progress.add('b.bin', 100);
    progress.add('other.json', 50);
    expect(progress.fraction()).toBe(0);
    progress.add('a.glb', 1000);
    expect(progress.fraction()).toBe(1);
  });
  it('has no share when no size is known', () => {
    expect(createDownloadProgress(['unknown.glb'], sizes).fraction()).toBeNull();
    expect(createDownloadProgress([], sizes).fraction()).toBeNull();
  });
});

describe('sceneAssetFiles', () => {
  it('lists the model and the probes of the scenes asked for, all with built sizes', () => {
    const files = sceneAssetFiles(['day']);
    expect(files).toContain('sauna.glb');
    expect(files).toContain('probes/irradiance-day.bin');
    expect(files).toContain('probes/reflection-day.bin');
    expect(files).not.toContain('probes/irradiance-evening.bin');
    for (const name of sceneAssetFiles()) expect(__MODEL_SIZES__[name], name).toBeGreaterThan(0);
  });
});
