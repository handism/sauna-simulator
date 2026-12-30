import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'meshoptimizer/decoder';

import type { AmbientEnv, AudioEngine, Weather } from '../../hooks/useAudioEngine';
import { QUALITY, type QualityMode } from './quality';
// Replaces three's AgX curve with Blender's before any material compiles.
import './agx';
import { createLighting, sceneWeights, timeOfDay, type LightingMode } from './lighting';
import { createGlossyLights } from './glossyLights';
import { createWaterEffects } from './waterEffects';
import { addSpoutTrough } from './waterSpout';
import { createSteam, LIFETIME_SECONDS } from './steam';
import { createSteamHaze, hazeColor } from './steamHaze';
import { updateShimmer } from './heatShimmer';
import { addGardenDetails } from './gardenDetails';
import { closeTerrainSeams } from './terrainSeam';
import { IMPOSTOR_FILE } from './farForest';
import { gatherStrayCards, roundWoodlandCrowns } from './crownNormals';
import { createForestFloor, type CrownFootprint } from './forestFloor';
import { coverTrunkTips, shapeEvergreenCones, splitEvergreenWoodland } from './evergreenWoodland';
import { addSpringFlowers } from './springFlowers';
import { createSeasonColors, type Season } from './season';
import { updateSeasonLight } from './seasonalLight';
import { createSeasonProbes, type ProbeSeason } from './seasonalProbes';
import { createRain } from './rain';
import { applyRainWetness, DECK_LEVEL, deckMirrorSurface } from './rainWetness';
import { createFrameMetrics } from './frameMetrics';
import {
  createDownloadProgress,
  createModelFetch,
  fetchSceneAssets,
  MODEL_BASE,
  sceneAssetFiles,
  type ProbeFiles,
} from './sceneAssets';
import { PROBE_KINDS, PROBE_SCENES, probeSceneFile, scenesBetween } from './probeScenes';
import { LOAD_STALL_MS } from './loadDeadline';
import { attachLookControls } from './lookControls';
import { COURTYARD_BOX, disposeTree, exposePlungeSides, exposeSteppingStones, prepareModel } from './modelMaterials';
import { applyIrradiance, createProbeTextures } from './irradiance';
import { addCourtyardPlant } from './courtyardPlant';
import { createDeckIrradiance, isolateDeckReceivers } from './deckIrradiance';
import { createRoomIrradiance, isolateRoomReceivers } from './roomIrradiance';
import { applyReflection } from './reflection';
import { applyGlass } from './glass';
import { INTERIOR_BOX } from './interiorLights';
import { addSideImages, applyRefraction, SIDE_IMAGE_LAYER } from './refraction';
import { applyCaustics, causticLight } from './caustics';
import { applyWaterline } from './waterline';
import { applyPoolTiles } from './poolTiles';
import { applyWaterBottom } from './waterBottom';
import { createHdrOutput, createRenderer, type RenderStats } from './hdrOutput';
import { createBreeze } from './breeze';
import { createDepthPrepass } from './depthPrepass';
import { createMirrorUniforms, createPlanarReflection, type PlanarReflection } from './planarReflection';
import { createShadowMask } from './shadowMask';
import { BUDGET_MS, createDynamicResolution } from './dynamicResolution';
import { createFrameRate } from './frameRate';
import { startSceneWarmup } from './sceneWarmup';
import { addWinterTwigs } from './winterTwigs';
import { WarmupInterrupted } from './warmupScheduler';

class ShaderCompilationError extends Error {}

export interface SceneProps {
  audio: AudioEngine;
  quality: QualityMode;
  stage: AmbientEnv;
  lightingMode: LightingMode;
  weather?: Weather;
  season?: Season;
  /** Date.now() of entering; automatic lighting follows the time since (the mount when absent). */
  enteredAt?: number;
  loylyEvents: EventTarget;
  onReady: () => void;
  onError: () => void;
  /** Whether the garden that follows the ready scene is still loading. */
  onGardenLoading?: (loading: boolean) => void;
  /**
   * Each piece of a download while loading (SceneMode.tsx counts its deadline from the last), with
   * the share of the scene's bytes received (null when unknown).
   */
  onProgress?: (fraction: number | null) => void;
  /** Each piece of the garden's downloads after the ready scene, with the share of its bytes. */
  onGardenProgress?: (fraction: number | null) => void;
}

const STEAM_LAYER = 1;
const STAGES: AmbientEnv[] = ['sauna', 'water', 'totonou'];

const STAGE_LABELS: Record<AmbientEnv, string> = { sauna: 'サウナ', water: '水風呂', totonou: '外気浴' };

// stageViews overrides the review anchors with seated product positions where provided.
// Entering a stage looks this much lower (radians)
// so its subject clears the stage dock along the bottom of the screen: the stove, the water around
// the seat, and in the rest area the scenery below the pergola beam that crossed the stage heading.
// ?camera=review keeps the review cameras as they are, for the captures paired with Cycles renders.
const STAGE_PITCH: Record<AmbientEnv, number> = { sauna: -0.18, water: -0.24, totonou: -0.18 };
// The deck's mirror (rainWetness.ts) at this fraction of the water's (quality.ts): the wet film
// blurs it, and the puddles are small.
const DECK_MIRROR_SCALE = 0.5;

export default function SaunaScene({
  quality,
  audio,
  stage,
  lightingMode,
  weather = 'clear',
  season = 'summer',
  enteredAt,
  loylyEvents,
  onReady,
  onError,
  onGardenLoading,
  onProgress,
  onGardenProgress,
}: SceneProps) {
  const host = useRef<HTMLDivElement>(null);
  // A ref: a new callback must not restart the scene.
  const gardenLoadingRef = useRef(onGardenLoading);
  useLayoutEffect(() => {
    gardenLoadingRef.current = onGardenLoading;
  }, [onGardenLoading]);
  const progressRef = useRef(onProgress);
  useLayoutEffect(() => {
    progressRef.current = onProgress;
  }, [onProgress]);
  const gardenProgressRef = useRef(onGardenProgress);
  useLayoutEffect(() => {
    gardenProgressRef.current = onGardenProgress;
  }, [onGardenProgress]);
  const qualityRef = useRef(quality);
  const applyQualityRef = useRef<(() => void) | null>(null);
  useLayoutEffect(() => {
    qualityRef.current = quality;
    applyQualityRef.current?.();
  }, [quality]);
  const stageRef = useRef(stage);
  const lightingRef = useRef(lightingMode);
  useLayoutEffect(() => {
    lightingRef.current = lightingMode;
  }, [lightingMode]);
  const seasonRef = useRef(season);
  useLayoutEffect(() => {
    seasonRef.current = season;
  }, [season]);
  const weatherRef = useRef(weather);
  useLayoutEffect(() => {
    weatherRef.current = weather;
  }, [weather]);
  // Kept across 2D/3D switches by the session, so a remounted scene resumes the same time of day.
  const [mountedAt] = useState(Date.now);
  const enteredAtRef = useRef(enteredAt ?? mountedAt);
  useLayoutEffect(() => {
    enteredAtRef.current = enteredAt ?? mountedAt;
  }, [enteredAt, mountedAt]);
  const setViewRef = useRef<((next: AmbientEnv) => void) | null>(null);
  useLayoutEffect(() => {
    stageRef.current = stage;
    setViewRef.current?.(stage);
  }, [stage]);
  useEffect(() => {
    const element = host.current!;
    const targetTime = () => timeOfDay(lightingRef.current, (Date.now() - enteredAtRef.current) / 1000);
    const targetRain = () => (weatherRef.current === 'rain' ? 1 : 0);
    const targetSnow = () => (weatherRef.current === 'snow' ? 1 : 0);
    const groundSnow = () => (seasonRef.current === 'winter' ? 1 : 0);
    // Metrics for browser tests. Skip unchanged values so the render loop does not mutate the DOM every frame.
    const setData = (key: string, value: string) => {
      if (element.dataset[key] !== value) element.dataset[key] = value;
    };
    let renderer: THREE.WebGLRenderer;
    try {
      renderer = createRenderer();
    } catch {
      onError();
      return;
    }
    // A failed linked program cannot produce a complete scene. three otherwise logs and
    // continues drawing; let the owner stop the scene and preserve the 2D session instead.
    renderer.debug.onShaderError = () => {
      throw new ShaderCompilationError('WebGL shader linking failed');
    };
    let disposed = false;
    let failed = false;
    let ready = false;
    const abort = new AbortController();
    const fail = () => {
      if (disposed || failed) return;
      failed = true;
      ready = false;
      abort.abort();
      clearTimeout(timeout);
      renderer.setAnimationLoop(null);
      audio.setSpatialPose(null);
      onError();
    };
    // A slow connection still loads while its downloads keep arriving; a stalled one fails.
    let timeout = window.setTimeout(fail, LOAD_STALL_MS);
    let lastProgress = performance.now();
    // The bytes of the files the scene needs before it draws, then of the garden's (after ready).
    let download = createDownloadProgress([]);
    const progress = (name: string, bytes: number) => {
      if (disposed || failed) return;
      download.add(name, bytes);
      if (ready) {
        gardenProgressRef.current?.(download.fraction());
        return;
      }
      lastProgress = performance.now();
      clearTimeout(timeout);
      timeout = window.setTimeout(fail, LOAD_STALL_MS);
      progressRef.current?.(download.fraction());
    };
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(65, 1, 0.05, 250);
    // The sauna room's exposure (lighting.ts ROOM_DUSK_EXPOSURE) while the camera is in it.
    const indoor = () => (INTERIOR_BOX.containsPoint(camera.position) ? 1 : 0);
    camera.rotation.order = 'YXZ';
    renderer.shadowMap.enabled = true;
    // Raw depth for the soft shadow filter in softShadows.ts.
    renderer.shadowMap.type = THREE.BasicShadowMap;
    // Same view transform as the source Cycles renders (AgX, look None; Blender's curve, agx.ts).
    renderer.toneMapping = THREE.AgXToneMapping;
    element.appendChild(renderer.domElement);
    // Transparent surfaces blend in scene-linear light, tone mapped once (hdrOutput.ts).
    const output = createHdrOutput(renderer);
    const waterTime = { value: 0 };
    // The garden's plants sway (breeze.ts), in every pass that draws them.
    const breeze = createBreeze();
    const prepass = createDepthPrepass(waterTime, breeze.uniform);
    // The lit pass reads its shadows from a half-resolution mask (needs the float targets of HDR output).
    const shadowMask = output.hdr ? createShadowMask(renderer, waterTime, breeze.uniform) : null;
    // The quality drawn, which trails the chosen one while its programs compile.
    let applied = qualityRef.current;
    const masked = () => shadowMask !== null && QUALITY[applied].shadowSize > 0;
    const lighting = createLighting(scene, renderer);
    // The water's mirror needs the linear HDR pass; without it the water keeps the probes.
    const mirrorUniforms = createMirrorUniforms();
    let mirror: PlanarReflection | null = null;
    const mirrorState = [0, 0, 0, 0, 0, 0];
    // The deck's mirror for the wet deck and stones, drawn while it rains (rainWetness.ts). Its
    // image keeps the moving grass and stream still (no motion key): the film blurs it anyway.
    const deckMirrorUniforms = createMirrorUniforms();
    let deckMirror: PlanarReflection | null = null;
    const deckMirrorState = [0, 0, 0, 0, 0];
    const deckSurface = deckMirrorSurface();
    const seasonColors = createSeasonColors();
    const forestFloor = createForestFloor();
    // Follows the rain's weight: the surfaces dry as it eases off (rainWetness.ts).
    const wetness = { value: 0 };
    // The caustics under the water fade with the sun: by dusk, at night and under an overcast.
    const caustics = { value: 1 };
    let gardenAdded = 0;
    let qualityIndex = 0;
    const steam = createSteam();
    // The vapor a löyly leaves in the room (steamHaze.ts) and the heat haze over the stove (heatShimmer.ts).
    const haze = output.haze ? createSteamHaze(output.haze) : null;
    let loylyAt = -Infinity;
    const imageSize = new THREE.Vector2();
    // Only the main camera sees the steam: it rises by the stove inside the room, out of the water's
    // mirror, which would otherwise redraw every frame of a löyly (planarReflection.ts).
    steam.points.layers.set(STEAM_LAYER);
    camera.layers.enable(STEAM_LAYER);
    scene.add(steam.points);
    // Like the steam, the main camera alone sees the rain: in the mirror it would redraw every frame.
    const rain = createRain('rain', lighting.irradiance, lighting.duskLounge);
    const snow = createRain('snow', lighting.irradiance, lighting.duskLounge);
    for (const fall of [rain, snow]) {
      fall.mesh.layers.set(STEAM_LAYER);
      scene.add(fall.mesh);
    }
    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
    const onLoyly = () => {
      if (!ready || stageRef.current !== 'sauna') return;
      const now = performance.now();
      steam.start(now);
      haze?.start();
      loylyAt = now;
      frameRate?.hold(now, LIFETIME_SECONDS * 1000);
    };
    loylyEvents.addEventListener('loyly', onLoyly);
    const metrics = createFrameMetrics(element);
    // The pixel ratio steps down from the quality's while frames miss its rate (dynamicResolution.ts);
    // ?resolution=fixed keeps the quality's, for frame cost measurements at a set ratio.
    const query = new URLSearchParams(window.location.search);
    const resolution = query.get('resolution') === 'fixed' ? null : createDynamicResolution(1);
    setData('resolution', resolution ? 'auto' : 'fixed');
    // A still view draws at the quality's lower rate (frameRate.ts); ?frameRate=full draws every
    // frame, for frame cost measurements and tests that drive the animation frames themselves.
    const frameRate = query.get('frameRate') === 'full' ? null : createFrameRate();
    setData('frameRate', frameRate ? 'auto' : 'full');
    const reviewCamera = query.get('camera') === 'review';
    setData('camera', reviewCamera ? 'review' : 'stage');
    // ?temporal=off draws each frame on its own (temporalAA.ts), for comparisons.
    const temporal = query.get('temporal') !== 'off';
    // The first draws of the heavy programs are spread over frames, drawing only into internal
    // targets meanwhile (sceneWarmup.ts): without a Metal shader cache (a first visit, a browser or
    // OS update) the single first draw held the page, 2D included, for about 15 s. The whole takes
    // about a tenth longer (docs/3d-qa/compile-batches/). It needs the HDR target, as a direct draw
    // into the canvas would show partial images. ?warmup=off draws all at once, for comparisons.
    const warmupMode = query.get('warmup') !== 'off' && output.hdr ? 'split' : 'off';
    setData('warmup', warmupMode);
    // While warming the render loop, views and sizes wait; a quality or view chosen meanwhile
    // starts the warmup over for it (`settings` counts those).
    let warming = false;
    let settings = 0;
    let resizePending = false;
    let viewPending = false;
    let restoreWarmup = () => {};
    const applyQuality = () => {
      settings++;
      applied = qualityRef.current;
      const preset = QUALITY[applied];
      const largest = Math.min(window.devicePixelRatio, preset.pixelRatio);
      resolution?.reset(largest, preset.minPixelRatio);
      frameRate?.setRates(preset.idleFps, preset.maxFps);
      output.setSamples(preset.samples);
      renderer.setPixelRatio(resolution?.pixelRatio ?? largest);
      lighting.setShadowSize(preset.shadowSize);
      lighting.setDuskLights(preset.duskLights);
      mirror?.setScale(preset.mirror);
      deckMirror?.setScale(preset.mirror * DECK_MIRROR_SCALE);
      output.setTemporal(temporal && preset.temporal);
      setData('temporal', output.hdr && temporal && preset.temporal ? 'on' : 'off');
      qualityIndex++;
      metrics.reset();
      setData('quality', applied);
      setData('pixelRatio', String(renderer.getPixelRatio()));
    };
    // A quality's light and shadow counts need other programs, and three waits for the driver when
    // a program is first drawn (about 0.4 s for the scene's). Once the scene draws, the old quality
    // keeps drawing while the new one's programs compile off the render loop; the latest wins.
    let qualityRequest = 0;
    applyQualityRef.current = () => {
      const request = ++qualityRequest;
      if (!ready) return applyQuality();
      const preset = QUALITY[qualityRef.current];
      let compiled: Promise<void>;
      try {
        compiled = lighting.withQuality(preset.shadowSize, preset.duskLights, () =>
          output.compile(scene, camera, scene),
        );
      } catch {
        return fail();
      }
      void compiled
        .catch(() => fail())
        .then(() => {
          if (request === qualityRequest && !disposed && !failed) applyQuality();
        });
    };
    applyQuality();
    const resize = () => {
      // A new size clears the canvas, which keeps the last full image while warming.
      if (warming) {
        resizePending = true;
        return;
      }
      const { width, height } = element.getBoundingClientRect();
      renderer.setSize(width, height);
      camera.aspect = width / Math.max(1, height);
      camera.updateProjectionMatrix();
    };
    const observer = new ResizeObserver(resize);
    observer.observe(element);
    resize();
    const lost = (event: Event) => {
      event.preventDefault();
      fail();
    };
    renderer.domElement.addEventListener('webglcontextlost', lost);
    // A key's step is not blended with the view before it (temporalAA.ts).
    const look = attachLookControls(element, camera, () => output.resetTemporal());
    let releaseProbes = () => {};
    // The probe scenes fetched so far; the time of day waits for the ones it needs (lightingTime).
    let probeFiles: ProbeFiles | null = null;
    const lightingTime = (immediate: boolean) => {
      const target = targetTime();
      const loaded = scenesBetween(immediate ? target : lighting.time, target).every((scene) =>
        probeFiles?.loaded.has(scene),
      );
      return loaded ? target : lighting.time;
    };
    // Parsed gardens not yet in the scene still hold GPU programs and geometry on exit.
    const gardenScenes: THREE.Object3D[] = [];
    const start = performance.now();
    async function load() {
      try {
        const get = createModelFetch(abort.signal, progress);
        // Only the probes of the time of day shown at first; the rest follow the ready scene.
        const firstScenes = scenesBetween(targetTime(), targetTime());
        download = createDownloadProgress(sceneAssetFiles(firstScenes));
        const { definition, model, probes: files, deck, room } = await fetchSceneAssets(get, firstScenes);
        if (disposed || failed) return;
        probeFiles = files;
        // Throws on a layout mismatch before the model is parsed.
        const probes = createProbeTextures(files.irradiance, files.reflection);
        releaseProbes = probes.dispose;
        const deckLight = createDeckIrradiance(deck.header, deck.buffer);
        releaseProbes = () => {
          probes.dispose();
          deckLight.dispose();
        };
        const roomLight = createRoomIrradiance(room.header, room.buffer);
        releaseProbes = () => {
          probes.dispose();
          deckLight.dispose();
          roomLight.dispose();
        };
        probes.apply(lighting.irradiance);
        setData('irradianceProbes', String(probes.probes));
        // The outdoor grids of the chosen season, once fetched (seasonalProbes.ts).
        const seasonProbes = createSeasonProbes(get);
        let probeSeason: Season = 'summer';
        const updateSeasonProbes = () => {
          const season = seasonRef.current;
          const files = seasonProbes.files(season);
          const next = files ? season : 'summer';
          if (next !== probeSeason) {
            try {
              probes.setSeason(files);
              probeSeason = next;
            } catch {
              seasonProbes.reject(season as ProbeSeason);
              probes.setSeason(null);
              probeSeason = 'summer';
            }
            output.resetTemporal();
            setData('seasonProbes', probeSeason);
          }
          return probeSeason !== 'summer' && probeSeason === season;
        };
        let seasonRebaked = false;
        const gltf = await new GLTFLoader().setMeshoptDecoder(MeshoptDecoder).parseAsync(model, MODEL_BASE);
        if (disposed || failed) {
          disposeTree(gltf.scene);
          return;
        }
        // Material counts add up over the scene and the garden loaded after it.
        const counts: Record<string, number> = {};
        const count = (key: string, value: number) => {
          counts[key] = (counts[key] ?? 0) + value;
          setData(key, String(counts[key]));
        };
        const prepare = (root: THREE.Object3D) => {
          count('deckIrradianceTriangles', isolateDeckReceivers(root));
          count('roomIrradianceTriangles', isolateRoomReceivers(root));
          count('plungeOuterTriangles', exposePlungeSides(root));
          const stats = prepareModel(root);
          // Before the seasons: the autumn leaves lie on the forest floor too.
          count('forestFloorMaterials', forestFloor.apply(root));
          seasonColors.add(root, seasonRef.current);
          count(
            'wetMaterials',
            applyRainWetness(root, wetness, output.hdr ? { uniforms: deckMirrorUniforms, time: waterTime } : undefined),
          );
          const refraction = applyRefraction(root, definition.water.center[1]);
          count('refractionMaterials', refraction.materials);
          count('refractionTriangles', refraction.triangles);
          count('causticMaterials', applyCaustics(root, caustics));
          count('poolTileMaterials', applyPoolTiles(root));
          count('waterlineMaterials', applyWaterline(root, definition.water.center[1]));
          count('glassMeshes', applyGlass(root, lighting.irradiance));
          count('irradianceMaterials', applyIrradiance(root, lighting.irradiance));
          count('deckIrradianceMaterials', deckLight.apply(root));
          count('roomIrradianceMaterials', roomLight.apply(root));
          count('reflectionMaterials', applyReflection(root, lighting.irradiance));
          count('waterBottomMaterials', applyWaterBottom(root));
          for (const [key, value] of Object.entries(stats)) count(key, value);
          return refraction.triangles;
        };
        addSpringFlowers(gltf.scene);
        setData('spoutTrough', String(addSpoutTrough(gltf.scene, definition.water.spout[0])));
        // Before the garden details, which sink the split stepping stones and shade them.
        setData('steppingStoneTriangles', String(exposeSteppingStones(gltf.scene)));
        setData('terrainSeamTriangles', String(closeTerrainSeams(gltf.scene)));
        const gardenDetails = addGardenDetails(gltf.scene);
        setData('courtyardPlantTriangles', String(addCourtyardPlant(gltf.scene)));
        setData('tuckedGrass', String(gardenDetails.tuckedGrass));
        setData('sunkSteppingStones', String(gardenDetails.sunkSteppingStones));
        setData('settledProps', String(gardenDetails.settledProps));
        setData('meadowBlades', String(gardenDetails.meadowBlades));
        setData('meadowTufts', String(gardenDetails.meadowTufts));
        prepare(gltf.scene);
        gardenDetails.finishPreparation();
        gardenDetails.update(0, seasonRef.current, lighting.time, weatherRef.current, reducedMotion.matches);
        lighting.irradiance.suiAirColor.value.copy(gardenDetails.airColor);
        lighting.irradiance.suiAirGlow.value.copy(gardenDetails.airGlow);
        const waterEffects = createWaterEffects(definition.water, lighting.irradiance, mirrorUniforms, waterTime);
        // After every material change: the mirrored images copy the finished materials.
        const sideImages = addSideImages(gltf.scene, definition.water.center[1], waterEffects.time);
        setData('sideImageMeshes', String(sideImages.meshes));
        count('breezeMeshes', breeze.add(gltf.scene));
        count('prepassMeshes', prepass.add(gltf.scene));
        count('shadowMaskMeshes', shadowMask?.add(gltf.scene) ?? 0);
        setData('sideImageTriangles', String(sideImages.triangles));
        camera.layers.enable(SIDE_IMAGE_LAYER);
        scene.add(gltf.scene);
        // Like the steam: the foam and drops at the spout would redraw the mirror every frame.
        for (const object of waterEffects.mainOnly) object.layers.set(STEAM_LAYER);
        scene.add(waterEffects.group);
        // Seen only in the water's mirror, like the source's glossy-only area lights.
        const glossyLights = createGlossyLights();
        scene.add(glossyLights.mesh);
        if (output.hdr) {
          mirror = createPlanarReflection(
            renderer,
            definition.water.center[1],
            mirrorUniforms,
            (view, width, height) => {
              if (!masked()) return () => {};
              shadowMask!.render(scene, view, width, height, 'mirror');
              return () => shadowMask!.end();
            },
          );
          mirror.setScale(QUALITY[applied].mirror);
          // Clipped just above the deck's top (and the paving's, 3 mm higher), which lie in the plane.
          deckMirror = createPlanarReflection(
            renderer,
            DECK_LEVEL,
            deckMirrorUniforms,
            (view, width, height) => {
              if (!masked()) return () => {};
              shadowMask!.render(scene, view, width, height, 'mirror');
              return () => shadowMask!.end();
            },
            DECK_LEVEL + 0.01,
          );
          deckMirror.setScale(QUALITY[applied].mirror * DECK_MIRROR_SCALE);
        }
        const forward = new THREE.Vector3();
        const upVector = new THREE.Vector3();
        const pose = {
          position: [0, 0, 0],
          forward: [0, 0, -1],
          up: [0, 1, 0],
          stove: definition.stove,
          water: definition.water.spout,
        };
        const updateAudio = () => {
          camera.position.toArray(pose.position);
          camera.getWorldDirection(forward).toArray(pose.forward);
          upVector.set(0, 1, 0).applyQuaternion(camera.quaternion).toArray(pose.up);
          audio.setSpatialPose(pose);
        };
        // Counts of the scene pass, without the tone mapping pass; the mirror pass separately.
        const recordRenderInfo = ({ calls, triangles }: RenderStats) => {
          setData('drawCalls', String(calls));
          setData('triangles', String(triangles));
        };
        const drawingSize = new THREE.Vector2();
        const draw = () => {
          seasonRebaked = updateSeasonProbes();
          updateSeasonLight(lighting.irradiance, seasonRef.current, seasonRebaked);
          setData('sideImagesShown', String(sideImages.update(camera)));
          if (mirror) {
            // What else the reflection shows changing: lighting and the quality's lights.
            // Automatic lighting moves every frame while it changes scene; a step of 0.002 (0.36 s
            // of it, well under a percent of any light) keeps the reflection from being redrawn
            // each frame.
            mirrorState[0] = Math.round(lighting.time * 500) / 500;
            glossyLights.update(lighting.irradiance.suiIrradianceEvening.value, 1 - lighting.clouds);
            mirrorState[1] = qualityIndex;
            mirrorState[2] = gardenAdded;
            mirrorState[4] =
              (seasonRef.current === 'spring'
                ? 3
                : seasonRef.current === 'winter'
                  ? 2
                  : seasonRef.current === 'autumn'
                    ? 1
                    : 0) + (seasonRebaked ? 4 : 0);
            // The overcast in the same steps (its approach lasts a few seconds).
            mirrorState[3] = Math.round(lighting.clouds * 500) / 500;
            const reflected = mirror.render(scene, camera, waterEffects.surface, mirrorState);
            // Counts of the last mirror pass; frames that keep its image add no draws.
            setData('mirrorCalls', String(reflected.calls));
            setData('mirrorTriangles', String(reflected.triangles));
            setData('mirrorSize', mirror.size);
          }
          if (deckMirror) {
            if (lighting.rain > 0.001) {
              for (let i = 0; i < deckMirrorState.length; i++) deckMirrorState[i] = mirrorState[i];
              const reflected = deckMirror.render(scene, camera, deckSurface, deckMirrorState);
              setData('deckMirrorCalls', String(reflected.calls));
            } else {
              deckMirrorUniforms.suiMirrorAmount.value = 0;
              setData('deckMirrorCalls', '0');
            }
            setData('deckMirrorSize', lighting.rain > 0.001 ? deckMirror.size : '0x0');
          }
          // The shadows at half resolution (shadowMask.ts), read by the lit pass.
          if (masked()) {
            renderer.getDrawingBufferSize(drawingSize);
            shadowMask!.render(scene, camera, drawingSize.x, drawingSize.y);
          }
          const stats = output.render(scene, camera);
          shadowMask?.end();
          return stats;
        };
        const placeCamera = (next: AmbientEnv) => {
          const view = (!reviewCamera && definition.stageViews?.[next]) || definition.views[next];
          camera.position.fromArray(view.position);
          camera.lookAt(new THREE.Vector3().fromArray(view.target));
          if (!reviewCamera) camera.rotation.x += STAGE_PITCH[next];
          camera.fov = view.fov;
          camera.updateProjectionMatrix();
        };
        const setView = (next: AmbientEnv) => {
          placeCamera(next);
          updateAudio();
          steam.stop();
          look.cancel();
          output.resetTemporal();
          resolution?.settle();
          metrics.reset();
          setData('stage', next);
          lighting.update(lightingTime(true), 0, true, targetRain(), targetSnow(), groundSnow(), indoor());
          try {
            recordRenderInfo(draw());
          } catch {
            fail();
          }
        };
        // Every material's programs, compiled together off the main thread where the browser can:
        // drawn first, each waited for the driver in turn (about 0.5 s on load). Again if the
        // quality changed meanwhile. Chrome finished them in about 0.4 s, about 0.9 s while
        // another page drew WebGL, and not for 19 s before this page drew while DevTools
        // screencast such a page (a Playwright trace), so the first draw waits for the rest
        // after a second (docs/3d-qa/load-compile/).
        // Prepares the heavy programs under `root` from every stage's view, the entry's first, into
        // internal targets only. The audio, the metrics and the canvas see none of it (no setView()).
        // The lighting holds still meanwhile and the camera returns to where it was.
        let mirrorWarmups = 0;
        const warm = async (root: THREE.Object3D, part: 'body' | 'garden', deadline: number | (() => number)) => {
          const generation = settings;
          const entry = stageRef.current;
          const saved = { position: camera.position.clone(), quaternion: camera.quaternion.clone(), fov: camera.fov };
          look.cancel();
          lighting.update(lightingTime(true), 0, true, targetRain(), targetSnow(), groundSnow(), indoor());
          warming = true;
          setData('warming', part);
          // A finished step of the body is progress: the load's deadline counts from the last one,
          // so a slow first compile goes on while a stalled one still fails. A step that itself
          // outlasted the deadline is not (its synchronous wait kept the timers from firing).
          const stepped = () => {
            if (part === 'body' && performance.now() < lastProgress + LOAD_STALL_MS) progress('', 0);
          };
          const run = startSceneWarmup(
            {
              renderer,
              root,
              views: [entry, ...STAGES.filter((each) => each !== entry)],
              pose: (next) => {
                placeCamera(next);
                sideImages.update(camera);
                scene.updateMatrixWorld();
              },
              passOptions: () => ({
                mainLayers: camera.layers,
                mirrorEnabled: mirror !== null && QUALITY[applied].mirror > 0,
                shadowMaskEnabled: masked(),
                waterLevel: definition.water.center[1],
              }),
              draw: (pass) => {
                if (pass === 'mirror') {
                  // A state of its own each time: the mirror keeps no image from the warmup.
                  const drawn = mirror!.render(scene, camera, waterEffects.surface, [--mirrorWarmups]).rendered;
                  mirror!.drain();
                  if (drawn) stepped();
                  return drawn;
                }
                try {
                  if (masked()) {
                    renderer.getDrawingBufferSize(drawingSize);
                    shadowMask!.render(scene, camera, drawingSize.x, drawingSize.y);
                  }
                  output.warm(scene, camera);
                } finally {
                  shadowMask?.end();
                }
                output.drain();
                stepped();
                return true;
              },
            },
            {
              signal: abort.signal,
              deadline,
              isCurrent: () => settings === generation,
              restore: () => {
                camera.position.copy(saved.position);
                camera.quaternion.copy(saved.quaternion);
                camera.fov = saved.fov;
                camera.updateProjectionMatrix();
                // A shadow drawn meanwhile may have missed the hidden materials.
                lighting.refreshShadows();
                warming = false;
                setData('warming', 'none');
              },
            },
          );
          restoreWarmup = run.restore;
          try {
            return await run.finished;
          } finally {
            restoreWarmup = () => {};
          }
        };
        // What waited for the warmup, before the next full draw.
        const settle = () => {
          if (resizePending) {
            resizePending = false;
            resize();
          }
          output.resetTemporal();
          if (viewPending) {
            viewPending = false;
            setView(stageRef.current);
          }
        };
        let warmupRestarts = 0;
        for (;;) {
          for (let compiled: QualityMode | null = null; compiled !== applied;) {
            compiled = applied;
            await output.compile(scene, camera, scene, 1000);
            if (disposed || failed) return;
          }
          if (warmupMode !== 'split') break;
          const began = performance.now();
          try {
            const result = await warm(scene, 'body', () => lastProgress + LOAD_STALL_MS);
            setData('warmupSteps', String(result.steps));
            setData('warmupUndrawn', String(result.undrawn));
            setData('warmupMs', String(Math.round(performance.now() - began)));
            setData('warmupViewMs', result.viewMs.join());
            break;
          } catch (error) {
            if (disposed || failed) return;
            if (error instanceof ShaderCompilationError) throw error;
            // Missing program information: the first draw waits for the driver, as without.
            if (!(error instanceof WarmupInterrupted)) {
              setData('warmup', 'fallback');
              break;
            }
            if (error.reason !== 'superseded') return fail();
            setData('warmupRestarts', String(++warmupRestarts));
          }
        }
        if (warmupMode === 'split') settle();
        setViewRef.current = (next) => {
          if (!warming) return setView(next);
          viewPending = true;
          settings++;
        };
        setView(stageRef.current);
        if (disposed || failed) return;
        steam.points.position.fromArray(definition.stove);
        const firstFrame = draw();
        ready = true;
        clearTimeout(timeout);
        setData('loadMs', String(Math.round(performance.now() - start)));
        recordRenderInfo(firstFrame);
        onReady();
        // The woodland foliage (compress_web_glb.mjs GARDEN) is most of the download; it follows the
        // ready scene so a slow connection gets the room within the time limit. Its failure keeps
        // the scene. None of it reaches the water, so it adds no refraction or side images.
        const setGarden = (state: 'loading' | 'ready' | 'failed') => {
          setData('garden', state);
          gardenLoadingRef.current?.(state === 'loading');
        };
        download = createDownloadProgress([
          ...PROBE_SCENES.filter((scene) => !files.loaded.has(scene)).flatMap((scene) =>
            PROBE_KINDS.map((kind) => probeSceneFile(kind, scene)),
          ),
          IMPOSTOR_FILE,
          'sauna-garden.glb',
        ]);
        setGarden('loading');
        gardenProgressRef.current?.(download.fraction());
        setData('probeScenes', PROBE_SCENES.filter((scene) => files.loaded.has(scene)).join());
        void (async () => {
          // The other times of day's probes first (about a third of the garden's size): a change of
          // the time of day waits for them. A failed fetch keeps the lighting on the scenes loaded.
          try {
            if (await files.fetch(get, PROBE_SCENES)) {
              if (disposed || failed) return;
              probes.refresh();
            }
          } catch {
            if (disposed || failed) return;
          }
          setData('probeScenes', PROBE_SCENES.filter((scene) => files.loaded.has(scene)).join());
          // The far forest's crowns (farForest.ts), before the woodland in front of them. A failed
          // fetch leaves the band alone behind the woodland.
          try {
            const bitmap = await get(IMPOSTOR_FILE)
              .then((r) => r.blob())
              .then((blob) => createImageBitmap(blob, { premultiplyAlpha: 'none', colorSpaceConversion: 'none' }));
            if (disposed || failed) {
              bitmap.close();
              return;
            }
            const impostors = new THREE.Texture(bitmap);
            impostors.flipY = false;
            impostors.colorSpace = THREE.NoColorSpace;
            impostors.anisotropy = 4;
            impostors.needsUpdate = true;
            gardenDetails.setForestImpostors(impostors);
            setData('forestImpostors', 'ready');
          } catch {
            if (disposed || failed) return;
            setData('forestImpostors', 'failed');
          }
          try {
            const garden = await get('sauna-garden.glb').then((r) => r.arrayBuffer());
            if (disposed || failed) return;
            const { scene: woodland } = await new GLTFLoader()
              .setMeshoptDecoder(MeshoptDecoder)
              .parseAsync(garden, MODEL_BASE);
            if (disposed || failed) {
              disposeTree(woodland);
              return;
            }
            gardenScenes.push(woodland);
            const crowns: CrownFootprint[] = [];
            const cones = shapeEvergreenCones(woodland);
            setData('evergreenConeCards', String(cones.cards));
            setData('evergreenBranches', String(cones.branches));
            setData('gatheredStrayCards', String(gatherStrayCards(woodland)));
            setData('trunkTipCards', String(coverTrunkTips(woodland)));
            setData('roundedCrownCards', String(roundWoodlandCrowns(woodland, crowns)));
            forestFloor.update(crowns);
            setData('evergreenTrees', String(splitEvergreenWoodland(woodland)));
            // Shown in winter by the seasons (prepare adds them).
            setData('winterTwigCards', String(addWinterTwigs(woodland, [INTERIOR_BOX, COURTYARD_BOX])));
            if (prepare(woodland)) throw Error('Garden under water');
            count('breezeMeshes', breeze.add(woodland));
            count('prepassMeshes', prepass.add(woodland));
            count('shadowMaskMeshes', shadowMask?.add(woodland) ?? 0);
            // Not extended by a warmup started over; the body keeps drawing past it.
            const gardenDeadline = performance.now() + 30000;
            for (;;) {
              // Compile for the pass it is drawn in, off the render loop where the browser can. A
              // program that fails to compile may never report completion (ANGLE Metal), which left
              // the garden loading for good: past the deadline it fails and the body draws on.
              let expire = 0;
              await Promise.race([
                output.compile(woodland, camera, scene),
                new Promise((_, reject) => {
                  expire = window.setTimeout(
                    () => reject(Error('Garden compile timed out')),
                    Math.max(0, gardenDeadline - performance.now()),
                  );
                }),
              ]).finally(() => clearTimeout(expire));
              if (disposed || failed) return;
              scene.add(woodland);
              if (warmupMode !== 'split') break;
              try {
                const result = await warm(woodland, 'garden', gardenDeadline);
                setData('gardenWarmupSteps', String(result.steps));
                setData('gardenWarmupUndrawn', String(result.undrawn));
                break;
              } catch (error) {
                if (disposed || failed) return;
                if (error instanceof ShaderCompilationError) throw error;
                if (!(error instanceof WarmupInterrupted)) {
                  setData('warmup', 'fallback');
                  break;
                }
                // The full image of the body alone, then the garden again for the latest settings.
                scene.remove(woodland);
                settle();
                if (error.reason !== 'superseded') throw error;
                setData('warmupRestarts', String(++warmupRestarts));
              }
            }
            if (warmupMode === 'split') settle();
            gardenAdded = 1;
            lighting.refreshShadows();
            metrics.reset();
            setData('gardenMs', String(Math.round(performance.now() - start)));
            setGarden('ready');
          } catch (error) {
            if (error instanceof ShaderCompilationError) return fail();
            if (!disposed && !failed) setGarden('failed');
          }
        })();
        // The view drawn last: a moving one holds the full rate.
        const seenPosition = new THREE.Vector3();
        const seenQuaternion = new THREE.Quaternion();
        renderer.setAnimationLoop((now) => {
          if (disposed || failed) return;
          if (document.hidden || warming) {
            metrics.pause();
            return;
          }
          if (!camera.position.equals(seenPosition) || !camera.quaternion.equals(seenQuaternion)) {
            seenPosition.copy(camera.position);
            seenQuaternion.copy(camera.quaternion);
            frameRate?.hold(now);
          }
          if (frameRate && !frameRate.draw(now)) return;
          // The resolution follows the full rate's frames only: 30 fps is not a slow GPU. The low
          // quality's follows the still view's too, against that rate's own interval.
          const preset = QUALITY[applied];
          const capped = frameRate !== null && !frameRate.full(now);
          let ratio: number | null = null;
          if (capped && preset.minPixelRatio === null) resolution?.pause();
          else if (resolution)
            ratio = capped
              ? resolution.frame(now, 1000 / preset.idleFps, false)
              : resolution.frame(now, Math.max(BUDGET_MS, 1000 / preset.maxFps));
          if (ratio !== null) {
            renderer.setPixelRatio(ratio);
            setData('pixelRatio', String(renderer.getPixelRatio()));
            metrics.reset();
          }
          if (seasonColors.update(seasonRef.current)) {
            output.resetTemporal();
            lighting.refreshShadows();
          }
          setData('season', seasonRef.current);
          setData('seasonMaterials', String(seasonColors.size));
          setData('springFlowers', String(seasonColors.flowerCount));
          setData('winterTwigs', String(seasonColors.twigCount));
          setData('snowMaterials', String(seasonColors.snowMaterials));
          setData('autumnGroundMaterials', String(seasonColors.autumnGroundMaterials));
          setData('winterHiddenLeaves', String(seasonColors.hiddenLeaves));
          updateAudio();
          const delta = metrics.frame(now);
          lighting.update(
            lightingTime(reducedMotion.matches),
            delta,
            reducedMotion.matches,
            targetRain(),
            targetSnow(),
            groundSnow(),
            indoor(),
          );
          setData('lighting', lightingRef.current);
          setData('timeOfDay', lighting.time.toFixed(3));
          setData('weather', weatherRef.current);
          setData('rain', lighting.rain.toFixed(3));
          wetness.value = lighting.rain;
          caustics.value = causticLight(sceneWeights(lighting.time), lighting.clouds);
          setData('snow', lighting.snow.toFixed(3));
          gardenDetails.update(
            now / 1000,
            seasonRef.current,
            lighting.time,
            weatherRef.current,
            reducedMotion.matches,
            lighting.clouds,
            lighting.overcast,
          );
          lighting.irradiance.suiAirColor.value.copy(gardenDetails.airColor);
          lighting.irradiance.suiAirGlow.value.copy(gardenDetails.airGlow);
          mirrorState[5] = reducedMotion.matches ? 0 : Math.floor(now / 125);
          setData('gardenDetails', 'ready');
          steam.update(now, stageRef.current === 'sauna', reducedMotion.matches);
          if (output.look) output.look.value = lighting.clearDay;
          if (haze && output.haze) {
            setData('steamHaze', haze.update(now, stageRef.current === 'sauna').toFixed(2));
            hazeColor(sceneWeights(lighting.time), output.haze.suiSteamHazeColor.value);
          }
          if (output.shimmer) {
            renderer.getDrawingBufferSize(imageSize);
            const shimmer = updateShimmer(
              output.shimmer,
              camera,
              steam.points.position,
              imageSize,
              now / 1000,
              (now - loylyAt) / 1000,
              reducedMotion.matches,
            );
            setData('heatShimmer', shimmer.toFixed(1));
          }
          breeze.update(now / 1000, delta, reducedMotion.matches);
          waterEffects.update(now / 1000, reducedMotion.matches, lighting.rain);
          const fallTime = reducedMotion.matches ? 0 : now / 1000;
          rain.update(lighting.rain, lighting.overcast, camera, fallTime);
          snow.update(lighting.snow, lighting.overcast, camera, fallTime);
          try {
            recordRenderInfo(draw());
          } catch {
            return fail();
          }
          setData('textures', String(renderer.info.memory.textures));
          setData('geometries', String(renderer.info.memory.geometries));
        });
      } catch {
        // Construction can fail after earlier probe textures have been allocated.
        // Release them now; owner teardown must not dispose the same textures twice.
        if (!disposed) {
          const release = releaseProbes;
          releaseProbes = () => {};
          release();
        }
        fail();
      }
    }
    void load();
    return () => {
      // CPU state only, before any GL resource goes.
      restoreWarmup();
      audio.setSpatialPose(null);
      disposed = true;
      applyQualityRef.current = null;
      lighting.dispose();
      setViewRef.current = null;
      abort.abort();
      clearTimeout(timeout);
      observer.disconnect();
      renderer.setAnimationLoop(null);
      loylyEvents.removeEventListener('loyly', onLoyly);
      look.dispose();
      renderer.domElement.removeEventListener('webglcontextlost', lost);
      disposeTree(scene);
      for (const garden of gardenScenes) if (!garden.parent) disposeTree(garden);
      releaseProbes();
      forestFloor.dispose();
      mirror?.dispose();
      deckMirror?.dispose();
      deckSurface.geometry.dispose();
      output.dispose();
      prepass.dispose();
      shadowMask?.dispose();
      renderer.dispose();
      // Frees the drawing buffer and three's own textures now rather than when the context is collected.
      renderer.forceContextLoss();
      renderer.domElement.remove();
    };
  }, [audio, loylyEvents, onReady, onError]);
  return (
    <div
      ref={host}
      className="sauna-3d-canvas"
      tabIndex={0}
      role="region"
      aria-label={`${STAGE_LABELS[stage]}の3D視点。ドラッグ、スワイプ、矢印キーで見回す`}
    />
  );
}
