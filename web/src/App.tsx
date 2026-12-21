import { createEffect, createMemo, createSignal, For, onCleanup, onMount, Show } from 'solid-js';
import { AlertPanel } from './components/AlertPanel';
import { ChartCard } from './components/ChartCard';
import { CommandPalette } from './components/CommandPalette';
import { GlobeViewport } from './components/GlobeViewport';
import { HelpOverlay } from './components/HelpOverlay';
import { MarketTicker } from './components/MarketTicker';
import {
  IntelligencePanel,
  type DdosDirection,
  type DdosLayer,
  type RightTab,
} from './components/IntelligencePanel';
import { ReplayPanel } from './components/ReplayPanel';
import { SqlConsole } from './components/SqlConsole';
import { StreamStrip } from './components/StreamStrip';
import { TopBar } from './components/TopBar';
import type { BenchmarkResult, GlobeRenderer, GlobeStats } from './gpu';
import {
  clampStaleSeconds,
  clampZThreshold,
  evaluateAlerts,
  loadAlertRules,
  saveAlertRules,
  type AlertRuleConfig,
} from './lib/alerts';
import { getHealth, getMeta, getOverview, getReplay, LIVE_PUBLIC, STATIC_DEMO } from './lib/api';
import { fmtAge, fmtUtcCompact } from './lib/format';
import {
  clearMarketCache,
  fetchMarketOverview,
  snapshotLocalNewsCounts,
  type MarketOverview,
} from './lib/marketLive';
import { animateBoot } from './lib/motion';
import type { PaletteAction } from './lib/palette';
import { buildReplayFrames, clampReplayCursor, overviewFromReplayFrame } from './lib/replay';
import { buildUrlSearch, parseUrlState } from './lib/urlState';
import { modifiedZScore } from './lib/stats';
import { StreamClient, transportLabel, type StreamStatus } from './lib/stream';
import {
  emptyOverview,
  LIVE_SERIES_KEY_ORDER,
  LIVE_SERIES_META,
  LEGACY_SERIES_KEY_ORDER,
  SERIES_KEY_ORDER,
  SERIES_META,
  type DataState,
  type DiagDir,
  type DiagEntry,
  type DuckDbStatus,
  type GatewayMeta,
  type Health,
  type Overview,
  type ReplayFrame,
  type SeriesSnapshot,
  type WasmState,
} from './lib/types';
import { loadAnalyticsWasm, type WasmAnalytics } from './lib/wasm';
import { setupSmoothScroll } from './lib/smoothScroll';
import { startVantaBackground } from './lib/vantaBackground';

declare global {
  interface Window {
    __nexusBenchmarkResult?: BenchmarkResult | null;
  }
}

const POLL_MS = 15_000;
const MARKET_POLL_MS = 65_000;
const STREAM_REFETCH_MS = 350;
const REPLAY_WINDOW_MS = 24 * 60 * 60 * 1000;
const SYNTHETIC_PRIMITIVES = 100_000;
const DIAG_LIMIT = 40;

type Tone = 'green' | 'amber' | 'red' | 'dim' | 'violet';

function errorText(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}

function safeStorage(): Storage | null {
  try {
    return typeof window !== 'undefined' ? window.localStorage : null;
  } catch {
    return null;
  }
}

function isTypingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  const tag = target.tagName;
  if (tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (tag === 'INPUT') {
    const type = (target as HTMLInputElement).type.toLowerCase();
    return ['text', 'search', 'number', 'email', 'password', 'url', 'tel', 'date', 'datetime-local', 'time'].includes(type);
  }
  return false;
}

export function App() {
  /* ---------------------------------------------------------------- */
  /* Core state                                                        */
  /* ---------------------------------------------------------------- */
  const [nowMs, setNowMs] = createSignal(Date.now());
  const [liveOverview, setLiveOverview] = createSignal<Overview | null>(null);
  const [gatewayError, setGatewayError] = createSignal<string | null>(null);
  const [health, setHealth] = createSignal<Health | null>(null);
  const [meta, setMeta] = createSignal<GatewayMeta | null>(null);
  const [streamStatus, setStreamStatus] = createSignal<StreamStatus>({
    mode: 'NONE',
    state: 'disconnected',
    upstream: 'unknown',
    attempt: 0,
  });
  const [framesReceived, setFramesReceived] = createSignal(0);
  const [framesRejected, setFramesRejected] = createSignal(0);
  const [framesPerMinute, setFramesPerMinute] = createSignal(0);
  const [lastFrame, setLastFrame] = createSignal<DiagEntry | null>(null);
  const [recentDiag, setRecentDiag] = createSignal<DiagEntry[]>([]);

  /* Compute engines */
  const [wasmState, setWasmState] = createSignal<WasmState>('loading');
  const [wasmError, setWasmError] = createSignal('');
  const [duckStatus, setDuckStatus] = createSignal<DuckDbStatus>('idle');
  const [duckMessage, setDuckMessage] = createSignal('');
  const [gpuStats, setGpuStats] = createSignal<GlobeStats | null>(null);
  const [gpuError, setGpuError] = createSignal<string | null>(null);

  /* Defensive local rules */
  const [alertRules, setAlertRules] = createSignal<AlertRuleConfig>(loadAlertRules(safeStorage()));

  /* Intelligence navigation (initial state can come from a shareable URL) */
  const initialUrl = typeof window !== 'undefined' ? parseUrlState(window.location.search) : { country: null, tab: null };
  const [rightTab, setRightTab] = createSignal<RightTab>(initialUrl.tab ?? 'ddos');
  const [selectedCountry, setSelectedCountry] = createSignal<string | null>(initialUrl.country);
  const [ddosLayer, setDdosLayer] = createSignal<DdosLayer>('L3');
  const [ddosDirection, setDdosDirection] = createSignal<DdosDirection>('origin');

  /* Market and maritime data (public browser APIs + static snapshot) */
  const [market, setMarket] = createSignal<MarketOverview | null>(null);
  const [marketLoading, setMarketLoading] = createSignal(true);
  const [marketError, setMarketError] = createSignal<string | null>(null);
  const [showChokepoints, setShowChokepoints] = createSignal(true);
  const [selectedChokepoint, setSelectedChokepoint] = createSignal<string | null>(null);

  /* Replay */
  const [replayActive, setReplayActive] = createSignal(false);
  const [replayLoading, setReplayLoading] = createSignal(false);
  const [replayError, setReplayError] = createSignal<string | null>(null);
  const [replayFrames, setReplayFrames] = createSignal<ReplayFrame[]>([]);
  const [replayCursor, setReplayCursor] = createSignal(0);
  const [replayPlaying, setReplayPlaying] = createSignal(false);

  /* Synthetic benchmark (never telemetry) */
  const [syntheticActive, setSyntheticActive] = createSignal(false);
  const [benchmarkRunning, setBenchmarkRunning] = createSignal(false);
  const [benchmarkResult, setBenchmarkResult] = createSignal<BenchmarkResult | null>(null);
  const [benchmarkError, setBenchmarkError] = createSignal<string | null>(null);
  const [syntheticPrimitives, setSyntheticPrimitives] = createSignal(SYNTHETIC_PRIMITIVES);

  /* Chrome / overlays */
  const [paletteOpen, setPaletteOpen] = createSignal(false);
  const [helpOpen, setHelpOpen] = createSignal(false);
  const [sqlOpen, setSqlOpen] = createSignal(false);
  const [ops, setOps] = createSignal(false);
  const [toast, setToast] = createSignal<string | null>(null);

  /* Non-reactive handles */
  let vantaHost!: HTMLDivElement;
  let stopBoot: (() => void) | undefined;
  let stopSmoothScroll: (() => void) | undefined;
  let stopVanta: (() => void) | undefined;
  let rendererRef: GlobeRenderer | null = null;
  let wasmEngine: WasmAnalytics | null = null;
  let streamClient: StreamClient | null = null;
  let liveRefreshTimer: number | undefined;
  let pollTimer: number | undefined;
  let marketTimer: number | undefined;
  let refetchTimer: ReturnType<typeof setTimeout> | undefined;
  let toastTimer: ReturnType<typeof setTimeout> | undefined;
  let refreshing = false;
  let refreshQueued = false;
  let diagSeq = 0;
  let frameTimes: number[] = [];
  let lastStreamDiag = '';
  let replayRequest = 0;

  /* ---------------------------------------------------------------- */
  /* Derived state                                                     */
  /* ---------------------------------------------------------------- */
  const localNewsCounts = createMemo(() => {
    const result = market()?.snapshot;
    return result?.status === 'ok' && result.data
      ? snapshotLocalNewsCounts(result.data)
      : new Map<string, number>();
  });
  createEffect(() => {
    if (typeof window === 'undefined') return;
    const search = buildUrlSearch(
      {
        country: selectedCountry(),
        tab: rightTab() === 'ddos' ? null : rightTab(),
      },
      window.location.search,
    );
    try {
      window.history.replaceState(null, '', `${window.location.pathname}${search}${window.location.hash}`);
    } catch {
      // URL sync is best-effort (for example in sandboxed frames).
    }
  });

  const usingReplay = createMemo(() => replayActive() && replayFrames().length > 0);

  const replayFrame = createMemo<ReplayFrame | null>(() => {
    const list = replayFrames();
    if (list.length === 0) return null;
    return list[clampReplayCursor(replayCursor(), list.length)] ?? null;
  });

  const replayOverview = createMemo<Overview | null>(() => {
    const frame = replayFrame();
    if (!usingReplay() || !frame) return null;
    return overviewFromReplayFrame(frame, liveOverview());
  });

  const displayOverview = createMemo<Overview | null>(() => {
    if (usingReplay()) return replayOverview() ?? liveOverview();
    return liveOverview();
  });

  const alertNow = createMemo(() => {
    if (usingReplay()) {
      const frame = replayFrame();
      if (frame) return frame.fetched_at;
    }
    return nowMs();
  });

  const stateDescriptor = createMemo<{ label: string; tone: Tone }>(() => {
    if (syntheticActive() || benchmarkRunning()) return { label: 'SYNTHETIC BENCHMARK', tone: 'red' };
    if (usingReplay()) return { label: 'REPLAY BUFFER', tone: 'amber' };
    if (STATIC_DEMO) return { label: 'SYNTHETIC DEMO', tone: 'amber' };
    if (gatewayError()) return { label: 'GATEWAY OFFLINE', tone: 'red' };
    if (LIVE_PUBLIC) return { label: 'LIVE PUBLIC FEED', tone: 'green' };
    const ov = liveOverview();
    if (!ov) return { label: 'CONNECTING', tone: 'dim' };
    switch (ov.data_state) {
      case 'live':
        return { label: 'LIVE FEED', tone: 'green' };
      case 'stale':
        return { label: 'STALE FEED', tone: 'amber' };
      case 'empty':
        return { label: 'NO FEED', tone: 'amber' };
      case 'unavailable':
        return { label: 'STORE UNAVAILABLE', tone: 'red' };
      default:
        return { label: 'UNKNOWN', tone: 'dim' };
    }
  });

  const alertEngineLabel = () => (wasmState() === 'ready' && wasmEngine ? 'WASM ABI v1' : 'JS FALLBACK');

  const baselineZ = (values: number[]): number => {
    const engine = wasmEngine;
    if (engine) {
      try {
        return engine.modifiedZScore(values);
      } catch {
        // Fall through to the deterministic JS implementation.
      }
    }
    return modifiedZScore(values);
  };

  const alertEvaluation = createMemo(() =>
    evaluateAlerts(
      displayOverview() ?? emptyOverview(nowMs()),
      alertRules(),
      baselineZ,
      alertNow(),
    ),
  );

  const bufferRows = () => {
    const ov = displayOverview();
    if (!ov) return 0;
    return ov.geo.length + ov.flows.length + ov.outages.length + ov.bgp_events.length;
  };

  const seriesFor = (key: string): SeriesSnapshot | undefined =>
    displayOverview()?.series.find((series) => series.series_key === key);

  const chartKeys = createMemo(() => {
    const present = new Set((displayOverview()?.series ?? []).map((series) => series.series_key));
    const ordered = [...SERIES_KEY_ORDER, ...LEGACY_SERIES_KEY_ORDER].filter((key) => present.has(key));
    return ordered.length > 0 ? ordered : SERIES_KEY_ORDER;
  });

  const ageOrDash = (ts: number | null | undefined): string => (ts ? fmtAge(ts, nowMs()) : '—');

  /* ---------------------------------------------------------------- */
  /* Diagnostics and refresh                                           */
  /* ---------------------------------------------------------------- */
  function addDiag(input: {
    dir: DiagDir;
    label: string;
    bytes?: number;
    eventId?: string;
    seriesKey?: string;
    note?: string;
  }): DiagEntry {
    const entry: DiagEntry = {
      ...input,
      seq: ++diagSeq,
      t: Date.now(),
    };
    setRecentDiag((previous) => [...previous.slice(-(DIAG_LIMIT - 1)), entry]);
    return entry;
  }

  function notify(message: string): void {
    setToast(message);
    if (toastTimer !== undefined) clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      toastTimer = undefined;
      setToast(null);
    }, 3000);
  }

  async function refreshAll(): Promise<void> {
    if (refreshing) {
      refreshQueued = true;
      return;
    }
    refreshing = true;
    try {
      const [overviewResult, healthResult, metaResult] = await Promise.allSettled([
        getOverview(),
        getHealth(),
        getMeta(),
      ]);
      if (overviewResult.status === 'fulfilled') {
        setLiveOverview(overviewResult.value);
        setGatewayError(null);
      } else {
        setGatewayError(errorText(overviewResult.reason));
      }
      if (healthResult.status === 'fulfilled') setHealth(healthResult.value);
      if (metaResult.status === 'fulfilled') setMeta(metaResult.value);
    } finally {
      refreshing = false;
      if (refreshQueued) {
        refreshQueued = false;
        void refreshAll();
      }
    }
  }

  function scheduleRefetch(): void {
    if (refetchTimer !== undefined) clearTimeout(refetchTimer);
    refetchTimer = setTimeout(() => {
      refetchTimer = undefined;
      void refreshAll();
    }, STREAM_REFETCH_MS);
  }

  async function refreshMarket(force = false): Promise<void> {
    if (force) clearMarketCache();
    if (!market()) setMarketLoading(true);
    try {
      const next = await fetchMarketOverview();
      setMarket(next);
      setMarketError(null);
    } catch (error) {
      setMarketError(errorText(error));
    } finally {
      setMarketLoading(false);
    }
  }

  async function initWasm(): Promise<void> {
    try {
      const engine = await loadAnalyticsWasm();
      wasmEngine = engine;
      setWasmState('ready');
      setWasmError('');
    } catch (error) {
      wasmEngine = null;
      setWasmState('offline');
      setWasmError(errorText(error));
    }
  }

  /* ---------------------------------------------------------------- */
  /* Alert rules, country selection                                    */
  /* ---------------------------------------------------------------- */
  function updateRules(patch: Partial<AlertRuleConfig>): void {
    setAlertRules((previous) => {
      const next: AlertRuleConfig = {
        ...previous,
        ...patch,
        zThreshold: clampZThreshold(patch.zThreshold ?? previous.zThreshold),
        staleSeconds: clampStaleSeconds(patch.staleSeconds ?? previous.staleSeconds),
      };
      saveAlertRules(safeStorage(), next);
      return next;
    });
  }

  function focusSelector(selector: string): void {
    document.querySelector(selector)?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }

  function showTab(tab: RightTab): void {
    setRightTab(tab);
    focusSelector('.col-right');
  }

  /** Select a country on the map without changing the open panel tab. */
  function locateCountry(cc: string): void {
    const code = cc.trim().toUpperCase();
    if (!code) return;
    setSelectedChokepoint(null);
    setSelectedCountry(code);
    try {
      rendererRef?.focusCountry(code);
    } catch {
      // Camera focus is best-effort.
    }
  }

  function handleRankSelect(cc: string | null): void {
    if (cc) {
      locateCountry(cc);
      setRightTab('country');
    } else {
      setSelectedCountry(null);
    }
  }

  /** Map click: keep the NEWS tab open so its local headlines follow the map. */
  function handleGlobeSelect(cc: string | null): void {
    if (cc) {
      setSelectedChokepoint(null);
      setSelectedCountry(cc.toUpperCase());
      if (rightTab() !== 'news') setRightTab('country');
    } else {
      setSelectedCountry(null);
    }
  }

  function handleSelectChokepoint(portid: string | null): void {
    if (portid) {
      setSelectedCountry(null);
      setSelectedChokepoint(portid);
      setRightTab('maritime');
    } else {
      setSelectedChokepoint(null);
    }
  }

  function clearCountry(): void {
    setSelectedCountry(null);
    setSelectedChokepoint(null);
    try {
      rendererRef?.focusCountry(null);
    } catch {
      // Camera focus is best-effort.
    }
  }

  /* ---------------------------------------------------------------- */
  /* Replay                                                            */
  /* ---------------------------------------------------------------- */
  async function enterReplay(): Promise<void> {
    if (replayLoading()) return;
    const request = ++replayRequest;
    setReplayLoading(true);
    setReplayError(null);
    setReplayPlaying(false);
    try {
      const to = Date.now();
      const response = await getReplay(to - REPLAY_WINDOW_MS, to, 1000);
      if (request !== replayRequest) return;
      const frames = buildReplayFrames(response.rows);
      if (frames.length === 0) {
        setReplayActive(false);
        setReplayFrames([]);
        setReplayCursor(0);
        setReplayError(
          'NO STORED HISTORY IN THE LAST 24H — replay uses only snapshots already persisted to ClickHouse. Start ingestion and try again later.',
        );
        return;
      }
      setReplayFrames(frames);
      setReplayCursor(0);
      setReplayActive(true);
    } catch (error) {
      if (request !== replayRequest) return;
      setReplayActive(false);
      setReplayFrames([]);
      setReplayCursor(0);
      setReplayError(`REPLAY UNAVAILABLE: ${errorText(error)}`);
    } finally {
      if (request === replayRequest) setReplayLoading(false);
    }
  }

  function exitReplay(): void {
    replayRequest += 1;
    setReplayActive(false);
    setReplayLoading(false);
    setReplayPlaying(false);
    setReplayError(null);
    setReplayFrames([]);
    setReplayCursor(0);
  }

  function toggleReplay(): void {
    if (replayActive()) exitReplay();
    else void enterReplay();
  }

  function setReplayIndex(index: number): void {
    setReplayCursor(clampReplayCursor(index, replayFrames().length));
  }

  function stepReplay(delta: number): void {
    if (!usingReplay()) return;
    setReplayPlaying(false);
    setReplayCursor((cursor) => clampReplayCursor(cursor + delta, replayFrames().length));
  }

  function toggleReplayPlay(): void {
    if (!usingReplay()) return;
    const length = replayFrames().length;
    if (length < 2) return;
    if (replayPlaying()) {
      setReplayPlaying(false);
      return;
    }
    if (replayCursor() >= length - 1) setReplayCursor(0);
    setReplayPlaying(true);
  }

  createEffect(() => {
    if (!replayPlaying()) return;
    const timer = window.setInterval(() => {
      if (!usingReplay()) {
        setReplayPlaying(false);
        return;
      }
      const length = replayFrames().length;
      if (length < 2) {
        setReplayPlaying(false);
        return;
      }
      const next = clampReplayCursor(replayCursor() + 1, length);
      setReplayCursor(next);
      if (next >= length - 1) setReplayPlaying(false);
    }, 900);
    onCleanup(() => window.clearInterval(timer));
  });

  /* ---------------------------------------------------------------- */
  /* Synthetic benchmark                                               */
  /* ---------------------------------------------------------------- */
  function exitSynthetic(): void {
    setSyntheticActive(false);
    setBenchmarkError(null);
    setBenchmarkRunning(false);
    try {
      rendererRef?.setSyntheticBenchmark(false);
    } catch {
      // Renderer teardown path is best-effort.
    }
  }

  function toggleSynthetic(): void {
    if (benchmarkRunning()) return;
    if (syntheticActive()) {
      exitSynthetic();
      return;
    }
    const renderer = rendererRef;
    if (!renderer) {
      setBenchmarkError('GPU RENDERER NOT READY — WAIT FOR THE GLOBE TO INITIALISE');
      return;
    }
    const backend = gpuStats()?.backend;
    if (backend !== 'webgpu') {
      setBenchmarkError(
        `SYNTHETIC GPU BENCHMARK REQUIRES WEBGPU (CURRENT BACKEND: ${(backend ?? 'negotiating').toUpperCase()})`,
      );
      return;
    }
    setBenchmarkError(null);
    setBenchmarkResult(null);
    setSyntheticPrimitives(SYNTHETIC_PRIMITIVES);
    try {
      renderer.setSyntheticBenchmark(true, SYNTHETIC_PRIMITIVES);
      setSyntheticActive(true);
    } catch (error) {
      setSyntheticActive(false);
      setBenchmarkError(errorText(error));
    }
  }

  async function runSyntheticBenchmark(): Promise<void> {
    if (benchmarkRunning()) return;
    const renderer = rendererRef;
    if (!renderer) {
      setBenchmarkError('GPU RENDERER NOT READY — CANNOT RUN SYNTHETIC BENCHMARK');
      return;
    }
    setBenchmarkError(null);
    setBenchmarkResult(null);
    setSyntheticPrimitives(SYNTHETIC_PRIMITIVES);
    setBenchmarkRunning(true);
    setSyntheticActive(true);
    try {
      const result = await renderer.runSyntheticBenchmark(SYNTHETIC_PRIMITIVES, 5000);
      setBenchmarkResult(result);
      window.__nexusBenchmarkResult = result;
      // The renderer finishes a measurement with synthetic visuals disabled;
      // restore the clearly-bannered overlay while the result panel is shown.
      try {
        renderer.setSyntheticBenchmark(true, SYNTHETIC_PRIMITIVES);
      } catch {
        // Ignore a restore failure after a successful measurement.
      }
      notify(
        `SYNTHETIC BENCHMARK · ${result.avgFps.toFixed(1)} FPS · ${result.primitives.toLocaleString('en-US')} PRIMITIVES · NOT TELEMETRY`,
      );
    } catch (error) {
      setBenchmarkResult(null);
      setBenchmarkError(errorText(error));
      setSyntheticActive(false);
      try {
        renderer.setSyntheticBenchmark(false);
      } catch {
        // Ignore cleanup failures.
      }
    } finally {
      setBenchmarkRunning(false);
    }
  }

  /* ---------------------------------------------------------------- */
  /* Chrome actions                                                    */
  /* ---------------------------------------------------------------- */
  function togglePalette(): void {
    if (paletteOpen()) {
      setPaletteOpen(false);
      return;
    }
    setHelpOpen(false);
    setSqlOpen(false);
    setPaletteOpen(true);
  }

  function toggleHelp(): void {
    if (helpOpen()) {
      setHelpOpen(false);
      return;
    }
    setPaletteOpen(false);
    setSqlOpen(false);
    setHelpOpen(true);
  }

  function openSql(): void {
    setPaletteOpen(false);
    setHelpOpen(false);
    setSqlOpen(true);
  }

  function focusGlobe(): void {
    const element = document.getElementById('globe-viewport');
    if (!element) return;
    element.focus({ preventScroll: true });
    element.scrollIntoView({ block: 'center', behavior: 'smooth' });
  }

  function focusAlertRules(): void {
    focusSelector('.alert-panel');
    window.setTimeout(() => document.getElementById('rule-z-threshold')?.focus({ preventScroll: true }), 50);
  }

  function resetGlobeCamera(): void {
    try {
      rendererRef?.resetView();
      notify('GLOBE CAMERA RESET');
    } catch (error) {
      notify(`CAMERA RESET FAILED: ${errorText(error)}`);
    }
  }

  function toggleFullscreen(): void {
    if (document.fullscreenElement) {
      void document.exitFullscreen().catch((error: unknown) => notify(`FULLSCREEN EXIT FAILED: ${errorText(error)}`));
      return;
    }
    const element = document.documentElement;
    if (typeof element.requestFullscreen !== 'function') {
      notify('FULLSCREEN API UNAVAILABLE IN THIS BROWSER');
      return;
    }
    void element.requestFullscreen().catch((error: unknown) => notify(`FULLSCREEN UNAVAILABLE: ${errorText(error)}`));
  }

  async function copyOverviewJson(): Promise<void> {
    const overview = displayOverview();
    if (!overview) {
      notify('NO OVERVIEW BUFFER TO COPY');
      return;
    }
    try {
      if (!navigator.clipboard?.writeText) throw new Error('clipboard API unavailable');
      await navigator.clipboard.writeText(JSON.stringify(overview, null, 2));
      const rows =
        overview.series.length +
        overview.geo.length +
        overview.flows.length +
        overview.outages.length +
        overview.bgp_events.length +
        overview.anomalies.length;
      notify(`COPIED ${rows} BUFFER ENTRIES AS JSON`);
    } catch (error) {
      notify(`COPY FAILED: ${errorText(error)}`);
    }
  }

  async function copyViewLink(): Promise<void> {
    try {
      if (!navigator.clipboard?.writeText) throw new Error('clipboard API unavailable');
      const search = buildUrlSearch(
        {
          country: selectedCountry(),
          tab: rightTab() === 'ddos' ? null : rightTab(),
        },
        window.location.search,
      );
      const url = `${window.location.origin}${window.location.pathname}${search}${window.location.hash}`;
      await navigator.clipboard.writeText(url);
      notify('COPIED LINK TO THIS VIEW');
    } catch (error) {
      notify(`COPY LINK FAILED: ${errorText(error)}`);
    }
  }

  function onFullscreenChange(): void {
    setOps(Boolean(document.fullscreenElement));
  }

  /* ---------------------------------------------------------------- */
  /* Keyboard navigation                                               */
  /* ---------------------------------------------------------------- */
  function handleKeyDown(event: KeyboardEvent): void {
    const key = event.key;
    const lower = key.toLowerCase();
    const modifier = event.ctrlKey || event.metaKey;

    if (modifier && lower === 'k') {
      event.preventDefault();
      togglePalette();
      return;
    }
    if (event.altKey || modifier) return;

    const typing = isTypingTarget(event.target);

    if (key === 'Escape') {
      if (paletteOpen()) {
        setPaletteOpen(false);
        return;
      }
      if (helpOpen()) {
        setHelpOpen(false);
        return;
      }
      if (sqlOpen()) {
        setSqlOpen(false);
        return;
      }
      if (typing) return;
      if (selectedCountry()) clearCountry();
      return;
    }

    if (typing) return;
    if (paletteOpen() || helpOpen() || sqlOpen()) return;
    if (event.repeat && key !== '[' && key !== ']') return;

    if (key === ' ') {
      if (replayActive()) {
        event.preventDefault();
        toggleReplayPlay();
      }
      return;
    }

    switch (lower) {
      case ':':
        event.preventDefault();
        togglePalette();
        break;
      case '?':
        event.preventDefault();
        toggleHelp();
        break;
      case 'g':
        focusGlobe();
        break;
      case '1':
        showTab('ddos');
        break;
      case '2':
        showTab('outages');
        break;
      case '3':
        showTab('bgp');
        break;
      case '4':
        openSql();
        break;
      case '5':
        showTab('news');
        break;
      case '6':
        showTab('maritime');
        break;
      case '7':
        showTab('markets');
        break;
      case 'r':
        toggleReplay();
        break;
      case '[':
        event.preventDefault();
        stepReplay(-1);
        break;
      case ']':
        event.preventDefault();
        stepReplay(1);
        break;
      case 'f':
        toggleFullscreen();
        break;
      case 'b':
        toggleSynthetic();
        break;
      default:
        break;
    }
  }

  function paletteActions(): PaletteAction[] {
    return [
      {
        id: 'focus-globe',
        group: 'NAVIGATE',
        label: 'Focus globe observatory',
        hint: 'G',
        keywords: 'earth camera orbit focus',
        run: focusGlobe,
      },
      {
        id: 'tab-ddos',
        group: 'NAVIGATE',
        label: 'Open DDoS & geographic concentration',
        hint: '1',
        keywords: 'ddos attack flows rankings geo',
        run: () => showTab('ddos'),
      },
      {
        id: 'tab-outages',
        group: 'NAVIGATE',
        label: 'Open Internet outage annotations',
        hint: '2',
        keywords: 'outage radar annotations',
        run: () => showTab('outages'),
      },
      {
        id: 'tab-bgp',
        group: 'NAVIGATE',
        label: 'Open BGP routing events',
        hint: '3',
        keywords: 'bgp hijack leak routing',
        run: () => showTab('bgp'),
      },
      {
        id: 'tab-provenance',
        group: 'NAVIGATE',
        label: 'Open data provenance & freshness',
        keywords: 'source confidence freshness provenance',
        run: () => showTab('provenance'),
      },
      {
        id: 'tab-news',
        group: 'NAVIGATE',
        label: 'Open news headlines (scheduled snapshot)',
        hint: '5',
        keywords: 'news fed ecb eia gdelt headlines snapshot',
        run: () => showTab('news'),
      },
      {
        id: 'tab-maritime',
        group: 'NAVIGATE',
        label: 'Open maritime chokepoints & earthquakes',
        hint: '6',
        keywords: 'maritime chokepoints portwatch tankers usgs earthquakes',
        run: () => showTab('maritime'),
      },
      {
        id: 'tab-markets',
        group: 'NAVIGATE',
        label: 'Open markets, crypto & FX',
        hint: '7',
        keywords: 'markets oil brent wti treasury vix crypto fx',
        run: () => showTab('markets'),
      },
      {
        id: 'toggle-chokepoints',
        group: 'NAVIGATE',
        label: showChokepoints()
          ? 'Hide chokepoint transits on map'
          : 'Show chokepoint transits on map',
        keywords: 'map layer chokepoints portwatch tankers',
        run: () => setShowChokepoints((value) => !value),
      },
      {
        id: 'clear-country',
        group: 'NAVIGATE',
        label: 'Clear selected country profile',
        accent: 'amber',
        keywords: 'country selection clear',
        run: clearCountry,
      },
      {
        id: 'open-sql',
        group: 'ANALYSE',
        label: 'Open DuckDB-Wasm SQL console',
        hint: '4',
        keywords: 'sql duckdb query analytics',
        run: openSql,
      },
      {
        id: 'open-alerts',
        group: 'ANALYSE',
        label: 'Open defensive alert rules',
        accent: 'amber',
        keywords: 'alerts threshold rules monitoring',
        run: focusAlertRules,
      },
      {
        id: 'toggle-replay',
        group: 'TEMPORAL',
        label: replayActive() ? 'Exit historical replay' : 'Load historical replay (24h)',
        hint: 'R',
        accent: replayActive() ? 'amber' : 'green',
        keywords: 'replay history timeline temporal',
        run: toggleReplay,
      },
      {
        id: 'play-replay',
        group: 'TEMPORAL',
        label: replayPlaying() ? 'Pause replay playback' : 'Play replay playback',
        hint: 'SPACE',
        keywords: 'play pause replay timeline',
        run: toggleReplayPlay,
      },
      {
        id: 'reset-camera',
        group: 'GLOBE',
        label: 'Reset globe camera',
        keywords: 'camera view earth reset',
        run: resetGlobeCamera,
      },
      {
        id: 'synthetic-toggle',
        group: 'BENCHMARK',
        label: syntheticActive() ? 'Exit synthetic GPU overlay' : 'Toggle synthetic GPU overlay (100,000 primitives)',
        hint: 'B',
        accent: 'red',
        confirmLabel: 'NOT TELEMETRY',
        keywords: 'synthetic benchmark gpu overlay primitives',
        run: toggleSynthetic,
      },
      {
        id: 'synthetic-run',
        group: 'BENCHMARK',
        label: 'Run synthetic GPU benchmark (100,000 primitives, 5s)',
        accent: 'red',
        confirmLabel: 'NOT TELEMETRY',
        keywords: 'benchmark fps performance synthetic webgpu',
        run: () => void runSyntheticBenchmark(),
      },
      {
        id: 'fullscreen',
        group: 'INTERFACE',
        label: ops() ? 'Exit fullscreen operations mode' : 'Enter fullscreen operations mode',
        hint: 'F',
        keywords: 'fullscreen ops mode compact',
        run: toggleFullscreen,
      },
      {
        id: 'help',
        group: 'INTERFACE',
        label: 'Open keyboard shortcuts & data notes',
        hint: '?',
        keywords: 'help shortcuts manual docs',
        run: toggleHelp,
      },
      {
        id: 'copy-overview',
        group: 'INTERFACE',
        label: 'Copy current buffer as JSON',
        keywords: 'copy clipboard json export',
        run: () => void copyOverviewJson(),
      },
      {
        id: 'copy-link',
        group: 'INTERFACE',
        label: 'Copy link to this view',
        keywords: 'share link url deep link copy',
        run: () => void copyViewLink(),
      },
    ];
  }

  /* ---------------------------------------------------------------- */
  /* Lifecycle                                                         */
  /* ---------------------------------------------------------------- */
  onMount(() => {
    stopSmoothScroll = setupSmoothScroll();
    stopVanta = startVantaBackground(vantaHost);
    stopBoot = animateBoot(document.querySelector('.app') ?? document.body);

    void refreshAll();
    void refreshMarket();
    void initWasm();

    liveRefreshTimer = window.setInterval(() => setNowMs(Date.now()), 1000);
    pollTimer = window.setInterval(() => void refreshAll(), POLL_MS);
    marketTimer = window.setInterval(() => void refreshMarket(), MARKET_POLL_MS);

    window.addEventListener('keydown', handleKeyDown);
    document.addEventListener('fullscreenchange', onFullscreenChange);

    streamClient = new StreamClient({
      enabled: !STATIC_DEMO && !LIVE_PUBLIC,
      onEnvelope: (envelope, byteLength) => {
        setFramesReceived((count) => count + 1);
        const receivedAt = Date.now();
        frameTimes = frameTimes.filter((stamp) => receivedAt - stamp <= 60_000);
        frameTimes.push(receivedAt);
        setFramesPerMinute(frameTimes.length);
        const entry = addDiag({
          dir: 'RX',
          label: envelope.kindName,
          bytes: byteLength,
          eventId: envelope.eventId,
          seriesKey: envelope.seriesKey,
          note: `v${envelope.schemaVersion}${envelope.pointsLength ? ` · ${envelope.pointsLength} pts` : ''}`,
        });
        setLastFrame(entry);
        scheduleRefetch();
      },
      onControl: (control) => {
        if (control.type === 'hello') {
          addDiag({ dir: 'CTL', label: 'HELLO', note: `SCHEMA v${String(control.schema_version ?? '?')}` });
        } else if (control.type === 'upstream') {
          addDiag({ dir: 'CTL', label: 'UPSTREAM', note: String(control.state ?? 'unknown').toUpperCase() });
        } else if (control.type !== 'heartbeat') {
          addDiag({ dir: 'CTL', label: control.type.toUpperCase(), note: 'CONTROL' });
        }
      },
      onRejected: (reason, byteLength) => {
        setFramesRejected((count) => count + 1);
        addDiag({ dir: 'ERR', label: 'FRAME REJECTED', bytes: byteLength, note: reason });
      },
      onStatus: (status) => {
        setStreamStatus(status);
        const key = `${status.mode}:${status.state}:${status.attempt}`;
        if (key === lastStreamDiag) return;
        const hadPrevious = lastStreamDiag !== '';
        lastStreamDiag = key;
        if (!hadPrevious && status.state === 'connecting') return;
        addDiag({
          dir: 'SYS',
          label: `LINK ${status.mode}`,
          note: `${status.state.toUpperCase()}${status.attempt ? ` · RETRY ${status.attempt}` : ''}${
            status.lastError ? ` · ${status.lastError}` : ''
          }`,
        });
      },
      onLog: (line) => {
        addDiag({ dir: 'SYS', label: 'LINK', note: line });
      },
    });
    void streamClient.connect();
  });

  onCleanup(() => {
    stopBoot?.();
    stopBoot = undefined;
    stopSmoothScroll?.();
    stopSmoothScroll = undefined;
    stopVanta?.();
    stopVanta = undefined;
    if (liveRefreshTimer !== undefined) window.clearInterval(liveRefreshTimer);
    if (pollTimer !== undefined) window.clearInterval(pollTimer);
    if (marketTimer !== undefined) window.clearInterval(marketTimer);
    if (refetchTimer !== undefined) clearTimeout(refetchTimer);
    if (toastTimer !== undefined) clearTimeout(toastTimer);
    window.removeEventListener('keydown', handleKeyDown);
    document.removeEventListener('fullscreenchange', onFullscreenChange);
    streamClient?.close();
    streamClient = null;
    rendererRef = null;
  });

  /* ---------------------------------------------------------------- */
  /* Render                                                            */
  /* ---------------------------------------------------------------- */
  const overview = () => displayOverview();
  const effectiveDataState = (): DataState | null => displayOverview()?.data_state ?? null;

  return (
    <div
      class="app"
      classList={{
        'ops-mode': ops(),
        'is-replay': usingReplay(),
        'is-synthetic': syntheticActive() || benchmarkRunning(),
      }}
    >
      <div class="vanta-bg" ref={vantaHost} aria-hidden="true" />

      <div class="crt-overlay" aria-hidden="true" />

      <TopBar
        nowMs={nowMs()}
        stateLabel={stateDescriptor().label}
        stateTone={stateDescriptor().tone}
        freshness={ageOrDash(overview()?.feed.last_fetched_at)}
        replay={usingReplay()}
        synthetic={syntheticActive() || benchmarkRunning()}
        ops={ops()}
        streamLabel={transportLabel(streamStatus())}
        streamState={streamStatus().state}
        healthClickhouse={health()?.dependencies.clickhouse}
        healthNats={health()?.dependencies.nats}
        onOpenPalette={togglePalette}
        onToggleFullscreen={toggleFullscreen}
        onOpenHelp={toggleHelp}
      />

      <Show when={syntheticActive() || benchmarkRunning()}>
        <div class="synthetic-rail" role="alert">
          <span class="synthetic-warning" aria-hidden="true">
            ▲
          </span>
          SYNTHETIC BENCHMARK — NOT TELEMETRY
          <span class="synthetic-rail-note">PROCEDURAL GPU PRIMITIVES ONLY · NEVER WRITTEN TO CLICKHOUSE OR NATS</span>
          <Show when={benchmarkRunning()}>
            <span class="synthetic-running">MEASURING…</span>
          </Show>
        </div>
      </Show>

      <Show when={STATIC_DEMO}>
        <div class="synthetic-rail" role="alert">
          <span class="synthetic-warning" aria-hidden="true">
            ▲
          </span>
          SYNTHETIC DEMO SNAPSHOT — NOT LIVE TELEMETRY
          <span class="synthetic-rail-note">
            CAPTURED FROM THE LABELLED FIXTURE PIPELINE · NO GATEWAY RUNS ON THIS STATIC SITE · TIMESTAMPS SHIFTED TO PAGE LOAD
          </span>
        </div>
      </Show>

      <main class="workspace">
        <aside class="col-left" aria-label="Alert rules and replay">
          <AlertPanel
            rules={alertRules()}
            alerts={alertEvaluation().alerts}
            engineLabel={alertEngineLabel()}
            baselineCount={alertEvaluation().baselines.length}
            seriesCount={overview()?.series.length ?? 0}
            nowMs={alertNow()}
            replayContext={usingReplay()}
            wasmError={wasmError()}
            onChange={updateRules}
          />

          <ReplayPanel
            active={replayActive()}
            loading={replayLoading()}
            playing={replayPlaying()}
            error={replayError()}
            frameCount={replayFrames().length}
            cursor={replayCursor()}
            frameFetchedAt={replayFrame()?.fetched_at ?? null}
            frameObservedAt={replayFrame()?.observed_at ?? null}
            firstFetchedAt={replayFrames()[0]?.fetched_at ?? null}
            lastFetchedAt={replayFrames()[replayFrames().length - 1]?.fetched_at ?? null}
            onToggle={toggleReplay}
            onPlayToggle={toggleReplayPlay}
            onStep={stepReplay}
            onCursor={setReplayIndex}
          />
        </aside>

        <section class="col-center" aria-label="Global observatory">
          <GlobeViewport
            overview={overview()}
            dataState={effectiveDataState()}
            usingReplay={usingReplay()}
            syntheticActive={syntheticActive()}
            benchmarkRunning={benchmarkRunning()}
            syntheticPrimitives={syntheticPrimitives()}
            benchmarkResult={benchmarkResult()}
            benchmarkError={benchmarkError()}
            gatewayError={gatewayError()}
            chokepoints={market()?.portwatch.status === 'ok' ? market()!.portwatch.data ?? [] : []}
            localNewsCounts={localNewsCounts()}
            showChokepoints={showChokepoints()}
            onToggleChokepoints={() => setShowChokepoints((value) => !value)}
            selectedChokepoint={selectedChokepoint()}
            onSelectChokepoint={handleSelectChokepoint}
            selectedCountry={selectedCountry()}
            onSelectCountry={handleGlobeSelect}
            onReady={(renderer) => {
              rendererRef = renderer;
            }}
            onStats={(stats) => {
              setGpuStats(stats);
              if (stats) setGpuError(null);
            }}
            onError={(message) => setGpuError(message)}
            onExitSynthetic={exitSynthetic}
            onDismissBenchmarkError={() => setBenchmarkError(null)}
          />

          <MarketTicker market={market()} nowMs={nowMs()} loading={marketLoading()} />

          <section class="center-metrics" aria-label="Current buffer summary">
            <div class="metric-cell">
              <span class="metric-key">BUFFER</span>
              <span class={`metric-val tone-${stateDescriptor().tone}`}>{stateDescriptor().label}</span>
            </div>
            <div class="metric-cell">
              <span class="metric-key">LAST FETCH</span>
              <span class="metric-val">{ageOrDash(overview()?.feed.last_fetched_at)}</span>
            </div>
            <div class="metric-cell">
              <span class="metric-key">OBSERVED</span>
              <span class="metric-val">
                {overview()?.feed.latest_observation_at ? fmtUtcCompact(overview()!.feed.latest_observation_at!) : '—'}
              </span>
            </div>
            <div class="metric-cell">
              <span class="metric-key">BUFFER ROWS</span>
              <span class="metric-val">{bufferRows().toLocaleString('en-US')}</span>
            </div>
            <div class="metric-cell">
              <span class="metric-key">ANOMALIES</span>
              <span class="metric-val" classList={{ 'tone-red': (overview()?.anomalies.length ?? 0) > 0 }}>
                {overview()?.anomalies.length ?? 0}
              </span>
            </div>
            <div class="metric-cell">
              <span class="metric-key">ALERT ENGINE</span>
              <span class="metric-val" classList={{ 'tone-green': alertEngineLabel().startsWith('WASM') }}>{alertEngineLabel()}</span>
            </div>
            <div class="metric-cell">
              <span class="metric-key">SELECTED</span>
              <span class="metric-val" classList={{ 'tone-amber': Boolean(selectedCountry()) }}>
                {selectedCountry() ?? '—'}
              </span>
            </div>
          </section>

          <section class="panel charts-panel" aria-label="Layer trend charts">
            <header class="panel-head">
              <div>
                <div class="panel-kicker">SIGNAL ANALYSIS</div>
                <h2 class="panel-title">LAYER TRENDS</h2>
              </div>
              <span class="mini-chip tone-green">{LIVE_PUBLIC ? 'PUBLIC APIS · LIVE' : 'LIVE FEEDS · AGG'}</span>
            </header>
            <div class="charts-stack">
              <For each={LIVE_PUBLIC ? LIVE_SERIES_KEY_ORDER : chartKeys()}>
                {(key, index) => (
                  <ChartCard
                    index={index()}
                    seriesKey={key}
                    accent={SERIES_META[key]?.accent ?? LIVE_SERIES_META[key]?.accent ?? 'green'}
                    series={seriesFor(key)}
                    anomalies={overview()?.anomalies ?? []}
                    nowMs={nowMs()}
                    replay={usingReplay()}
                  />
                )}
              </For>
            </div>
            <div class="truth-note">
              {LIVE_PUBLIC
                ? 'LIVE PUBLIC-API DATA (IODA + RIPE RIS) · SOURCES SHOWN PER PANEL · EMPTY PANELS MEAN NO VALIDATED DATA'
                : 'LIVE AGGREGATE PUBLIC THREAT TELEMETRY · NOT INDIVIDUALLY OBSERVED ATTACKS · EMPTY PANELS MEAN NO VALIDATED DATA'}
            </div>
          </section>
        </section>

        <aside class="col-right" aria-label="Intelligence feeds and country profile">
          <IntelligencePanel
            tab={rightTab()}
            onTab={setRightTab}
            overview={overview()}
            nowMs={alertNow()}
            usingReplay={usingReplay()}
            selectedCountry={selectedCountry()}
            onSelectCountry={handleRankSelect}
            onLocateCountry={locateCountry}
            ddosLayer={ddosLayer()}
            onDdosLayer={setDdosLayer}
            ddosDirection={ddosDirection()}
            onDdosDirection={setDdosDirection}
            market={market()}
            marketLoading={marketLoading()}
            marketError={marketError()}
            onMarketRetry={() => void refreshMarket(true)}
            selectedChokepoint={selectedChokepoint()}
            onSelectChokepoint={handleSelectChokepoint}
          />
        </aside>
      </main>

      <StreamStrip
        streamStatus={streamStatus()}
        framesReceived={framesReceived()}
        framesRejected={framesRejected()}
        framesPerMinute={framesPerMinute()}
        lastFrame={lastFrame()}
        recent={recentDiag()}
        wasmState={wasmState()}
        wasmError={wasmError()}
        duckStatus={duckStatus()}
        duckMessage={duckMessage()}
        gpuStats={gpuStats()}
        gpuError={gpuError()}
        nowMs={nowMs()}
      />

      <CommandPalette open={paletteOpen()} actions={paletteActions()} onClose={() => setPaletteOpen(false)} />

      <HelpOverlay open={helpOpen()} onClose={() => setHelpOpen(false)} />

      <SqlConsole
        open={sqlOpen()}
        overview={overview() ?? emptyOverview(nowMs())}
        replay={usingReplay()}
        onClose={() => setSqlOpen(false)}
        onStatus={(status, message) => {
          setDuckStatus(status);
          setDuckMessage(message);
        }}
      />

      <Show when={toast()}>{(message) => <div class="toast" role="status">{message()}</div>}</Show>

      <Show when={meta()}>
        {(gatewayMeta) => (
          <div class="sr-only" aria-live="off">
            NEXUS gateway {gatewayMeta().version} · protocol v{gatewayMeta().protocol_version} · schema v
            {gatewayMeta().schema_version}
          </div>
        )}
      </Show>
    </div>
  );
}
