import { createEffect, createSignal, onCleanup, onMount, Show } from 'solid-js';
import { createGlobeRenderer } from '../gpu';
import type { BenchmarkResult, GlobeRenderer, GlobeStats } from '../gpu/public-types';
import { LIVE_PUBLIC } from '../lib/api';
import type { DataState, Overview } from '../lib/types';

export interface GlobeViewportProps {
  overview: Overview | null;
  dataState: DataState | null;
  usingReplay: boolean;
  syntheticActive: boolean;
  benchmarkRunning: boolean;
  syntheticPrimitives: number;
  benchmarkResult: BenchmarkResult | null;
  benchmarkError: string | null;
  gatewayError: string | null;
  onSelectCountry: (cc: string | null) => void;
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
  let disposed = false;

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
    if (props.gatewayError) return 'GATEWAY OFFLINE';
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
    if (props.syntheticActive || props.benchmarkRunning) return 'Procedural GPU primitives only · no Cloudflare Radar data';
    if (props.usingReplay) return 'Stored historical snapshots · live polling continues in background';
    if (props.gatewayError) return 'Awaiting gateway /api/v1 · retrying automatically';
    switch (props.dataState) {
      case 'live':
        return LIVE_PUBLIC
          ? 'Live IODA outage signals + RIPE RIS BGP · not attack observations'
          : 'Aggregate Cloudflare Radar telemetry · not individually observed attacks';
      case 'stale':
        return 'Last received snapshot is older than the configured freshness limit';
      case 'empty':
        return 'Start nexus-ingest with a Cloudflare Radar token; nothing is fabricated';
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
      classList={{ 'is-synthetic': props.syntheticActive || props.benchmarkRunning, 'is-replay': props.usingReplay }}
      tabindex="0"
      aria-label="Interactive 3D Earth with atmospheric scattering and aggregate telemetry overlays. Drag to rotate, scroll to zoom, click a country."
    >
      <canvas ref={canvas} class="globe-canvas" aria-label="WebGPU Earth renderer" />
      <div class="globe-scan" aria-hidden="true" />
      <div class="corner tl" aria-hidden="true" />
      <div class="corner tr" aria-hidden="true" />
      <div class="corner bl" aria-hidden="true" />
      <div class="corner br" aria-hidden="true" />

      <div class="globe-hud hud-top-left">
        <div class={`globe-mode tone-${modeTone()}`}>
          <span class="mode-dot" aria-hidden="true" />
          {modeLabel()}
        </div>
        <div class="globe-mode-sub">{modeSub()}</div>
      </div>

      <div class="globe-hud hud-top-right">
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
        <button type="button" class="globe-mini-button" onClick={() => renderer()?.resetView()} title="Reset globe camera">
          ⟲ RESET VIEW
        </button>
      </div>

      <div class="globe-hud hud-bottom-left">
        <div class="globe-legend-row">
          <span class="legend-label">COUNTRY SHARE</span>
          <span class="legend-grad" aria-hidden="true" />
          <span class="legend-range">LOW → HIGH</span>
        </div>
        <div class="globe-legend-note">H3 RES 3 HEX OVERLAY · NATURAL EARTH LABEL POINTS</div>
        <div class="globe-legend-row secondary">
          <span class="legend-line flow" aria-hidden="true" />
          <span class="legend-label">L7 AGGREGATE FLOWS</span>
          <span class="legend-line hex" aria-hidden="true" />
          <span class="legend-label">OUTAGE MARKERS</span>
        </div>
      </div>

      <div class="globe-hud hud-bottom-right">
        <span>DRAG ORBIT</span>
        <span class="hud-sep">·</span>
        <span>WHEEL ZOOM</span>
        <span class="hud-sep">·</span>
        <span>CLICK COUNTRY</span>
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
            PROCEDURAL GPU PRIMITIVES ONLY · NO CLOUDFLARE RADAR DATA · NEVER WRITTEN TO CLICKHOUSE OR NATS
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
          <div class="callout-title">GATEWAY OFFLINE — RETRYING</div>
          <div class="callout-note">
            {props.gatewayError}. Confirm nexus-gateway listens on 127.0.0.1:8080. The globe shows geometry only; no telemetry is
            invented.
          </div>
        </div>
      </Show>

      <Show when={showEmpty()}>
        <div class="globe-callout tone-amber" role="status">
          <div class="callout-title">NO FEED — CLOUDFLARE RADAR TOKEN REQUIRED</div>
          <div class="callout-note">
            Set <code>CLOUDFLARE_API_TOKEN</code> (Account › Radar › Read) and run <code>nexus-ingest</code> +{' '}
            <code>nexus-processor</code>. Until real aggregate data arrives, every telemetry panel stays empty.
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
        EARTH // ORBITAL VIEW <span>NXS-GEO-01</span>
      </div>
    </div>
  );
}
