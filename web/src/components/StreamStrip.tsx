import { For, Show } from 'solid-js';
import type { GlobeStats } from '../gpu/public-types';
import { fmtAge, shortHash } from '../lib/format';
import type { StreamStatus } from '../lib/stream';
import type { DiagEntry, DuckDbStatus, WasmState } from '../lib/types';

export interface StreamStripProps {
  streamStatus: StreamStatus;
  framesReceived: number;
  framesRejected: number;
  framesPerMinute: number;
  lastFrame: DiagEntry | null;
  recent: DiagEntry[];
  wasmState: WasmState;
  wasmError: string;
  duckStatus: DuckDbStatus;
  duckMessage: string;
  gpuStats: GlobeStats | null;
  gpuError: string | null;
  nowMs: number;
}

function timeOfDay(ms: number): string {
  const d = new Date(ms);
  const p = (n: number, w = 2) => String(n).padStart(w, '0');
  return `${p(d.getUTCHours())}:${p(d.getUTCMinutes())}:${p(d.getUTCSeconds())}.${p(d.getUTCMilliseconds(), 3)}`;
}

function diagLineText(entry: DiagEntry): string {
  if (entry.dir === 'RX') {
    const evt = entry.eventId ? ` evt=${shortHash(entry.eventId, 8)}` : '';
    const series = entry.seriesKey ? ` key=${entry.seriesKey}` : '';
    return `${entry.label} ${entry.bytes ?? 0}B${evt}${series}${entry.note ? ` · ${entry.note}` : ''}`;
  }
  if (entry.dir === 'ERR') return `${entry.label}${entry.bytes ? ` ${entry.bytes}B` : ''} · ${entry.note ?? 'rejected'}`;
  return `${entry.label}${entry.note ? ` · ${entry.note}` : ''}`;
}

export function StreamStrip(props: StreamStripProps) {
  const wasmLabel = () =>
    props.wasmState === 'ready' ? 'READY' : props.wasmState === 'loading' ? 'LOADING' : 'OFFLINE';
  const wasmTone = () => (props.wasmState === 'ready' ? 'green' : props.wasmState === 'loading' ? 'amber' : 'red');

  const duckLabel = () => {
    switch (props.duckStatus) {
      case 'ready':
        return props.duckMessage || 'READY';
      case 'loading':
        return 'LOADING';
      case 'error':
        return 'ERROR';
      default:
        return 'IDLE';
    }
  };
  const duckTone = () =>
    props.duckStatus === 'ready' ? 'green' : props.duckStatus === 'loading' ? 'amber' : props.duckStatus === 'error' ? 'red' : 'dim';

  const gpuTone = () => {
    if (props.gpuError) return 'red';
    if (!props.gpuStats) return 'dim';
    return props.gpuStats.backend === 'webgpu' ? 'green' : 'amber';
  };
  const gpuLabel = () => {
    if (props.gpuError) return 'ERROR';
    const s = props.gpuStats;
    if (!s) return 'NEGOTIATING';
    if (s.backend === 'webgpu') return `WEBGPU ${s.fps.toFixed(0)} FPS`;
    if (s.backend === '2d-fallback') return `2D FALLBACK ${s.fps.toFixed(0)} FPS`;
    return 'OFFLINE';
  };

  const streamTone = () =>
    props.streamStatus.state === 'connected'
      ? props.streamStatus.upstream === 'disconnected'
        ? 'amber'
        : 'green'
      : props.streamStatus.state === 'connecting'
        ? 'amber'
        : 'red';

  return (
    <footer class="bottom-strip" aria-label="Streaming diagnostics and engine status">
      <section class="strip-section strip-stream">
        <div class="strip-head">
          <span class="strip-title">BINARY STREAM // DIAGNOSTICS</span>
          <span class="mini-chip" classList={{ [`tone-${streamTone()}`]: true }}>
            {props.streamStatus.mode} · {props.streamStatus.state.toUpperCase()}
            {props.streamStatus.upstream !== 'unknown' ? ` · UPSTREAM ${props.streamStatus.upstream.toUpperCase()}` : ''}
          </span>
        </div>
        <div class="diag-stats">
          <span>
            RX <b>{props.framesReceived}</b>
          </span>
          <span classList={{ bad: props.framesRejected > 0 }}>
            REJ <b>{props.framesRejected}</b>
          </span>
          <span>
            RATE <b>{props.framesPerMinute}</b>/min
          </span>
          <span>
            HEARTBEAT <b>{props.streamStatus.state === 'connected' ? 'OK' : '—'}</b>
          </span>
          <Show when={props.streamStatus.attempt > 0}>
            <span>
              RETRY <b>#{props.streamStatus.attempt}</b>
            </span>
          </Show>
          <Show when={props.lastFrame}>
            {(frame) => (
              <span class="diag-last" title={`Event ${frame().eventId ?? '—'}`}>
                LAST <b>{frame().label}</b> {frame().bytes ?? 0}B
                <Show when={frame().seriesKey}> · {frame().seriesKey}</Show>
              </span>
            )}
          </Show>
          <Show when={props.lastFrame}>
            {(frame) => <span class="diag-age">{fmtAge(frame().t, props.nowMs)}</span>}
          </Show>
        </div>
        <div class="diag-log" aria-label="Recent stream diagnostic lines">
          <Show
            when={props.recent.length > 0}
            fallback={
              <div class="diag-line dim">
                AWAITING BINARY ENVELOPES · {props.streamStatus.lastError || `WS ${props.streamStatus.state.toUpperCase()} — RETRY BACKOFF 1s..20s`}
              </div>
            }
          >
            <For each={props.recent.slice(-3).reverse()}>
              {(entry) => (
                <div class={`diag-line dir-${entry.dir.toLowerCase()}`} title={diagLineText(entry)}>
                  <span class="diag-time">{timeOfDay(entry.t)}</span>
                  <span class="diag-dir">{entry.dir}</span>
                  <span class="diag-text">{diagLineText(entry)}</span>
                </div>
              )}
            </For>
          </Show>
        </div>
      </section>

      <section class="strip-section strip-engines" aria-label="Compute engines">
        <div class="engine-row">
          <span class="engine-label">WASM ANALYTICS</span>
          <span class={`mini-chip tone-${wasmTone()}`} title={props.wasmError || 'analytics-wasm ABI v1'}>
            {wasmLabel()}
          </span>
        </div>
        <div class="engine-row">
          <span class="engine-label">DUCKDB-WASM</span>
          <span class={`mini-chip tone-${duckTone()}`} title={props.duckMessage || 'Client-side analytical SQL'}>
            {duckLabel()}
          </span>
        </div>
        <div class="engine-row">
          <span class="engine-label">RENDERER</span>
          <span class={`mini-chip tone-${gpuTone()}`} title={props.gpuError || props.gpuStats?.adapter || 'WebGPU Earth'}>
            {gpuLabel()}
          </span>
        </div>
        <div class="engine-row">
          <span class="engine-label">FLATBUFFERS</span>
          <span class="mini-chip tone-green">NXS1 · v1</span>
        </div>
      </section>

      <section class="strip-section strip-keys" aria-label="Keyboard shortcuts and notice">
        <div class="strip-title">KEYBOARD // OPERATIONS</div>
        <div class="keys-grid">
          <span><kbd>⌘K</kbd> COMMAND</span>
          <span><kbd>G</kbd> GLOBE</span>
          <span><kbd>1-3</kbd> FEEDS</span>
          <span><kbd>4</kbd> SQL</span>
          <span><kbd>5-7</kbd> MARKET</span>
          <span><kbd>R</kbd> REPLAY</span>
          <span><kbd>F</kbd> OPS</span>
          <span><kbd>?</kbd> HELP</span>
          <span><kbd>B</kbd> BENCH</span>
        </div>
        <div class="strip-notice">LIVE AGGREGATE PUBLIC THREAT TELEMETRY · NOT INDIVIDUALLY OBSERVED ATTACKS</div>
      </section>
    </footer>
  );
}
