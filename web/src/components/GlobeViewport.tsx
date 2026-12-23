import { createEffect, createSignal, onCleanup, onMount, Show } from 'solid-js';
import { createGlobeRenderer } from '../gpu';
import type { BenchmarkResult, GlobeCameraView, GlobeRenderer, GlobeStats } from '../gpu/public-types';
import { LIVE_PUBLIC } from '../lib/api';
import type { FlightSnapshot } from '../lib/flights';
import type { DisasterAlert, NaturalEvent } from '../lib/environment';
import type {
  ChokepointTransit,
  EarthquakeEvent,
  MarketSourceResult,
  VesselPosition,
} from '../lib/marketLive';
import type { DataState, Overview } from '../lib/types';
import type { UrlGlobeView, ViewMode } from '../lib/urlState';
import type { MapView } from '../lib/worldMap';
import { FlightsBoard } from './FlightsBoard';
import { WorldMap } from './WorldMap';

export interface GlobeViewportProps {
  overview: Overview | null;
  selectedCountry: string | null;
  dataState: DataState | null;
  usingReplay: boolean;
  syntheticActive: boolean;
  benchmarkRunning: boolean;
  syntheticPrimitives: number;
  benchmarkResult: BenchmarkResult | null;
  benchmarkError: string | null;
  gatewayError: string | null;
  chokepoints: ChokepointTransit[];
  quakes: EarthquakeEvent[];
  localNewsCounts?: ReadonlyMap<string, number>;
  showChokepoints: boolean;
  onToggleChokepoints: () => void;
  quakesLayer: boolean;
  onToggleQuakes: () => void;
  vessels: VesselPosition[];
  showVessels: boolean;
  onToggleVessels: () => void;
  selectedVessel: string | null;
  onSelectVessel: (mmsi: string | null) => void;
  hazards: DisasterAlert[];
  naturalEvents: NaturalEvent[];
  showHazards: boolean;
  onToggleHazards: () => void;
  flights: MarketSourceResult<FlightSnapshot> | null;
  flightsLoading: boolean;
  nowMs: number;
  onFlightsRetry: () => void;
  viewMode: ViewMode;
  onViewMode: (mode: ViewMode) => void;
  initialMapView: MapView | null;
  onMapViewChange: (view: MapView) => void;
  initialGlobeView: UrlGlobeView | null;
  onGlobeViewChange: (view: GlobeCameraView) => void;
  selectedChokepoint: string | null;
  onSelectCountry: (cc: string | null) => void;
  onSelectChokepoint: (portid: string | null) => void;
  onSelectQuake: (id: string) => void;
  onReady: (renderer: GlobeRenderer | null) => void;
  onStats: (stats: GlobeStats | null) => void;
  onError: (message: string) => void;
  onExitSynthetic: () => void;
  onDismissBenchmarkError: () => void;
}

export function GlobeViewport(props: GlobeViewportProps) {
  let canvas!: HTMLCanvasElement;
  const [renderer, setRenderer] = createSignal<GlobeRenderer | null>(null);
  const [stats, setStats] = createSignal<GlobeStats | null>(null);
  const [gpuError, setGpuError] = createSignal<string | null>(null);
  // The synthetic benchmark draws on the WebGPU globe, so it forces the globe
  // view; every other mode follows the MAP / TILT / GLOBE / FLIGHTS switch
  // (owned by the shell so the view is shareable in the URL).
  const activeView = () =>
    props.syntheticActive || props.benchmarkRunning ? 'globe' : props.viewMode;
  const flatView = () => activeView() === 'map' || activeView() === 'tilt';
  let disposed = false;
  let cameraTimer: ReturnType<typeof setTimeout> | undefined;

  function reportCameraNow(): void {
    if (cameraTimer !== undefined) clearTimeout(cameraTimer);
    cameraTimer = setTimeout(() => {
      cameraTimer = undefined;
      try {
        const camera = renderer()?.getCamera?.();
        if (camera) props.onGlobeViewChange(camera);
      } catch {
        // Camera reporting is best-effort.
      }
    }, 250);
  }

  function onViewportKeyDown(event: KeyboardEvent): void {
    if (activeView() !== 'globe' || props.syntheticActive || props.benchmarkRunning) return;
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    const r = renderer();
    if (!r) return;
    switch (event.key) {
      case 'ArrowLeft':
        event.preventDefault();
        r.orbitBy?.(-36, 0);
        break;
      case 'ArrowRight':
        event.preventDefault();
        r.orbitBy?.(36, 0);
        break;
      case 'ArrowUp':
        event.preventDefault();
        r.orbitBy?.(0, -28);
        break;
      case 'ArrowDown':
        event.preventDefault();
        r.orbitBy?.(0, 28);
        break;
      case '+':
      case '=':
        event.preventDefault();
        r.zoomBy?.(-160);
        break;
      case '-':
      case '_':
        event.preventDefault();
        r.zoomBy?.(160);
        break;
      case '0':
      case 'Home':
        event.preventDefault();
        r.resetView?.();
        break;
      default:
        return;
    }
    reportCameraNow();
  }

  onMount(() => {
    void (async () => {
      try {
        const created = await createGlobeRenderer(canvas, {
          onStats: (next) => {
            if (disposed) return;
            setStats(next);
            props.onStats(next);
          },
          onError: (message) => {
            if (disposed) return;
            setGpuError(message);
            props.onError(message);
          },
          onSelect: (cc) => props.onSelectCountry(cc),
        });
        if (disposed) {
          created.destroy();
          return;
        }
        setRenderer(() => created);
        setGpuError(null);
        if (props.initialGlobeView) {
          try {
            created.setCamera?.(props.initialGlobeView);
          } catch {
            // Shared camera restore is best-effort.
          }
        }
        props.onReady(created);
      } catch (error) {
        if (disposed) return;
        const message = error instanceof Error ? error.message : String(error);
        setGpuError(message);
        props.onError(message);
        props.onReady(null);
      }
    })();
  });

  onCleanup(() => {
    disposed = true;
    if (cameraTimer !== undefined) clearTimeout(cameraTimer);
    const current = renderer();
    setRenderer(null);
    props.onReady(null);
    props.onStats(null);
    try {
      current?.destroy();
    } catch {
      // Renderer teardown is best-effort; the canvas is being removed.
    }
  });

  // Real / replay observation overlays only. Empty arrays clear the overlays.
  createEffect(() => {
    const r = renderer();
    if (!r) return;
    const ov = props.overview;
    r.update({
      geo: ov?.geo ?? [],
      flows: ov?.flows ?? [],
      outages: ov?.outages ?? [],
    });
  });

  // Synthetic benchmark toggle. Only the GPU overlay is synthetic.
  createEffect(() => {
    const r = renderer();
    if (!r) return;
    r.setSyntheticBenchmark(props.syntheticActive, props.syntheticPrimitives);
  });

  const modeLabel = () => {
    if (props.syntheticActive || props.benchmarkRunning) return 'SYNTHETIC BENCHMARK';
    if (props.gatewayError) return LIVE_PUBLIC ? 'LIVE SOURCES UNREACHABLE' : 'GATEWAY OFFLINE';
    if (props.usingReplay) return 'REPLAY // HISTORICAL OBSERVATIONS';
    switch (props.dataState) {
      case 'live':
        return 'OBSERVATORY // LIVE AGGREGATE';
      case 'stale':
        return 'OBSERVATORY // STALE SNAPSHOT';
      case 'empty':
        return 'NO FEED // AWAITING INGEST';
      case 'unavailable':
        return 'ANALYTICS STORE UNAVAILABLE';
      default:
        return 'OBSERVATORY // CONNECTING';
    }
  };

  const modeTone = () => {
    if (props.syntheticActive || props.benchmarkRunning || props.gatewayError) return 'red';
    if (props.usingReplay || props.dataState === 'stale' || props.dataState === 'empty' || props.dataState === 'unavailable') return 'amber';
    if (props.dataState === 'live') return 'green';
    return 'dim';
  };

  const modeSub = () => {
    if (props.syntheticActive || props.benchmarkRunning) return 'Procedural GPU primitives only · no live telemetry data';
    if (props.usingReplay) return 'Stored historical snapshots · live polling continues in background';
    if (props.gatewayError) {
      return LIVE_PUBLIC
        ? 'Live public APIs unreachable · retrying automatically'
        : 'Awaiting gateway /api/v1 · retrying automatically';
    }
    switch (props.dataState) {
      case 'live':
        return LIVE_PUBLIC
          ? 'Live IODA outage signals + RIPE RIS BGP · not attack observations'
          : 'Live aggregate public threat telemetry · not individually observed attacks';
      case 'stale':
        return 'Last received snapshot is older than the configured freshness limit';
      case 'empty':
        return 'Run nexus-ingest, nexus-processor and the gateway; nothing is fabricated';
      case 'unavailable':
        return 'ClickHouse unreachable or uninitialised · panels stay empty';
      default:
        return 'Negotiating gateway and WebGPU adapter';
    }
  };

  const gpuLabel = () => {
    const s = stats();
    if (!s) return 'NEGOTIATING';
    return s.backend === 'webgpu' ? 'WEBGPU' : s.backend === '2d-fallback' ? '2D FALLBACK' : 'OFFLINE';
  };

  const showGatewayOffline = () => !props.syntheticActive && !props.benchmarkRunning && !!props.gatewayError;
  const showEmpty = () =>
    !props.syntheticActive && !props.benchmarkRunning && !props.gatewayError && props.dataState === 'empty';
  const showUnavailable = () =>
    !props.syntheticActive && !props.benchmarkRunning && !props.gatewayError && props.dataState === 'unavailable';

  return (
    <div
      id="globe-viewport"
      class="globe-viewport"
      classList={{
        'is-synthetic': props.syntheticActive || props.benchmarkRunning,
        'is-replay': props.usingReplay,
        'is-flights': activeView() === 'flights',
      }}
      tabindex="0"
      aria-label="Interactive world map, tilted perspective map, flight board on a Mollweide map, and 3D Earth with aggregate telemetry overlays. Click a country on a map, or drag, zoom and click on the globe. With the globe active, arrow keys orbit, plus and minus zoom, and 0 resets the view; the flight board has its own pan and zoom keys."
      onKeyDown={onViewportKeyDown}
      onPointerUp={() => activeView() === 'globe' && reportCameraNow()}
      onWheel={() => activeView() === 'globe' && reportCameraNow()}
    >
      <canvas ref={canvas} class="globe-canvas" aria-label="WebGPU Earth renderer" />
      <Show when={flatView()}>
        <WorldMap
          projection={activeView() === 'tilt' ? 'tilt' : 'atlas'}
          overview={props.overview}
          selectedCountry={props.selectedCountry}
          onSelectCountry={props.onSelectCountry}
          chokepoints={props.chokepoints}
          quakes={props.quakes}
          localNewsCounts={props.localNewsCounts}
          showChokepoints={props.showChokepoints}
          quakesLayer={props.quakesLayer}
          selectedChokepoint={props.selectedChokepoint}
          onSelectChokepoint={props.onSelectChokepoint}
          onSelectQuake={props.onSelectQuake}
          vessels={props.vessels}
          showVessels={props.showVessels}
          selectedVessel={props.selectedVessel}
          onSelectVessel={props.onSelectVessel}
          hazards={props.hazards}
          naturalEvents={props.naturalEvents}
          showHazards={props.showHazards}
          initialView={props.initialMapView}
          onViewChange={props.onMapViewChange}
        />
      </Show>
      <Show when={activeView() === 'flights'}>
        <FlightsBoard
          result={props.flights}
          loading={props.flightsLoading}
          nowMs={props.nowMs}
          onRetry={() => props.onFlightsRetry()}
        />
      </Show>
      <div class="globe-scan" aria-hidden="true" />
      <div class="corner tl" aria-hidden="true" />
      <div class="corner tr" aria-hidden="true" />
      <div class="corner bl" aria-hidden="true" />
      <div class="corner br" aria-hidden="true" />

      <Show when={activeView() !== 'flights'}>
        <div class="globe-hud hud-top-left">
          <div class={`globe-mode tone-${modeTone()}`}>
            <span class="mode-dot" aria-hidden="true" />
            {modeLabel()}
          </div>
          <div class="globe-mode-sub">{modeSub()}</div>
        </div>
      </Show>

      <div class="globe-hud hud-top-right">
        <Show when={!props.syntheticActive && !props.benchmarkRunning}>
          <div class="globe-view-toggle" role="group" aria-label="Map view">
            <button
              type="button"
              classList={{ active: activeView() === 'map' }}
              aria-pressed={activeView() === 'map'}
              title="Flat atlas map"
              onClick={() => props.onViewMode('map')}
            >
              MAP
            </button>
            <button
              type="button"
              classList={{ active: activeView() === 'tilt' }}
              aria-pressed={activeView() === 'tilt'}
              title="Tilted perspective map"
              onClick={() => props.onViewMode('tilt')}
            >
              TILT
            </button>
            <button
              type="button"
              classList={{ active: activeView() === 'globe' }}
              aria-pressed={activeView() === 'globe'}
              title="3D globe"
              onClick={() => props.onViewMode('globe')}
            >
              GLOBE
            </button>
            <button
              type="button"
              classList={{ active: activeView() === 'flights' }}
              aria-pressed={activeView() === 'flights'}
              title="Flights board: all aircraft from the OpenSky snapshot on a Mollweide map"
              onClick={() => props.onViewMode('flights')}
            >
              FLIGHTS
            </button>
          </div>
          <Show when={flatView()}>
            <div class="globe-view-toggle layer-toggle" role="group" aria-label="Map layers">
              <button
                type="button"
                classList={{ active: props.showChokepoints }}
                aria-pressed={props.showChokepoints}
                onClick={() => props.onToggleChokepoints()}
                title="Show or hide IMF PortWatch chokepoint transits (map and tilt views)"
              >
                CHOKEPOINTS
              </button>
              <button
                type="button"
                classList={{ active: props.quakesLayer }}
                aria-pressed={props.quakesLayer}
                onClick={() => props.onToggleQuakes()}
                title="Show or hide USGS M≥4.5 earthquakes (map and tilt views)"
              >
                QUAKES
              </button>
              <button
                type="button"
                classList={{ active: props.showVessels }}
                aria-pressed={props.showVessels}
                onClick={() => props.onToggleVessels()}
                title="Show or hide live AIS vessels of all classes from Digitraffic (map and tilt views)"
              >
                VESSELS
              </button>
              <button
                type="button"
                classList={{ active: props.showHazards }}
                aria-pressed={props.showHazards}
                onClick={() => props.onToggleHazards()}
                title="Show or hide GDACS disaster alerts and NASA EONET natural events (map and tilt views)"
              >
                HAZARDS
              </button>
            </div>
          </Show>
        </Show>
        <Show when={activeView() !== 'flights'}>
          <div class="gpu-line">
            <span class="gpu-key">GPU</span>
            <span class={`gpu-backend backend-${(stats()?.backend ?? 'none').replace(/[^a-z0-9]/g, '')}`}>{gpuLabel()}</span>
            <span class="gpu-key">FPS</span>
            <span class="gpu-value">{stats() ? stats()!.fps.toFixed(0) : '—'}</span>
            <span class="gpu-key">PRIMS</span>
            <span class="gpu-value">{stats() ? stats()!.primitives.toLocaleString('en-US') : '—'}</span>
          </div>
          <div class="gpu-adapter" title={stats()?.adapter ?? 'Renderer adapter pending'}>
            {stats()?.adapter || 'ADAPTER PENDING'}
          </div>
          <Show when={activeView() === 'globe'}>
            <button type="button" class="globe-mini-button" onClick={() => renderer()?.resetView()} title="Reset globe camera">
              ⟲ RESET VIEW
            </button>
          </Show>
        </Show>
      </div>

      <Show when={activeView() !== 'flights'}>
        <div class="globe-hud hud-bottom-left">
          <div class="globe-legend-row">
            <span class="legend-label">COUNTRY SHARE</span>
            <span class="legend-grad" aria-hidden="true" />
            <span class="legend-range">LOW → HIGH</span>
          </div>
          <div class="globe-legend-note">
            {flatView()
              ? `${activeView() === 'tilt' ? 'TILTED PERSPECTIVE · ' : ''}NATURAL EARTH 1:50M POLYGONS + BORDERS · CHOROPLETH BY LIVE COUNTRY SHARE${
                  props.showChokepoints ? ' · CYAN = PORTWATCH CHOKEPOINT TRANSITS' : ''
                }${props.showVessels ? ' · CLASS-COLOURED GLYPHS = LIVE AIS VESSELS (DIGITRAFFIC, FINNISH WATERWAYS)' : ''}${props.showHazards ? ' · RED/ORANGE DIAMONDS = GDACS ALERTS · DOTS = NASA EONET EVENTS' : ''}`
              : 'NATURAL EARTH 1:50M COASTLINES + BORDERS · H3 RES 3 HEX OVERLAY'}
          </div>
          <div class="globe-legend-row secondary">
            <span class="legend-line flow" aria-hidden="true" />
            <span class="legend-label">AGGREGATE FLOWS</span>
            <span class="legend-line hex" aria-hidden="true" />
            <span class="legend-label">OUTAGE MARKERS</span>
            <Show when={flatView() && props.showChokepoints}>
              <span class="legend-dot chokepoint" aria-hidden="true" />
              <span class="legend-label">CHOKEPOINT TRANSITS · SIZE = TANKERS</span>
            </Show>
            <Show when={flatView() && props.quakesLayer}>
              <span class="legend-dot quake" aria-hidden="true" />
              <span class="legend-label">USGS EARTHQUAKES · SIZE = MAGNITUDE</span>
            </Show>
            <Show when={flatView() && props.showVessels}>
              <span class="legend-dot vessel" aria-hidden="true" />
              <span class="legend-label">AIS VESSELS · BALTIC SEA (LIVE)</span>
            </Show>
            <Show when={flatView() && props.showHazards}>
              <span class="legend-dot hazard" aria-hidden="true" />
              <span class="legend-label">GDACS ALERTS · EONET EVENTS</span>
            </Show>
          </div>
        </div>
      </Show>

      <div class="globe-hud hud-bottom-right">
        <Show
          when={activeView() !== 'flights'}
          fallback={
            <>
              <span>DRAG PAN</span>
              <span class="hud-sep">·</span>
              <span>WHEEL ZOOM</span>
              <span class="hud-sep">·</span>
              <span>CLICK AIRCRAFT</span>
              <span class="hud-sep">·</span>
              <span>0 RESET</span>
            </>
          }
        >
          <Show
            when={flatView()}
            fallback={
              <>
                <span>DRAG ORBIT</span>
                <span class="hud-sep">·</span>
                <span>WHEEL ZOOM</span>
                <span class="hud-sep">·</span>
                <span>ARROWS ORBIT</span>
                <span class="hud-sep">·</span>
                <span>CLICK COUNTRY</span>
              </>
            }
          >
            <span>DRAG PAN</span>
            <span class="hud-sep">·</span>
            <span>WHEEL ZOOM</span>
            <span class="hud-sep">·</span>
            <span>CLICK COUNTRY</span>
            <span class="hud-sep">·</span>
            <span>RINGS = REPORTED OUTAGES</span>
          </Show>
        </Show>
      </div>

      <Show when={props.syntheticActive || props.benchmarkRunning}>
        <div class="synthetic-banner" role="alert">
          <div class="synthetic-main">
            <span class="synthetic-warning" aria-hidden="true">▲</span>
            SYNTHETIC BENCHMARK — NOT TELEMETRY
            <Show when={props.benchmarkRunning}>
              <span class="synthetic-running">MEASURING…</span>
            </Show>
          </div>
          <div class="synthetic-sub">
            PROCEDURAL GPU PRIMITIVES ONLY · NO LIVE TELEMETRY DATA · NEVER WRITTEN TO CLICKHOUSE OR NATS
          </div>
        </div>
      </Show>

      <Show when={props.syntheticActive ? props.benchmarkResult : null}>
        {(result) => (
          <div class="bench-result" role="status">
            <div class="bench-head">
              <span>SYNTHETIC GPU BENCHMARK</span>
              <span class="tag-chip tone-red">NOT TELEMETRY</span>
            </div>
            <div class="bench-grid">
              <div>
                <span class="bench-key">PRIMITIVES</span>
                <b>{result().primitives.toLocaleString('en-US')}</b>
              </div>
              <div>
                <span class="bench-key">AVG FPS</span>
                <b>{result().avgFps.toFixed(1)}</b>
              </div>
              <div>
                <span class="bench-key">P95 FRAME</span>
                <b>{result().p95FrameMs.toFixed(2)} ms</b>
              </div>
              <div>
                <span class="bench-key">MAX FRAME</span>
                <b>{result().maxFrameMs.toFixed(2)} ms</b>
              </div>
              <div>
                <span class="bench-key">FRAMES</span>
                <b>{result().frames}</b>
              </div>
              <div>
                <span class="bench-key">BACKEND</span>
                <b>{result().backend.toUpperCase()}</b>
              </div>
            </div>
            <div class="bench-adapter" title={result().adapter}>
              {result().adapter || 'ADAPTER UNKNOWN'}
            </div>
            <button type="button" class="bench-exit" onClick={() => props.onExitSynthetic()}>
              EXIT SYNTHETIC MODE
            </button>
          </div>
        )}
      </Show>

      <Show when={props.benchmarkError}>
        <div class="globe-callout error" role="alert">
          <div class="callout-title">BENCHMARK FAILED</div>
          <div class="callout-note">{props.benchmarkError}</div>
          <button type="button" class="mini-button" onClick={() => props.onDismissBenchmarkError()}>
            DISMISS
          </button>
        </div>
      </Show>

      <Show when={showGatewayOffline()}>
        <div class="globe-callout tone-red" role="status">
          <div class="callout-title">
            {LIVE_PUBLIC ? 'LIVE SOURCES UNREACHABLE — RETRYING' : 'GATEWAY OFFLINE — RETRYING'}
          </div>
          <div class="callout-note">
            {props.gatewayError}.{' '}
            {LIVE_PUBLIC
              ? 'Check your network connection. Cached snapshot data stays available; the globe shows geometry only and no telemetry is invented.'
              : 'Confirm nexus-gateway listens on 127.0.0.1:8080. The globe shows geometry only; no telemetry is invented.'}
          </div>
        </div>
      </Show>

      <Show when={showEmpty()}>
        <div class="globe-callout tone-amber" role="status">
          <div class="callout-title">NO FEED — LIVE INGEST NOT RUNNING</div>
          <div class="callout-note">
            Run <code>nexus-ingest</code> (free public feeds need no token), <code>nexus-processor</code> and{' '}
            <code>nexus-gateway</code>. Until real aggregate data arrives, every telemetry panel stays empty.
          </div>
        </div>
      </Show>

      <Show when={showUnavailable()}>
        <div class="globe-callout tone-amber" role="status">
          <div class="callout-title">ANALYTICS STORE UNAVAILABLE</div>
          <div class="callout-note">
            ClickHouse is unreachable or not initialised. Telemetry panels stay empty; check gateway health and the ClickHouse
            service.
          </div>
        </div>
      </Show>

      <Show when={props.usingReplay && !props.syntheticActive && !props.benchmarkRunning}>
        <div class="replay-watermark" aria-hidden="true">REPLAY</div>
      </Show>

      <Show when={gpuError()}>
        <div class="globe-chip error" title={gpuError() ?? ''}>
          RENDERER // {gpuError()}
        </div>
      </Show>

      <div class="globe-frame-label" aria-hidden="true">
        {activeView() === 'globe'
          ? 'EARTH // ORBITAL VIEW'
          : activeView() === 'flights'
            ? 'FLIGHTS // OPENSKY SNAPSHOT'
            : activeView() === 'tilt'
              ? 'ATLAS // TILTED PERSPECTIVE'
              : 'ATLAS // EQUIRECTANGULAR MAP'}{' '}
        <span>
          {activeView() === 'globe'
            ? 'NXS-GEO-01'
            : activeView() === 'flights'
              ? 'NXS-FLT-01'
              : activeView() === 'tilt'
                ? 'NXS-TILT-01'
                : 'NXS-MAP-01'}
        </span>
      </div>
    </div>
  );
}
