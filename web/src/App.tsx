import { createEffect, createMemo, createSignal, For, lazy, on, onCleanup, onMount, Show, Suspense } from 'solid-js';
import { AlertPanel } from './components/AlertPanel';
import { createIntelligenceMonitor } from './lib/createIntelligenceMonitor';
import { createTerminalDesk } from './lib/createTerminalDesk';
import { ChartCard } from './components/ChartCard';
import { CommandPalette } from './components/CommandPalette';
import { GlobeViewport } from './components/GlobeViewport';
import { HelpOverlay } from './components/HelpOverlay';
import { TerminalScreen } from './components/TerminalScreen';
import { MarketTicker } from './components/MarketTicker';
import {
  IntelligencePanel,
  type DdosDirection,
  type DdosLayer,
  type RightTab,
} from './components/IntelligencePanel';
import { NowStrip } from './components/NowStrip';
import { ReplayPanel } from './components/ReplayPanel';
import { StreamStrip } from './components/StreamStrip';
import { TopBar } from './components/TopBar';
import { WatchlistPanel } from './components/WatchlistPanel';
import type { BenchmarkResult, GlobeRenderer, GlobeStats } from './gpu';
import {
  BUILTIN_ALERT_PRESETS,
  clampStaleSeconds,
  clampZThreshold,
  deleteUserPreset,
  evaluateAlerts,
  loadAlertRules,
  loadUserPresets,
  saveAlertRules,
  saveUserPresets,
  upsertUserPreset,
  type AlertPreset,
  type AlertRuleConfig,
} from './lib/alerts';
import { getHealth, getMeta, getOverview, getReplay, LIVE_PUBLIC, STATIC_DEMO } from './lib/api';
import { fmtAge, fmtUtcCompact, isHttpUrl } from './lib/format';
import { loadFlightSnapshot, type FlightSnapshot } from './lib/flights';
import { getCountryCenter } from './lib/countryGeometry';
import {
  fetchCountryWeather,
  fetchHazardOverview,
  fetchSpaceWeather,
  type CountryWeather,
  type HazardOverview,
  type SpaceWeather,
} from './lib/environment';
import { fetchCyberOverview, type CyberOverview } from './lib/cyber';
import { loadMarketHistory, type MarketHistory } from './lib/history';
import {
  clearMarketCache,
  fetchMarketOverview,
  fetchTerminalMarketOverview,
  snapshotLocalNewsCounts,
  type MarketOverview,
  type MarketSourceResult,
} from './lib/marketLive';
import { animateBoot } from './lib/motion';
import type { PaletteAction } from './lib/palette';
import { buildReplayFrames, clampReplayCursor, overviewFromReplayFrame } from './lib/replay';
import {
  clipLabel,
  matchChokepoints,
  matchCountries,
  matchNews,
  matchQuakes,
  searchableCountries,
} from './lib/search';
import {
  buildUrlSearch,
  isTerminalHistoryEntry,
  parseUrlState,
  screenFromSearch,
  type Screen,
  type UrlGlobeView,
  type UrlStateInput,
  type ViewMode,
} from './lib/urlState';
import {
  MAX_WATCHLIST,
  loadLastVisit,
  loadWatchlist,
  saveLastVisit,
  saveWatchlist,
  toggleWatchlist,
} from './lib/watchlist';
import type { MapView } from './lib/worldMap';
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

/** DuckDB-Wasm is large; load the SQL console (and its JS bundle) on first open. */
const SqlConsole = lazy(() =>
  import('./components/SqlConsole').then((module) => ({ default: module.SqlConsole })),
);

const POLL_MS = 15_000;
const MARKET_POLL_MS = 65_000;
const STREAM_REFETCH_MS = 350;
const REPLAY_WINDOW_MS = 24 * 60 * 60 * 1000;
const SYNTHETIC_PRIMITIVES = 100_000;
const DIAG_LIMIT = 40;
const HAZARDS_POLL_MS = 5 * 60_000;
/** Cyber feeds: KEV and Tor change hourly at most; GitHub allows 60 anonymous requests an hour. */
const CYBER_POLL_MS = 15 * 60_000;
const SPACE_POLL_MS = 2 * 60_000;
const WEATHER_CACHE_MS = 10 * 60_000;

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

  /* Shareable view state (initial values can come from the URL) */
  const initialUrl = parseUrlState(typeof window !== 'undefined' ? window.location.search : '');

  /* Defensive local rules (URL rules win; presets are saved in this browser) */
  const [alertRules, setAlertRules] = createSignal<AlertRuleConfig>(
    initialUrl.rules ?? loadAlertRules(safeStorage()),
  );
  const [userPresets, setUserPresets] = createSignal<AlertPreset[]>(loadUserPresets(safeStorage()));
  const allPresets = createMemo<AlertPreset[]>(() => [...BUILTIN_ALERT_PRESETS, ...userPresets()]);

  /* Local watchlist and previous-visit time (this browser only) */
  const [watchlist, setWatchlist] = createSignal<string[]>(loadWatchlist(safeStorage()));
  const [lastVisit, setLastVisit] = createSignal<number | null>(loadLastVisit(safeStorage()));

  /* Intelligence navigation */
  const [rightTab, setRightTab] = createSignal<RightTab>(initialUrl.tab ?? 'ddos');
  const [selectedCountry, setSelectedCountry] = createSignal<string | null>(initialUrl.country);
  const [ddosLayer, setDdosLayer] = createSignal<DdosLayer>('L3');
  const [ddosDirection, setDdosDirection] = createSignal<DdosDirection>('origin');
  const [compareCountry, setCompareCountry] = createSignal<string | null>(initialUrl.compare);
  const [newsQuery, setNewsQuery] = createSignal(initialUrl.query ?? '');
  const [newsSource, setNewsSource] = createSignal(initialUrl.source ?? 'all');

  /* Map / globe view and layers (shareable) */
  const [viewMode, setViewMode] = createSignal<ViewMode>(initialUrl.view ?? 'map');
  const [mapView, setMapView] = createSignal<MapView | null>(initialUrl.map);
  const [globeView, setGlobeView] = createSignal<UrlGlobeView | null>(initialUrl.globe);

  /* Market and maritime data (public browser APIs + static snapshot) */
  const [market, setMarket] = createSignal<MarketOverview | null>(null);
  /* Terminal-screen market read: only snapshot and CoinGecko; never the dashboard-only legs. */
  const [terminalMarket, setTerminalMarket] = createSignal<MarketOverview | null>(null);
  const [marketLoading, setMarketLoading] = createSignal(true);
  const [marketError, setMarketError] = createSignal<string | null>(null);
  const [history, setHistory] = createSignal<MarketSourceResult<MarketHistory> | null>(null);
  const [historyLoading, setHistoryLoading] = createSignal(true);
  const [showChokepoints, setShowChokepoints] = createSignal(initialUrl.chokepoints ?? true);
  const [showQuakes, setShowQuakes] = createSignal(initialUrl.quakes ?? true);
  const [showVessels, setShowVessels] = createSignal(initialUrl.vessels ?? true);
  const [showHazards, setShowHazards] = createSignal(initialUrl.hazards ?? true);
  const [selectedChokepoint, setSelectedChokepoint] = createSignal<string | null>(null);
  const [selectedVessel, setSelectedVessel] = createSignal<string | null>(null);
  const [flights, setFlights] = createSignal<MarketSourceResult<FlightSnapshot> | null>(null);
  const [flightsLoading, setFlightsLoading] = createSignal(false);
  /* Environment feeds (hazards, space weather, country weather) */
  const [hazards, setHazards] = createSignal<HazardOverview | null>(null);
  const [hazardsLoading, setHazardsLoading] = createSignal(true);
  const [cyber, setCyber] = createSignal<CyberOverview | null>(null);
  const [cyberLoading, setCyberLoading] = createSignal(true);
  const [space, setSpace] = createSignal<MarketSourceResult<SpaceWeather> | null>(null);
  const [spaceLoading, setSpaceLoading] = createSignal(true);
  const [countryWeather, setCountryWeather] = createSignal<{
    cc: string;
    result: MarketSourceResult<CountryWeather>;
  } | null>(
    null,
  );
  const [countryWeatherLoading, setCountryWeatherLoading] = createSignal(false);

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
  /* Top-level screen: the dashboard, or the dedicated multi-API terminal (?screen=terminal). */
  const [screen, setScreen] = createSignal<Screen>(
    screenFromSearch(typeof window !== 'undefined' ? window.location.search : ''),
  );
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
  let flightsTimer: number | undefined;
  let hazardsTimer: number | undefined;
  let cyberTimer: number | undefined;
  let spaceTimer: number | undefined;
  let refetchTimer: ReturnType<typeof setTimeout> | undefined;
  let toastTimer: ReturnType<typeof setTimeout> | undefined;
  let refreshing = false;
  let refreshQueued = false;
  let diagSeq = 0;
  let frameTimes: number[] = [];
  let lastStreamDiag = '';
  let replayRequest = 0;
  let flightsRequest = 0;
  let weatherRequest = 0;
  let savedWindowScroll = 0;
  let savedColumnScroll: Array<[string, number]> = [];
  let terminalLeaving = false;
  const weatherCache = new Map<
    string,
    { at: number; result: MarketSourceResult<CountryWeather> }
  >();

  /* Multi-API terminal desk: feeds load only while the terminal screen is open. */
  const terminalDesk = createTerminalDesk();
  /* Deep link: run the lookup named in the URL (?screen=terminal&lookup=...). */
  if (initialUrl.screen === 'terminal' && initialUrl.lookup) {
    void terminalDesk.runCommand(initialUrl.lookup);
  }

  /* ---------------------------------------------------------------- */
  /* Derived state                                                     */
  /* ---------------------------------------------------------------- */
  const marketSnapshot = createMemo(() => {
    const result = market()?.snapshot;
    return result?.status === 'ok' && result.data ? result.data : null;
  });
  const localNewsCounts = createMemo(() => {
    const snapshot = marketSnapshot();
    return snapshot ? snapshotLocalNewsCounts(snapshot) : new Map<string, number>();
  });
  const marketQuakes = createMemo(() => {
    const result = market()?.usgs;
    return result?.status === 'ok' && result.data ? result.data : [];
  });
  const marketChokepoints = createMemo(() => {
    const result = market()?.portwatch;
    return result?.status === 'ok' && result.data ? result.data : [];
  });
  const marketVessels = createMemo(() => {
    const result = market()?.vessels;
    return result?.status === 'ok' && result.data ? result.data : [];
  });
  const hazardDisasters = createMemo(() => {
    const result = hazards()?.gdacs;
    return result?.status === 'ok' && result.data ? result.data : [];
  });
  const hazardEvents = createMemo(() => {
    const result = hazards()?.eonet;
    return result?.status === 'ok' && result.data ? result.data : [];
  });
  const selectedCountryWeather = createMemo(() => {
    const entry = countryWeather();
    const cc = selectedCountry();
    return cc && entry && entry.cc === cc ? entry.result : null;
  });
  const selectedCountryWeatherLoading = createMemo(
    () => Boolean(selectedCountry()) && selectedCountryWeather() === null && countryWeatherLoading(),
  );

  createEffect(() => {
    terminalDesk.setActive(screen() === 'terminal');
  });

  /** Everything the URL encodes; defaults are omitted inside buildUrlSearch. */
  function currentUrlState(): UrlStateInput {
    return {
      country: selectedCountry(),
      tab: rightTab() === 'ddos' ? null : rightTab(),
      screen: screen() === 'terminal' ? 'terminal' : null,
      lookup: screen() === 'terminal' ? terminalDesk.lookupQuery() : null,
      view: viewMode() === 'map' ? null : viewMode(),
      chokepoints: showChokepoints() ? null : false,
      quakes: showQuakes() ? null : false,
      vessels: showVessels() ? null : false,
      hazards: showHazards() ? null : false,
      map: mapView(),
      globe: globeView(),
      compare: compareCountry(),
      rules: alertRules(),
      query: newsQuery(),
      source: newsSource() === 'all' ? null : newsSource(),
    };
  }

  createEffect(() => {
    if (typeof window === 'undefined') return;
    const search = buildUrlSearch(currentUrlState(), window.location.search);
    try {
      // Keep any history state (the terminal entry marker) on the current entry.
      window.history.replaceState(window.history.state, '', `${window.location.pathname}${search}${window.location.hash}`);
    } catch {
      // URL sync is best-effort (for example in sandboxed frames).
    }
  });

  createEffect(() => {
    if (typeof document === 'undefined') return;
    document.title =
      screen() === 'terminal'
        ? 'NEXUS // MULTI-API TERMINAL'
        : 'NEXUS // GLOBAL CYBER THREAT INTELLIGENCE';
  });

  const usingReplay = createMemo(() => replayActive() && replayFrames().length > 0);
  const intelligenceMonitor = createIntelligenceMonitor({
    storage: safeStorage(),
    now: nowMs,
    watchlist,
    paused: () => STATIC_DEMO || replayActive() || syntheticActive() || benchmarkRunning(),
    inputs: () => ({ overview: liveOverview(), market: market(), hazards: hazards(), now: nowMs() }),
  });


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
    if (LIVE_PUBLIC) {
      return gatewayError()
        ? { label: 'LIVE SOURCES UNREACHABLE', tone: 'red' }
        : { label: 'LIVE PUBLIC FEED', tone: 'green' };
    }
    if (gatewayError()) return { label: 'GATEWAY OFFLINE', tone: 'red' };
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
    if (screen() !== 'dashboard') return;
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
        if (screen() === 'dashboard') void refreshAll();
      }
    }
  }

  function scheduleRefetch(): void {
    // Stream envelopes can arrive while the terminal screen is open; refetch
    // only the dashboard, never behind the terminal.
    if (screen() !== 'dashboard') return;
    if (refetchTimer !== undefined) clearTimeout(refetchTimer);
    refetchTimer = setTimeout(() => {
      refetchTimer = undefined;
      if (screen() === 'dashboard') void refreshAll();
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

  /** Terminal screen: only snapshot + CoinGecko are requested; dashboard legs stay idle. */
  async function refreshTerminalMarket(): Promise<void> {
    try {
      setTerminalMarket(await fetchTerminalMarketOverview());
    } catch {
      // Each source carries its own error row; keep any previous subset.
    }
  }

  function keepLastGood<T>(
    previous: MarketSourceResult<T> | undefined,
    next: MarketSourceResult<T>,
  ): MarketSourceResult<T> {
    if (next.status !== 'ok' && previous?.status === 'ok' && previous.data) return previous;
    return next;
  }

  async function refreshHazards(): Promise<void> {
    if (!hazards()) setHazardsLoading(true);
    try {
      const next = await fetchHazardOverview();
      const previous = hazards();
      const eonet = keepLastGood(previous?.eonet, next.eonet);
      const gdacs = keepLastGood(previous?.gdacs, next.gdacs);
      if (previous && (eonet !== next.eonet || gdacs !== next.gdacs)) {
        notify('HAZARD FEED REFRESH FAILED — SHOWING LAST GOOD ROWS');
      }
      setHazards({ generated_at: next.generated_at, eonet, gdacs });
    } catch (error) {
      notify(`HAZARD FETCH FAILED: ${errorText(error)}`);
    } finally {
      setHazardsLoading(false);
    }
  }

  async function refreshCyber(): Promise<void> {
    if (!cyber()) setCyberLoading(true);
    try {
      const next = await fetchCyberOverview();
      const previous = cyber();
      const kev = keepLastGood(previous?.kev, next.kev);
      const epss = keepLastGood(previous?.epss, next.epss);
      const advisories = keepLastGood(previous?.advisories, next.advisories);
      const tor = keepLastGood(previous?.tor, next.tor);
      if (previous && (kev !== next.kev || epss !== next.epss || advisories !== next.advisories || tor !== next.tor)) {
        notify('CYBER FEED REFRESH FAILED — SHOWING LAST GOOD ROWS');
      }
      setCyber({ generated_at: next.generated_at, kev, epss, advisories, tor });
    } catch (error) {
      notify(`CYBER FETCH FAILED: ${errorText(error)}`);
    } finally {
      setCyberLoading(false);
    }
  }

  async function refreshSpace(): Promise<void> {
    if (!space()) setSpaceLoading(true);
    try {
      const next = await fetchSpaceWeather();
      const previous = space();
      if (next.status !== 'ok' && previous?.status === 'ok' && previous.data) {
        notify(
          `SPACE WEATHER REFRESH FAILED — SHOWING LAST GOOD DATA (${next.error ?? 'request failed'})`,
        );
        return;
      }
      setSpace(next);
    } catch (error) {
      notify(`SPACE WEATHER FETCH FAILED: ${errorText(error)}`);
    } finally {
      setSpaceLoading(false);
    }
  }

  async function refreshCountryWeather(code: string): Promise<void> {
    const cc = code.trim().toUpperCase();
    // Every selection invalidates earlier in-flight requests, including cached
    // and empty-code paths, so a slow response can never replace another country.
    const request = ++weatherRequest;
    setCountryWeatherLoading(false);
    if (!cc) {
      setCountryWeather(null);
      return;
    }
    const center = getCountryCenter(cc);
    if (!center) {
      setCountryWeather(null);
      return;
    }
    const cached = weatherCache.get(cc);
    if (cached && Date.now() - cached.at < WEATHER_CACHE_MS) {
      setCountryWeather({ cc, result: cached.result });
      return;
    }
    setCountryWeatherLoading(true);
    try {
      const result = await fetchCountryWeather(center.lat, center.lon);
      if (request !== weatherRequest) return;
      if (result.status === 'ok') {
        weatherCache.set(cc, { at: Date.now(), result });
        setCountryWeather({ cc, result });
      } else if (cached) {
        notify(`WEATHER REFRESH FAILED — SHOWING LAST GOOD WEATHER FOR ${cc}`);
        setCountryWeather({ cc, result: cached.result });
      } else {
        setCountryWeather({ cc, result });
      }
    } catch (error) {
      if (request !== weatherRequest) return;
      notify(`WEATHER FETCH FAILED: ${errorText(error)}`);
    } finally {
      if (request === weatherRequest) setCountryWeatherLoading(false);
    }
  }

  async function refreshHistory(): Promise<void> {
    if (!history()) setHistoryLoading(true);
    try {
      setHistory(await loadMarketHistory());
    } catch (error) {
      notify(`HISTORY LOAD FAILED: ${errorText(error)}`);
    } finally {
      setHistoryLoading(false);
    }
  }

  async function refreshFlights(): Promise<void> {
    const request = ++flightsRequest;
    setFlightsLoading(true);
    try {
      const next = await loadFlightSnapshot();
      if (request !== flightsRequest) return;
      const previous = flights();
      if (next.status !== 'ok' && previous?.status === 'ok' && previous.data) {
        // A failed refresh keeps the last good snapshot; freshness still ages to STALE.
        notify(`FLIGHT SNAPSHOT REFRESH FAILED — SHOWING LAST GOOD SNAPSHOT (${next.error ?? 'request failed'})`);
        return;
      }
      setFlights(next);
    } catch (error) {
      if (request !== flightsRequest) return;
      notify(`FLIGHT SNAPSHOT FAILED: ${errorText(error)}`);
    } finally {
      if (request === flightsRequest) setFlightsLoading(false);
    }
  }

  /** Fetch the snapshot only while the flights board is on screen. */
  function maybeRefreshFlights(): void {
    if (flightsLoading()) return;
    const current = flights();
    if (current && current.status === 'ok' && current.observed_at !== null && Date.now() - current.observed_at <= 240_000) {
      return;
    }
    void refreshFlights();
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

  function applyAlertPreset(preset: AlertPreset): void {
    updateRules({ ...preset.rules });
    notify(`ALERT PRESET APPLIED · ${preset.name.toUpperCase()}`);
  }

  function saveAlertPreset(name: string): void {
    const next = upsertUserPreset(allPresets(), name, alertRules());
    const users = next.filter((preset) => !preset.builtin);
    setUserPresets(users);
    saveUserPresets(safeStorage(), users);
    notify(`ALERT PRESET SAVED · ${name.trim().toUpperCase()}`);
  }

  function removeAlertPreset(id: string): void {
    const next = deleteUserPreset(allPresets(), id).filter((preset) => !preset.builtin);
    setUserPresets(next);
    saveUserPresets(safeStorage(), next);
    notify('ALERT PRESET REMOVED');
  }

  function toggleWatch(cc: string): void {
    const code = cc.trim().toUpperCase();
    const current = watchlist();
    const next = toggleWatchlist(current, code);
    const unchanged = next.length === current.length && next.every((item, index) => item === current[index]);
    if (unchanged) {
      if (current.length >= MAX_WATCHLIST) notify(`WATCHLIST FULL · ${MAX_WATCHLIST} COUNTRIES MAX`);
      return;
    }
    setWatchlist(next);
    saveWatchlist(safeStorage(), next);
    notify(next.includes(code) ? `WATCHING ${code}` : `REMOVED ${code} FROM WATCHLIST`);
  }

  const persistLastVisit = (): void => {
    saveLastVisit(safeStorage(), Date.now());
  };

  function selectWatchedCountry(cc: string): void {
    locateCountry(cc);
    setRightTab('country');
  }

  function handleSelectQuake(id: string): void {
    const quake = marketQuakes().find((event) => event.id === id);
    setRightTab('maritime');
    focusSelector('.col-right');
    if (quake) notify(`M${quake.magnitude.toFixed(1)} EARTHQUAKE · ${quake.place.toUpperCase()}`);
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
    setSelectedVessel(null);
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

  /** Map click: contextual data tabs follow the map selection without closing. */
  function handleGlobeSelect(cc: string | null): void {
    if (cc) {
      setSelectedChokepoint(null);
      setSelectedVessel(null);
      setSelectedCountry(cc.toUpperCase());
      if (rightTab() !== 'news' && rightTab() !== 'markets' && rightTab() !== 'graph' && rightTab() !== 'alerts') setRightTab('country');
    } else {
      setSelectedCountry(null);
    }
  }

  function handleSelectChokepoint(portid: string | null): void {
    if (portid) {
      setSelectedCountry(null);
      setSelectedVessel(null);
      setSelectedChokepoint(portid);
      setRightTab('maritime');
    } else {
      setSelectedChokepoint(null);
    }
  }

  function handleSelectVessel(mmsi: string | null): void {
    if (mmsi) {
      setSelectedCountry(null);
      setSelectedChokepoint(null);
      setSelectedVessel(mmsi);
      setRightTab('vessels');
      focusSelector('.col-right');
    } else {
      setSelectedVessel(null);
    }
  }

  function openFlights(): void {
    setViewMode('flights');
    focusGlobe();
    // The board mounts on the next render; hand it keyboard focus then.
    window.setTimeout(focusGlobe, 40);
  }

  function clearCountry(): void {
    setSelectedCountry(null);
    setSelectedChokepoint(null);
    setSelectedVessel(null);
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

  const DASHBOARD_SCROLL_AREAS = ['.col-left', '.col-center', '.tab-content'] as const;

  /** Save the dashboard scroll offsets before the terminal screen replaces it. */
  function saveDashboardScroll(): void {
    if (typeof window === 'undefined') return;
    savedWindowScroll = window.scrollY;
    savedColumnScroll = [];
    for (const selector of DASHBOARD_SCROLL_AREAS) {
      const element = document.querySelector<HTMLElement>(selector);
      if (element) savedColumnScroll.push([selector, element.scrollTop]);
    }
  }

  /** Put the dashboard back where it was when the terminal screen closes. */
  function restoreDashboardScroll(): void {
    if (typeof window === 'undefined') return;
    for (const [selector, top] of savedColumnScroll) {
      const element = document.querySelector<HTMLElement>(selector);
      if (element) element.scrollTop = top;
    }
    window.scrollTo({ top: savedWindowScroll, left: 0, behavior: 'auto' });
  }

  /** Open the dedicated terminal screen. It gets its own history entry. */
  function openTerminal(): void {
    if (screen() === 'terminal') return;
    terminalLeaving = false;
    setPaletteOpen(false);
    setHelpOpen(false);
    setSqlOpen(false);
    saveDashboardScroll();
    try {
      if (typeof window !== 'undefined') {
        const search = buildUrlSearch(
          { ...currentUrlState(), screen: 'terminal' },
          window.location.search,
        );
        window.history.pushState(
          { nexusScreen: 'terminal' },
          '',
          `${window.location.pathname}${search}${window.location.hash}`,
        );
      }
    } catch {
      // History entries are best-effort (for example in sandboxed frames).
    }
    setScreen('terminal');
  }

  /** Leave the terminal screen. A pushed entry is popped so browser Back/Forward stay in sync. */
  function closeTerminal(): void {
    if (screen() !== 'terminal' || terminalLeaving) return;
    try {
      if (typeof window !== 'undefined' && isTerminalHistoryEntry(window.history.state)) {
        // Guard against a second BACK click or Esc keydown before popstate
        // arrives: two history.back() calls would leave the site.
        terminalLeaving = true;
        window.history.back();
        // If the browser never delivers popstate, still show the dashboard.
        window.setTimeout(() => {
          if (terminalLeaving && screen() === 'terminal') {
            terminalLeaving = false;
            setScreen('dashboard');
          }
        }, 600);
        return;
      }
    } catch {
      // Fall through to the in-app screen switch.
    }
    setScreen('dashboard');
  }

  /** Keep the screen in sync with browser Back/Forward between the dashboard and terminal. */
  function handlePopState(): void {
    if (typeof window === 'undefined') return;
    terminalLeaving = false;
    const next = screenFromSearch(window.location.search);
    if (next === screen()) return;
    setPaletteOpen(false);
    setHelpOpen(false);
    setSqlOpen(false);
    setScreen(next);
    if (next === 'terminal') {
      // Browser Forward can return to a terminal entry that still names a lookup.
      const lookup = parseUrlState(window.location.search).lookup;
      if (lookup !== terminalDesk.lookupQuery()) {
        if (lookup) void terminalDesk.runCommand(lookup);
        else terminalDesk.clearCommand();
      }
    }
  }

  function focusGlobe(): void {
    const element = document.getElementById('globe-viewport');
    if (!element) return;
    if (viewMode() === 'flights') {
      const board = element.querySelector<HTMLCanvasElement>('.flights-canvas');
      if (board) {
        board.focus({ preventScroll: true });
        element.scrollIntoView({ block: 'center', behavior: 'smooth' });
        return;
      }
    }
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
      setGlobeView(null);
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
      const search = buildUrlSearch(currentUrlState(), window.location.search);
      const url = `${window.location.origin}${window.location.pathname}${search}${window.location.hash}`;
      await navigator.clipboard.writeText(url);
      notify('COPIED LINK TO THIS VIEW · COUNTRY, CAMERA, LAYERS, RULES, SEARCH');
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

    if (screen() === 'terminal') {
      // The terminal screen owns the keyboard; Esc is the only global shortcut.
      if (key === 'Escape' && !event.repeat) closeTerminal();
      return;
    }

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
      case 'y':
        event.preventDefault();
        openTerminal();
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
      case '8':
        showTab('vessels');
        break;
      case '9':
        openFlights();
        break;
      case 'h':
        showTab('hazards');
        break;
      case 'k':
        showTab('space');
        break;
      case 'c':
        showTab('cyber');
        break;
      case 't':
        showTab('timeline');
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

  /** Global search rows appended to the command palette (countries, news, chokepoints, quakes). */
  function globalSearchActions(query: string): PaletteAction[] {
    const out: PaletteAction[] = [];
    const snapshot = marketSnapshot();
    for (const country of matchCountries(searchableCountries(), query, 5)) {
      out.push({
        id: `search-country-${country.cc}`,
        group: 'COUNTRY',
        label: `${country.name} (${country.cc})`,
        accent: watchlist().includes(country.cc) ? 'amber' : 'green',
        keywords: country.cc,
        run: () => {
          locateCountry(country.cc);
          setRightTab('country');
        },
      });
    }
    for (const item of matchNews(snapshot, query, 6)) {
      const url = item.url;
      const href = url && isHttpUrl(url) ? url : null;
      out.push({
        id: `search-news-${item.id}`,
        group: 'NEWS',
        label: clipLabel(item.title),
        hint: (item.domain ?? item.source).toUpperCase().slice(0, 20),
        keywords: `${item.source} ${item.country ?? ''}`,
        run: () => {
          if (href) window.open(href, '_blank', 'noopener,noreferrer');
          else setRightTab('news');
        },
      });
    }
    for (const row of matchChokepoints(marketChokepoints(), query, 3)) {
      out.push({
        id: `search-chokepoint-${row.portid}`,
        group: 'CHOKEPOINT',
        label: `${row.portname} · ${row.tanker_transits} tankers`,
        keywords: 'portwatch maritime',
        run: () => handleSelectChokepoint(row.portid),
      });
    }
    for (const quake of matchQuakes(marketQuakes(), query, 3)) {
      out.push({
        id: `search-quake-${quake.id}`,
        group: 'EARTHQUAKE',
        label: `M${quake.magnitude.toFixed(1)} · ${quake.place}`,
        accent: 'amber',
        keywords: 'usgs seismic',
        run: () => handleSelectQuake(quake.id),
      });
    }
    const vesselNeedle = query.trim().toLowerCase();
    if (vesselNeedle) {
      for (const vessel of marketVessels()
        .filter(
          (row) =>
            row.name.toLowerCase().includes(vesselNeedle) ||
            row.mmsi.includes(vesselNeedle) ||
            row.vessel_class.includes(vesselNeedle) ||
            row.type_label.toLowerCase().includes(vesselNeedle),
        )
        .slice(0, 3)) {
        out.push({
          id: `search-vessel-${vessel.mmsi}`,
          group: 'VESSEL',
          label: `${vessel.name} · ${vessel.type_label}`,
          keywords: `mmsi ${vessel.mmsi} ais digitraffic vessel ship ${vessel.vessel_class}`,
          run: () => handleSelectVessel(vessel.mmsi),
        });
      }
      for (const alert of hazardDisasters()
        .filter(
          (row) =>
            row.name.toLowerCase().includes(vesselNeedle) ||
            row.event_label.toLowerCase().includes(vesselNeedle),
        )
        .slice(0, 3)) {
        const href = alert.report_url && isHttpUrl(alert.report_url) ? alert.report_url : null;
        out.push({
          id: `search-disaster-${alert.id}`,
          group: 'DISASTER',
          label: `${alert.event_label} · ${alert.name}`,
          accent: alert.alert_level === 'red' ? 'red' : 'amber',
          keywords: `gdacs ${alert.event_type} disaster alert ${alert.country ?? ''}`,
          run: () => {
            if (href) window.open(href, '_blank', 'noopener,noreferrer');
            else showTab('hazards');
          },
        });
      }
      for (const event of hazardEvents()
        .filter(
          (row) =>
            row.title.toLowerCase().includes(vesselNeedle) ||
            row.category_label.toLowerCase().includes(vesselNeedle),
        )
        .slice(0, 3)) {
        const href = event.event_url && isHttpUrl(event.event_url) ? event.event_url : null;
        out.push({
          id: `search-event-${event.id}`,
          group: 'NATURAL EVENT',
          label: `${event.category_label} · ${event.title}`,
          keywords: `eonet nasa natural event ${event.category_id}`,
          run: () => {
            if (href) window.open(href, '_blank', 'noopener,noreferrer');
            else showTab('hazards');
          },
        });
      }
      const spaceResult = space();
      const spaceAlerts = spaceResult?.status === 'ok' ? spaceResult.data?.alerts ?? [] : [];
      for (const alert of spaceAlerts
        .filter(
          (row) =>
            row.headline.toLowerCase().includes(vesselNeedle) ||
            row.product_id.toLowerCase().includes(vesselNeedle) ||
            row.detail.toLowerCase().includes(vesselNeedle),
        )
        .slice(0, 3)) {
        out.push({
          id: `search-swpc-${alert.product_id}-${alert.issued_at ?? 0}`,
          group: 'SPACE WEATHER',
          label: alert.headline,
          accent: 'amber',
          keywords: `noaa swpc space weather alert ${alert.product_id}`,
          run: () => showTab('space'),
        });
      }
    }
    return out;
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
        id: 'view-flights',
        group: 'NAVIGATE',
        label:
          viewMode() === 'flights'
            ? 'Leave flights board (return to atlas map)'
            : 'Open flights board (OpenSky aircraft snapshot)',
        hint: '9',
        keywords: 'flights planes aircraft opensky adsb flight radar mollweide board',
        run: viewMode() === 'flights' ? () => setViewMode('map') : openFlights,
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
        id: 'tab-vessels',
        group: 'NAVIGATE',
        label: 'Open live AIS vessels of all classes',
        hint: '8',
        keywords: 'vessels ships ais digitraffic baltic cargo tanker passenger tug fishing',
        run: () => showTab('vessels'),
      },
      {
        id: 'tab-hazards',
        group: 'NAVIGATE',
        label: 'Open global disaster alerts & natural events (GDACS, NASA EONET)',
        hint: 'H',
        keywords: 'hazards disasters gdacs eonet earthquakes cyclones floods volcanoes wildfires',
        run: () => showTab('hazards'),
      },
      {
        id: 'tab-cyber',
        group: 'NAVIGATE',
        label: 'Open cyber feeds (CISA exploited vulnerabilities, EPSS, GitHub advisories, Tor relays)',
        hint: 'C',
        keywords: 'cyber kev cisa exploited vulnerabilities cve epss ransomware github advisories ghsa tor relays onionoo',
        run: () => showTab('cyber'),
      },
      {
        id: 'tab-space',
        group: 'NAVIGATE',
        label: 'Open space weather (NOAA SWPC)',
        hint: 'K',
        keywords: 'space weather kp geomagnetic solar wind swpc noaa aurora storm',
        run: () => showTab('space'),
      },
      {
        id: 'tab-timeline',
        group: 'NAVIGATE',
        label: 'Open global event timeline (all feeds, newest first)',
        hint: 'T',
        keywords: 'timeline events situation merged quakes gdacs eonet outages bgp news weather space chokepoints vessels',
        run: () => showTab('timeline'),
      },
      {
        id: 'tab-intelligence-alerts',
        group: 'NAVIGATE',
        label: 'Open intelligence alert log and country rules',
        keywords: 'alert history watchlist monitoring rules notifications anomaly export',
        run: () => showTab('alerts'),
      },
      {
        id: 'tab-graph',
        group: 'NAVIGATE',
        label: 'Open country intelligence graph',
        keywords: 'graph network relations country trade source evidence connections',
        run: () => showTab('graph'),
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
        id: 'open-terminal',
        group: 'NAVIGATE',
        label: 'Open the NEXUS terminal screen (multi-API desk)',
        hint: 'Y',
        keywords: 'terminal bloomberg desk multi api crypto macro cve ip ticker metals polymarket space grid fear greed',
        run: openTerminal,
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
        id: 'toggle-quakes',
        group: 'NAVIGATE',
        label: showQuakes() ? 'Hide earthquake markers on map' : 'Show earthquake markers on map',
        keywords: 'map layer quakes earthquakes usgs seismic',
        run: () => setShowQuakes((value) => !value),
      },
      {
        id: 'toggle-vessels',
        group: 'NAVIGATE',
        label: showVessels() ? 'Hide live AIS vessels on map' : 'Show live AIS vessels on map',
        keywords: 'map layer vessels ais ships digitraffic baltic',
        run: () => setShowVessels((value) => !value),
      },
      {
        id: 'toggle-hazards',
        group: 'NAVIGATE',
        label: showHazards() ? 'Hide hazard markers on map' : 'Show hazard markers on map',
        keywords: 'map layer hazards gdacs eonet disasters natural events',
        run: () => setShowHazards((value) => !value),
      },
      {
        id: 'watch-selected',
        group: 'NAVIGATE',
        label: selectedCountry()
          ? watchlist().includes(selectedCountry()!)
            ? `Remove ${selectedCountry()} from watchlist`
            : `Add ${selectedCountry()} to watchlist`
          : 'Watchlist: select a country first',
        accent: 'amber',
        keywords: 'watchlist star monitor country follow',
        run: () => {
          const code = selectedCountry();
          if (code) toggleWatch(code);
          else notify('SELECT A COUNTRY FIRST');
        },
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
        label: 'Copy link to this view (country, camera, layers, rules, search)',
        keywords: 'share link url deep link copy',
        run: () => void copyViewLink(),
      },
      ...BUILTIN_ALERT_PRESETS.map<PaletteAction>((preset) => ({
        id: `preset-${preset.id}`,
        group: 'ALERTS',
        label: `Apply alert preset: ${preset.name}`,
        keywords: `alert rules preset threshold ${preset.name}`,
        run: () => applyAlertPreset(preset),
      })),
    ];
  }

  // Load the OpenSky snapshot only when the flights board is shown.
  createEffect(
    on(viewMode, (mode) => {
      if (mode === 'flights') maybeRefreshFlights();
    }),
  );

  // Load weather for the selected country (cached for 10 minutes per country).
  createEffect(
    on(selectedCountry, (code) => {
      void refreshCountryWeather(code ?? '');
    }),
  );

  // Smooth wheel scrolling belongs to the dashboard screen: rebuild Lenis when
  // the dashboard mounts again after a terminal visit.
  createEffect(
    on(screen, (value) => {
      stopSmoothScroll?.();
      stopSmoothScroll = undefined;
      if (value === 'dashboard') stopSmoothScroll = setupSmoothScroll();
    }),
  );

  // Put the dashboard back where it was when the terminal screen closes.
  createEffect(
    on(screen, (value, previous) => {
      if (value !== 'dashboard' || previous !== 'terminal' || typeof window === 'undefined') return;
      window.requestAnimationFrame(() => {
        restoreDashboardScroll();
        document.querySelector<HTMLButtonElement>('.term-open-button')?.focus({ preventScroll: true });
      });
    }),
  );

  /* ---------------------------------------------------------------- */
  /* Lifecycle                                                         */
  /* ---------------------------------------------------------------- */

  /* Dashboard feeds and timers run only while the dashboard screen is visible. */
  function startDashboardTimers(): void {
    if (pollTimer !== undefined) return;
    pollTimer = window.setInterval(() => {
      if (screen() === 'dashboard') void refreshAll();
    }, POLL_MS);
    marketTimer = window.setInterval(() => {
      if (screen() !== 'dashboard') return;
      void refreshMarket();
      void refreshHistory();
    }, MARKET_POLL_MS);
    flightsTimer = window.setInterval(() => {
      if (screen() !== 'dashboard') return;
      if (viewMode() === 'flights') maybeRefreshFlights();
    }, 180_000);
    hazardsTimer = window.setInterval(() => {
      if (screen() === 'dashboard') void refreshHazards();
    }, HAZARDS_POLL_MS);
    cyberTimer = window.setInterval(() => {
      if (screen() === 'dashboard') void refreshCyber();
    }, CYBER_POLL_MS);
    spaceTimer = window.setInterval(() => {
      if (screen() === 'dashboard') void refreshSpace();
    }, SPACE_POLL_MS);
  }

  function stopDashboardTimers(): void {
    if (pollTimer !== undefined) {
      window.clearInterval(pollTimer);
      pollTimer = undefined;
    }
    if (marketTimer !== undefined) {
      window.clearInterval(marketTimer);
      marketTimer = undefined;
    }
    if (flightsTimer !== undefined) {
      window.clearInterval(flightsTimer);
      flightsTimer = undefined;
    }
    if (hazardsTimer !== undefined) {
      window.clearInterval(hazardsTimer);
      hazardsTimer = undefined;
    }
    if (cyberTimer !== undefined) {
      window.clearInterval(cyberTimer);
      cyberTimer = undefined;
    }
    if (spaceTimer !== undefined) {
      window.clearInterval(spaceTimer);
      spaceTimer = undefined;
    }
  }

  function loadDashboardFeeds(): void {
    void refreshAll();
    void refreshMarket();
    void refreshHistory();
    void refreshHazards();
    void refreshSpace();
    void refreshCyber();
  }

  /* Leaving the dashboard stops its feeds; returning reloads them once. */
  createEffect(
    on(screen, (value, previous) => {
      if (value === 'terminal') {
        stopDashboardTimers();
      } else if (previous === 'terminal') {
        loadDashboardFeeds();
        startDashboardTimers();
      }
    }),
  );

  onMount(() => {
    stopVanta = startVantaBackground(vantaHost);
    stopBoot = animateBoot(document.querySelector('.app') ?? document.body);

    if (screen() === 'dashboard') {
      loadDashboardFeeds();
      startDashboardTimers();
    } else {
      // The terminal reads only the NEXUS market snapshot and CoinGecko fallback.
      void refreshTerminalMarket();
    }
    void initWasm();

    liveRefreshTimer = window.setInterval(() => setNowMs(Date.now()), 1000);

    window.addEventListener('keydown', handleKeyDown);
    window.addEventListener('pagehide', persistLastVisit);
    window.addEventListener('popstate', handlePopState);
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
    stopDashboardTimers();
    if (refetchTimer !== undefined) clearTimeout(refetchTimer);
    if (toastTimer !== undefined) clearTimeout(toastTimer);
    window.removeEventListener('keydown', handleKeyDown);
    window.removeEventListener('pagehide', persistLastVisit);
    window.removeEventListener('popstate', handlePopState);
    persistLastVisit();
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

      <Show when={screen() === 'terminal'}>
        <TerminalScreen desk={terminalDesk} market={market() ?? terminalMarket()} nowMs={nowMs()} onBack={closeTerminal} />
      </Show>

      <Show when={screen() === 'dashboard'}>
        <a class="skip-link" href="#main-workspace">Skip to main content</a>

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
          onOpenTerminal={openTerminal}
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

        <main class="workspace" id="main-workspace">
          <aside class="col-left" aria-label="Alert rules, replay and watchlist">
            <AlertPanel
              rules={alertRules()}
              alerts={alertEvaluation().alerts}
              presets={allPresets()}
              engineLabel={alertEngineLabel()}
              baselineCount={alertEvaluation().baselines.length}
              seriesCount={overview()?.series.length ?? 0}
              nowMs={alertNow()}
              replayContext={usingReplay()}
              wasmError={wasmError()}
              onChange={updateRules}
              onApplyPreset={applyAlertPreset}
              onSavePreset={saveAlertPreset}
              onDeletePreset={removeAlertPreset}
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

            <WatchlistPanel
              countries={searchableCountries()}
              watchlist={watchlist()}
              lastVisit={lastVisit()}
              snapshot={marketSnapshot()}
              selectedCountry={selectedCountry()}
              onSelect={selectWatchedCountry}
              onToggle={toggleWatch}
            />
          </aside>

          <section class="col-center" aria-label="Global observatory" tabindex="0">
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
              chokepoints={marketChokepoints()}
              quakes={marketQuakes()}
              localNewsCounts={localNewsCounts()}
              showChokepoints={showChokepoints()}
              onToggleChokepoints={() => setShowChokepoints((value) => !value)}
              quakesLayer={showQuakes()}
              onToggleQuakes={() => setShowQuakes((value) => !value)}
              vessels={marketVessels()}
              showVessels={showVessels()}
              onToggleVessels={() => setShowVessels((value) => !value)}
              selectedVessel={selectedVessel()}
              onSelectVessel={handleSelectVessel}
              hazards={hazardDisasters()}
              naturalEvents={hazardEvents()}
              showHazards={showHazards()}
              onToggleHazards={() => setShowHazards((value) => !value)}
              flights={flights()}
              flightsLoading={flightsLoading()}
              nowMs={nowMs()}
              onFlightsRetry={() => void refreshFlights()}
              viewMode={viewMode()}
              onViewMode={setViewMode}
              initialMapView={mapView()}
              onMapViewChange={setMapView}
              initialGlobeView={globeView()}
              onGlobeViewChange={setGlobeView}
              selectedChokepoint={selectedChokepoint()}
              onSelectChokepoint={handleSelectChokepoint}
              onSelectQuake={handleSelectQuake}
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

            <NowStrip
              overview={overview()}
              market={market()}
              hazards={hazards()}
              space={space()}
              watchlist={watchlist()}
              lastVisit={lastVisit()}
            />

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
              monitor={intelligenceMonitor}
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
              selectedVessel={selectedVessel()}
              onSelectVessel={handleSelectVessel}
              hazards={hazards()}
              hazardsLoading={hazardsLoading()}
              onHazardsRetry={() => void refreshHazards()}
              cyber={cyber()}
              cyberLoading={cyberLoading()}
              onCyberRetry={() => void refreshCyber()}
              space={space()}
              spaceLoading={spaceLoading()}
              onSpaceRetry={() => void refreshSpace()}
              countryWeather={selectedCountryWeather()}
              countryWeatherLoading={selectedCountryWeatherLoading()}
              watchlist={watchlist()}
              onToggleWatch={toggleWatch}
              lastVisit={lastVisit()}
              compareCountry={compareCountry()}
              onCompareCountry={setCompareCountry}
              newsQuery={newsQuery()}
              onNewsQuery={setNewsQuery}
              newsSource={newsSource()}
              onNewsSource={setNewsSource}
              history={history()}
              historyLoading={historyLoading()}
              onHistoryRetry={() => void refreshHistory()}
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

        <CommandPalette
          open={paletteOpen()}
          actions={paletteActions()}
          search={globalSearchActions}
          onClose={() => setPaletteOpen(false)}
        />

        <HelpOverlay open={helpOpen()} onClose={() => setHelpOpen(false)} />

        <Show when={sqlOpen()}>
          <Suspense
            fallback={
              <div class="modal-backdrop sql-backdrop">
                <div class="sql-panel" role="status">
                  LOADING SQL CONSOLE…
                </div>
              </div>
            }
          >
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
          </Suspense>
        </Show>
      </Show>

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
