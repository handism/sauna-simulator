export type QualityMode = 'low' | 'standard' | 'high';
// duskLights: the five Blue hour accent lights, which cost every lit pixel. mirror: resolution of
// the water's planar reflection relative to the drawing buffer (0: the reflection probes only).
// temporal: blending with the previous frames while looking around (temporalAA.ts, about 0.3 ms at
// ratio 1.5). samples: the main pass's multisampling (hdrOutput.ts). minPixelRatio: how far
// dynamicResolution.ts may step down (null: its own share of pixelRatio, never below 1).
// idleFps and maxFps: the frames drawn of a still and of a moving view (frameRate.ts).
//
// `low` is the setting for weak GPUs, where a fanless or old laptop runs hot: shading is nearly
// all of a frame and follows the pixels, so it draws fewer of them, less often, and steps down
// further, also for a still view, while frames miss its lower rates.
export const QUALITY = {
  low: {
    pixelRatio: 0.75,
    minPixelRatio: 0.5,
    samples: 2,
    shadowSize: 0,
    duskLights: false,
    mirror: 0,
    temporal: false,
    idleFps: 20,
    maxFps: 30,
  },
  standard: {
    pixelRatio: 1.5,
    minPixelRatio: null,
    samples: 4,
    shadowSize: 1024,
    duskLights: true,
    mirror: 0.5,
    temporal: true,
    idleFps: 30,
    maxFps: Infinity,
  },
  high: {
    pixelRatio: 2,
    minPixelRatio: null,
    samples: 4,
    shadowSize: 2048,
    duskLights: true,
    mirror: 1,
    temporal: true,
    idleFps: 30,
    maxFps: Infinity,
  },
} as const;
