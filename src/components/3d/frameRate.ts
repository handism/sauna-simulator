// Idle frame rate: a still view draws at most 30 frames a second, a moving one (looking around, a
// stage's view, the löyly's steam) every frame the display gives; the low quality draws fewer of
// both (quality.ts idleFps, maxFps). The scene is watched more than
// turned, and every frame draws it whole (the water, the steam and the time of day move on), so a
// still view at the display's rate keeps the GPU busy for little: on a fanless laptop, warm.
//
// A frame is drawn once the rate's interval less SLACK_MS has passed since the last, so the display's frames
// are skipped evenly: every other at 60 Hz, three in four at 120 Hz.

export const IDLE_FPS = 30;
/** Under a frame at 120 Hz, so a late frame at 60 Hz still draws on the second. */
export const SLACK_MS = 6;
/**
 * The same for a moving view at a rate of its own: at 75 Hz every other frame (26.7 ms) must pass
 * for 30 fps, as every third (40 ms) reads as a slow GPU (dynamicResolution.ts).
 */
export const MOVING_SLACK_MS = 7;
/** How long a moving view keeps the full rate after it stops (the history of temporalAA.ts settles meanwhile). */
export const HOLD_MS = 1000;

export function createFrameRate() {
  let lastDrawn = -Infinity;
  let fullUntil = -Infinity;
  let idleMs = 1000 / IDLE_FPS;
  let fullMs = 0;
  return {
    /** The frames per second of a still view and of a moving one (Infinity: every frame of the display). */
    setRates(idleFps: number, maxFps: number) {
      idleMs = 1000 / idleFps;
      fullMs = 1000 / maxFps;
    },
    /** Draws every frame until `now + duration`. */
    hold(now: number, duration = HOLD_MS) {
      fullUntil = Math.max(fullUntil, now + duration);
    },
    /** Whether the frame at `now` is at the full rate (the moving view's). */
    full(now: number) {
      return now < fullUntil;
    },
    /** Whether to draw the frame at `now`; a drawn frame counts from `now`. */
    draw(now: number) {
      if (now - lastDrawn < (this.full(now) ? fullMs - MOVING_SLACK_MS : idleMs - SLACK_MS)) return false;
      lastDrawn = now;
      return true;
    },
  };
}
