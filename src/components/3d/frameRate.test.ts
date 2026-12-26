import { describe, expect, it } from 'vitest';
import { SLOW_SHARE } from './dynamicResolution';
import { createFrameRate, HOLD_MS } from './frameRate';
import { QUALITY } from './quality';

const drawn = (rate: ReturnType<typeof createFrameRate>, hz: number, frames: number, from = 0) => {
  let count = 0;
  for (let i = 0; i < frames; i++) if (rate.draw(from + (i * 1000) / hz)) count++;
  return count;
};

describe('frame rate', () => {
  it('draws a still view at 30 fps on 60 and 120 Hz displays', () => {
    expect(drawn(createFrameRate(), 60, 60)).toBe(30);
    expect(drawn(createFrameRate(), 120, 120)).toBe(30);
  });

  it('draws the frame after a late one at 60 Hz', () => {
    const rate = createFrameRate();
    expect(rate.draw(0)).toBe(true);
    expect(rate.draw(20)).toBe(false);
    expect(rate.draw(33.4)).toBe(true);
    expect(rate.draw(50)).toBe(false);
  });

  it('draws every frame while held, and back to 30 fps after', () => {
    const rate = createFrameRate();
    rate.hold(0);
    expect(rate.full(HOLD_MS - 1)).toBe(true);
    expect(drawn(rate, 60, 60)).toBe(60);
    expect(rate.full(HOLD_MS)).toBe(false);
    expect(drawn(rate, 60, 60, 1000)).toBe(30);
  });

  it('draws at the rates set: 20 fps still and 30 moving for the low quality', () => {
    for (const hz of [60, 120]) {
      const rate = createFrameRate();
      rate.setRates(20, 30);
      expect(drawn(rate, hz, hz)).toBe(20);
      rate.hold(2000);
      expect(drawn(rate, hz, hz, 2000)).toBe(30);
      // Back to the standard's: every frame of a moving view.
      rate.setRates(30, Infinity);
      rate.hold(4000);
      expect(drawn(rate, hz, hz, 4000)).toBe(hz);
      expect(drawn(rate, hz, hz, 6000)).toBe(30);
    }
  });

  it("keeps the low quality's intervals within the dynamic resolution's budget on other displays", () => {
    for (const hz of [60, 75, 90, 100, 120, 144, 165])
      for (const [moving, fps] of [
        [false, QUALITY.low.idleFps],
        [true, QUALITY.low.maxFps],
      ] as const) {
        const rate = createFrameRate();
        rate.setRates(QUALITY.low.idleFps, QUALITY.low.maxFps);
        if (moving) rate.hold(0, 10_000);
        const mean = 10_000 / drawn(rate, hz, hz * 10);
        expect(mean, `${hz} Hz, moving ${moving}`).toBeLessThan((1000 / fps) * SLOW_SHARE);
      }
  });

  it('keeps the longest hold', () => {
    const rate = createFrameRate();
    rate.hold(0, 6000);
    rate.hold(100);
    expect(rate.full(5000)).toBe(true);
    expect(rate.full(6000)).toBe(false);
  });
});
