import { useDismissibleDetails } from '../hooks/useDismissibleDetails';
import { Component, lazy, Suspense, useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import type { AudioEngine, Weather } from '../hooks/useAudioEngine';
import type { QualityMode } from './3d/quality';
import type { Season } from './3d/season';
import type { LightingMode } from './3d/lighting';
import { LOAD_STALL_MS } from './3d/loadDeadline';
import type { AmbientEnv, Stage } from '../context/SaunaContext';
import { readPreference, writePreference } from '../utils/preferences';
import { ActionIcon } from './ActionIcon';

class SceneModuleError extends Error {}
const SaunaScene = lazy(() =>
  import('./3d/SaunaScene').catch(() => {
    throw new SceneModuleError('The 3D module could not be loaded');
  }),
);
const STORAGE_KEY = 'sui-view-mode';
const LIGHTING_KEY = 'sui-lighting-mode';
const QUALITY_KEY = 'sui-quality';
const WEATHER_KEY = 'sui-weather';
const SEASON_KEY = 'sui-season';
type ViewMode = '2d' | '3d';
function viewQuery(): ViewMode | null {
  const query = new URLSearchParams(window.location.search).get('view');
  return query === '3d' || query === '2d' ? query : null;
}
// 利用者が選ぶのは標準と軽量（性能の低いPC向け）だけ。高精細は計測（e2e・診断）が ?quality を
// 付けたときだけ選択肢に出し、保存した値か ?quality=<画質> を使う
function qualityQuery(): QualityMode | 'stored' | null {
  const query = new URLSearchParams(window.location.search).get('quality');
  if (query === null) return null;
  return (QUALITY_VALUES as readonly string[]).includes(query) ? (query as QualityMode) : 'stored';
}
function initialQuality(): QualityMode {
  const query = qualityQuery();
  if (query !== null && query !== 'stored') return query;
  const allowed = (query === null ? QUALITY_OPTIONS : MEASURED_QUALITY_OPTIONS).map(([value]) => value);
  return readPreference<QualityMode>(QUALITY_KEY, allowed, 'standard');
}
function initialSceneMode(): boolean {
  return (viewQuery() ?? readPreference<ViewMode>(STORAGE_KEY, ['2d', '3d'], '2d')) === '3d';
}
class SceneBoundary extends Component<{ children: ReactNode; onError: (error: Error) => void }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  componentDidCatch(error: Error) {
    this.props.onError(error);
  }
  render() {
    return this.state.failed ? null : this.props.children;
  }
}
function usePreference<T extends string>(key: string, allowed: readonly T[], fallback: T) {
  const [value, setValue] = useState<T>(() => readPreference(key, allowed, fallback));
  const update = (next: T) => {
    setValue(next);
    writePreference(key, next);
  };
  return [value, update] as const;
}
function PreferenceSelect<T extends string>({
  label,
  ariaLabel,
  value,
  options,
  onChange,
}: {
  label: string;
  ariaLabel: string;
  value: T;
  options: readonly (readonly [T, string])[];
  onChange: (next: T) => void;
}) {
  return (
    <label className="scene-lighting-control">
      {label}
      <select aria-label={ariaLabel} value={value} onChange={(event) => onChange(event.target.value as T)}>
        {options.map(([optionValue, optionLabel]) => (
          <option key={optionValue} value={optionValue}>
            {optionLabel}
          </option>
        ))}
      </select>
    </label>
  );
}
const LIGHTING_OPTIONS = [
  ['auto', '自動'],
  ['day', '昼'],
  ['evening', '夕暮れ'],
  ['night', '夜'],
] as const satisfies readonly (readonly [LightingMode, string])[];
const QUALITY_OPTIONS = [
  ['standard', '標準'],
  ['low', '軽量（低負荷）'],
] as const satisfies readonly (readonly [QualityMode, string])[];
const MEASURED_QUALITY_OPTIONS = [...QUALITY_OPTIONS, ['high', '高精細']] as const satisfies readonly (readonly [
  QualityMode,
  string,
])[];
const WEATHER_OPTIONS = [
  ['clear', '晴れ'],
  ['rain', '雨'],
  ['snow', '雪'],
] as const satisfies readonly (readonly [Weather, string])[];
const SEASON_OPTIONS = [
  ['spring', '春（若葉と花）'],
  ['summer', '夏'],
  ['autumn', '秋（紅葉）'],
  ['winter', '冬（雪景色）'],
] as const satisfies readonly (readonly [Season, string])[];
const SEASON_VALUES = SEASON_OPTIONS.map(([value]) => value);
const LIGHTING_VALUES = LIGHTING_OPTIONS.map(([value]) => value);
const WEATHER_VALUES = WEATHER_OPTIONS.map(([value]) => value);
const QUALITY_VALUES = MEASURED_QUALITY_OPTIONS.map(([value]) => value);
/** Whole percents, rounded down so 100 means every byte has arrived. */
const toPercent = (fraction: number | null) => (fraction === null ? null : Math.floor(fraction * 100));
// The figure changes with each piece of a download: the status region would read every one aloud.
function LoadPercent({ value }: { value: number }) {
  return (
    <span className="scene-status-percent" aria-hidden="true">
      {` ${value}%`}
    </span>
  );
}
function ActiveScene({
  stage,
  enteredAt,
  opacity,
  loylyEvents,
  lightingMode,
  weather,
  season,
  quality,
  audio,
}: {
  quality: QualityMode;
  audio: AudioEngine;
  lightingMode: LightingMode;
  weather: Weather;
  season: Season;
  stage: AmbientEnv;
  enteredAt?: number;
  opacity: number;
  loylyEvents: EventTarget;
}) {
  const [status, setStatus] = useState<'loading' | 'ready' | 'failed' | 'reload-required'>('loading');
  const ready = useCallback(() => setStatus((current) => (current === 'loading' ? 'ready' : current)), []);
  const failed = useCallback(() => setStatus('failed'), []);
  // The woodland foliage arrives after the scene is ready (SaunaScene).
  const [gardenLoading, setGardenLoading] = useState(false);
  // Whole percents of the bytes received (null before the scene's downloads start, or unknown).
  const [percent, setPercent] = useState<number | null>(null);
  const [gardenPercent, setGardenPercent] = useState<number | null>(null);
  const gardenProgress = useCallback((fraction: number | null) => setGardenPercent(toPercent(fraction)), []);
  const boundaryFailed = useCallback((error: Error) => {
    setStatus(error instanceof SceneModuleError ? 'reload-required' : 'failed');
  }, []);
  // Cover the lazy JavaScript download as well as the scene/model load: it fails once nothing
  // arrives for LOAD_STALL_MS (the scene reports each piece of its downloads, the JavaScript none).
  // Stage and setting changes must not extend the deadline.
  const progressRef = useRef(() => {});
  useEffect(() => {
    if (status !== 'loading') return;
    let timeout = window.setTimeout(failed, LOAD_STALL_MS);
    progressRef.current = () => {
      window.clearTimeout(timeout);
      timeout = window.setTimeout(failed, LOAD_STALL_MS);
    };
    return () => {
      window.clearTimeout(timeout);
      progressRef.current = () => {};
    };
  }, [status, failed]);
  const progress = useCallback((fraction: number | null) => {
    progressRef.current();
    setPercent(toPercent(fraction));
  }, []);
  return (
    <>
      <div className="scene-3d-layer" style={{ opacity }}>
        {(status === 'loading' || status === 'ready') && (
          <SceneBoundary onError={boundaryFailed}>
            <Suspense fallback={null}>
              <SaunaScene
                quality={quality}
                audio={audio}
                lightingMode={lightingMode}
                weather={weather}
                season={season}
                stage={stage}
                enteredAt={enteredAt}
                loylyEvents={loylyEvents}
                onReady={ready}
                onError={failed}
                onGardenLoading={setGardenLoading}
                onProgress={progress}
                onGardenProgress={gardenProgress}
              />
            </Suspense>
          </SceneBoundary>
        )}
      </div>
      <div className="scene-status" role="status">
        {status === 'loading' ? (
          <>
            {percent === 100 ? '3Dを準備中' : '3Dを読み込み中'}
            {percent !== null && percent < 100 && <LoadPercent value={percent} />} · 2Dで体験を続けられます
          </>
        ) : status === 'reload-required' ? (
          <>
            3Dの読み込みに失敗したため、2Dで続けています。3Dを再試行するには再読み込みが必要です。体験は最初からになります。
            <button type="button" onClick={() => window.location.reload()}>
              最初から再読み込み
            </button>
          </>
        ) : status === 'failed' ? (
          '3Dを表示できないため、2Dで続けています'
        ) : gardenLoading ? (
          <>
            ドラッグ / スワイプで見回す · {gardenPercent === 100 ? '庭の木々を準備中' : '庭の木々を読み込み中'}
            {gardenPercent !== null && gardenPercent < 100 && <LoadPercent value={gardenPercent} />}
          </>
        ) : (
          'ドラッグ / スワイプで見回す'
        )}
      </div>
    </>
  );
}
export default function SceneMode({
  stage,
  enteredAt,
  opacity = 1,
  loylyEvents,
  audio,
  children,
  settingsExtra,
}: {
  /** Receives the mode, its switch and the settings menu, which the caller places in its toolbar. */
  children?: (enabled: boolean, toggle: () => void, settings: ReactNode) => ReactNode;
  /** Additional controls in the settings disclosure (the fullscreen switch). */
  settingsExtra?: ReactNode;
  audio: AudioEngine;
  stage: Stage;
  /** Date.now() of entering, for the automatic lighting (the scene's mount when absent). */
  enteredAt?: number;
  opacity?: number;
  loylyEvents: EventTarget;
}) {
  const [lightingMode, setLightingMode] = usePreference<LightingMode>(LIGHTING_KEY, LIGHTING_VALUES, 'auto');
  const [quality, setQualityState] = useState(initialQuality);
  const [measured] = useState(() => qualityQuery() !== null);
  const setQuality = (next: QualityMode) => {
    setQualityState(next);
    writePreference(QUALITY_KEY, next);
  };
  const [weather, setWeather] = usePreference<Weather>(WEATHER_KEY, WEATHER_VALUES, 'clear');
  const [season, setSeason] = usePreference<Season>(SEASON_KEY, SEASON_VALUES, 'summer');
  // The rain's sound follows the setting in 2D and 3D alike; the engine holds it until entering.
  useEffect(() => {
    audio.setWeather(weather);
  }, [audio, weather]);
  const [enabled, setEnabled] = useState(initialSceneMode);
  const settingsRef = useDismissibleDetails();
  // ?view= overrides the saved choice. Saved after mount: state initializers stay free of side effects.
  useEffect(() => {
    const query = viewQuery();
    if (query) writePreference(STORAGE_KEY, query);
  }, []);
  const toggle = () => {
    const next = !enabled;
    setEnabled(next);
    writePreference(STORAGE_KEY, next ? '3d' : '2d');
    // Keep an explicit URL choice consistent with the switch, including reloads.
    const url = new URL(window.location.href);
    if (url.searchParams.has('view')) {
      url.searchParams.set('view', next ? '3d' : '2d');
      window.history.replaceState(null, '', url);
    }
  };
  const settings = (
    <div className="scene-mode-controls">
      <details ref={settingsRef} key={stage} className="display-settings">
        <summary className="icon-btn" data-short-label="設定" aria-label="設定" title="設定">
          <ActionIcon name="settings" />
        </summary>
        <div className="settings-panel">
          <p className="settings-heading">景色を選ぶ</p>
          <button type="button" onClick={toggle} aria-pressed={enabled}>
            {enabled ? '2Dに切り替え' : '3Dを試す'}
          </button>
          <PreferenceSelect
            label="天気"
            ariaLabel="天気"
            value={weather}
            options={WEATHER_OPTIONS}
            onChange={setWeather}
          />
          {enabled && (
            <>
              <PreferenceSelect
                label="季節"
                ariaLabel="3Dの季節"
                value={season}
                options={SEASON_OPTIONS}
                onChange={setSeason}
              />
              <PreferenceSelect
                label="時間帯"
                ariaLabel="3Dの時間帯"
                value={lightingMode}
                options={LIGHTING_OPTIONS}
                onChange={setLightingMode}
              />
              <PreferenceSelect
                label="画質"
                ariaLabel="3Dの画質"
                value={quality}
                options={measured ? MEASURED_QUALITY_OPTIONS : QUALITY_OPTIONS}
                onChange={setQuality}
              />
              {stage === 'start' && <span>入室すると3Dで体験できます</span>}
            </>
          )}
          {settingsExtra}
          {enabled && (
            <a href={`${import.meta.env.BASE_URL}models/CREDITS.md`} target="_blank" rel="noreferrer">
              素材クレジット
            </a>
          )}
        </div>
      </details>
    </div>
  );
  return (
    <>
      {/* The 2D rain or snow over the outdoor stages; the ready 3D scene draws its own (index.css). */}
      {weather !== 'clear' && (stage === 'water' || stage === 'totonou') && (
        <div className={`${weather}-2d`} style={{ opacity }} aria-hidden="true">
          <div className={`${weather}-2d-layer far`}>
            <div className={`${weather}-2d-fall`} />
          </div>
          <div className={`${weather}-2d-layer near`}>
            <div className={`${weather}-2d-fall`} />
          </div>
        </div>
      )}
      {enabled && stage !== 'start' && (
        <ActiveScene
          quality={quality}
          audio={audio}
          lightingMode={lightingMode}
          weather={weather}
          season={season}
          stage={stage}
          enteredAt={enteredAt}
          opacity={opacity}
          loylyEvents={loylyEvents}
        />
      )}
      {children ? children(enabled, toggle, settings) : settings}
    </>
  );
}
