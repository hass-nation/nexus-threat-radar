import { Show } from 'solid-js';
import { LIVE_PUBLIC, STATIC_DEMO } from '../lib/api';

export interface TopBarProps {
  nowMs: number;
  stateLabel: string;
  stateTone: 'green' | 'amber' | 'red' | 'dim' | 'violet';
  freshness: string;
  replay: boolean;
  synthetic: boolean;
  ops: boolean;
  streamLabel: string;
  streamState: 'connected' | 'connecting' | 'disconnected';
  healthClickhouse?: string;
  healthNats?: string;
  onOpenPalette: () => void;
  onOpenTerminal: () => void;
  onToggleFullscreen: () => void;
  onOpenHelp: () => void;
}

export function TopBar(props: TopBarProps) {
  return (
    <header class="topbar" role="banner">
      <div class="brand">
        <svg class="brand-glyph" viewBox="0 0 40 40" aria-hidden="true">
          <circle cx="20" cy="20" r="17" fill="none" stroke="currentColor" stroke-opacity="0.28" />
          <circle cx="20" cy="20" r="12.5" fill="none" stroke="currentColor" stroke-opacity="0.55" stroke-dasharray="2 3" />
          <path d="M20 3V11M20 29V37M3 20H11M29 20H37" stroke="currentColor" stroke-width="1" />
          <path d="M20 12.8 26.2 16.4V23.6L20 27.2 13.8 23.6V16.4Z" fill="none" stroke="currentColor" stroke-width="1.2" />
          <circle cx="20" cy="20" r="2.4" fill="currentColor" />
        </svg>
        <div class="brand-text">
          <div class="brand-name">
            NEXUS<span class="brand-slash">//</span><span class="brand-sub">THREAT RADAR</span>
          </div>
          <div class="brand-tag">GLOBAL CYBER THREAT INTELLIGENCE · EXPERIMENTAL TERMINAL</div>
        </div>
      </div>

      <div class="top-readouts" aria-label="Telemetry status">
        <span class={`state-pill tone-${props.stateTone}`}>
          <span class="pulse-dot" aria-hidden="true" />
          {props.stateLabel}
        </span>
        <span class="readout">
          <span class="readout-key">SRC</span>
          {LIVE_PUBLIC ? 'IODA·RIS LIVE' : STATIC_DEMO ? 'DEMO SNAPSHOT' : 'LIVE FEEDS'}
        </span>
        <span class="readout">
          <span class="readout-key">FRESH</span>
          {props.freshness}
        </span>
        <span class="readout clock-readout">
          <span class="readout-key">UTC</span>
          {new Date(props.nowMs).toISOString().replace('T', ' ').slice(0, 19)}
        </span>
        <Show when={props.healthClickhouse}>
          <span class="readout deps-readout">
            <span class="readout-key">CH</span>
            {String(props.healthClickhouse).toUpperCase()}
            <span class="sep">/</span>
            <span class="readout-key">NATS</span>
            {String(props.healthNats ?? '?').toUpperCase()}
          </span>
        </Show>
        <Show when={props.replay}>
          <span class="tag-chip tone-amber">REPLAY BUFFER</span>
        </Show>
        <Show when={props.synthetic}>
          <span class="tag-chip tone-red">SYNTHETIC</span>
        </Show>
      </div>

      <div class="top-actions">
        <span class={`link-chip link-${props.streamState}`} title="Telemetry stream transport state">
          LINK {props.streamLabel}
        </span>
        <button type="button" class="term-button" onClick={() => props.onOpenPalette()} title="Open command palette (Ctrl/Cmd+K)">
          <kbd>⌘K</kbd>
          <span>COMMAND</span>
        </button>
        <button
          type="button"
          class="term-button term-open-button"
          onClick={() => props.onOpenTerminal()}
          title="Open the NEXUS multi-API terminal screen (Y)"
          aria-label="Open the NEXUS multi-API terminal screen"
          aria-keyshortcuts="Y"
        >
          <kbd>Y</kbd>
          <span>TERMINAL</span>
        </button>
        <button
          type="button"
          class="term-button"
          classList={{ active: props.ops }}
          onClick={() => props.onToggleFullscreen()}
          title="Toggle fullscreen operations mode (F)"
        >
          <kbd>F</kbd>
          <span>{props.ops ? 'OPS ON' : 'OPS'}</span>
        </button>
        <button type="button" class="term-button icon-only" onClick={() => props.onOpenHelp()} title="Keyboard shortcuts and data notes (?)" aria-label="Open help">
          <kbd>?</kbd>
        </button>
      </div>
    </header>
  );
}
