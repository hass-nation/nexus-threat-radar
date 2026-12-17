import { Show } from 'solid-js';
import { fmtUtcClock, fmtUtcHourMinute } from '../lib/format';

export interface ReplayPanelProps {
  active: boolean;
  loading: boolean;
  playing: boolean;
  error: string | null;
  frameCount: number;
  cursor: number;
  frameFetchedAt: number | null;
  frameObservedAt: number | null;
  firstFetchedAt: number | null;
  lastFetchedAt: number | null;
  onToggle: () => void;
  onPlayToggle: () => void;
  onStep: (delta: number) => void;
  onCursor: (index: number) => void;
}

export function ReplayPanel(props: ReplayPanelProps) {
  const atStart = () => props.cursor <= 0;
  const atEnd = () => props.cursor >= props.frameCount - 1;

  return (
    <section class="panel replay-panel" aria-label="Temporal replay engine">
      <header class="panel-head">
        <div>
          <div class="panel-kicker">TEMPORAL ENGINE</div>
          <h2 class="panel-title">HISTORICAL REPLAY</h2>
        </div>
        <button
          type="button"
          class="mini-button"
          classList={{ active: props.active, danger: props.active }}
          disabled={props.loading}
          onClick={() => props.onToggle()}
        >
          {props.loading ? 'LOADING…' : props.active ? 'EXIT REPLAY' : 'LOAD 24H'}
        </button>
      </header>

      <Show when={props.error}>
        <div class="inline-error" role="alert">
          {props.error}
        </div>
      </Show>

      <Show
        when={props.active}
        fallback={
          <div class="replay-idle">
            <p class="replay-copy">
              Reconstructs stored gateway snapshots over the last 24 hours. Only observations already persisted to ClickHouse are
              replayed — history is never interpolated or fabricated.
            </p>
            <div class="replay-hints">
              <span><kbd>R</kbd> TOGGLE</span>
              <span><kbd>[</kbd><kbd>]</kbd> STEP</span>
              <span><kbd>SPACE</kbd> PLAY</span>
            </div>
          </div>
        }
      >
        <div class="replay-active">
          <div class="replay-clock-row">
            <div>
              <div class="replay-clock">{props.frameFetchedAt ? fmtUtcClock(props.frameFetchedAt) : '—'}</div>
              <div class="dim small">FETCHED SNAPSHOT · OBSERVED {props.frameObservedAt ? fmtUtcHourMinute(props.frameObservedAt) : '—'} UTC</div>
            </div>
            <span class="tag-chip tone-amber pulse-chip">REPLAY</span>
          </div>

          <input
            class="range-input replay-range"
            type="range"
            min="0"
            max={Math.max(0, props.frameCount - 1)}
            step="1"
            value={props.cursor}
            aria-label="Replay timeline position"
            aria-valuetext={`Frame ${props.cursor + 1} of ${props.frameCount}`}
            onInput={(e) => props.onCursor(Number(e.currentTarget.value))}
          />

          <div class="replay-range-labels">
            <span>{props.firstFetchedAt ? fmtUtcHourMinute(props.firstFetchedAt) : '—'}</span>
            <span class="replay-frame-count">FRAME {props.cursor + 1} / {props.frameCount}</span>
            <span>{props.lastFetchedAt ? fmtUtcHourMinute(props.lastFetchedAt) : '—'}</span>
          </div>

          <div class="replay-controls">
            <button type="button" class="icon-button" onClick={() => props.onStep(-1)} disabled={atStart()} title="Previous snapshot ([)" aria-label="Previous snapshot">
              ◀
            </button>
            <button type="button" class="replay-play" onClick={() => props.onPlayToggle()} title="Play or pause replay (Space)">
              {props.playing ? '❚❚ PAUSE' : '▶ PLAY'}
            </button>
            <button type="button" class="icon-button" onClick={() => props.onStep(1)} disabled={atEnd()} title="Next snapshot (])" aria-label="Next snapshot">
              ▶
            </button>
            <button type="button" class="icon-button" onClick={() => props.onCursor(props.frameCount - 1)} disabled={atEnd()} title="Jump to latest replay frame" aria-label="Jump to latest replay frame">
              ⏭
            </button>
          </div>
          <div class="dim small replay-note">
            LIVE POLLING CONTINUES IN BACKGROUND · DISPLAY IS HISTORICAL REPLAY BUFFER
          </div>
        </div>
      </Show>
    </section>
  );
}
