import { Show } from 'solid-js';

export interface HelpOverlayProps {
  open: boolean;
  onClose: () => void;
}

const SHORTCUTS: Array<{ keys: string; action: string }> = [
  { keys: 'Ctrl/⌘ + K  ·  :', action: 'Open command palette' },
  { keys: 'G', action: 'Focus globe viewport (then drag / wheel / click)' },
  { keys: '1', action: 'Open DDoS & geographic concentration feed' },
  { keys: '2', action: 'Open Radar outage annotations feed' },
  { keys: '3', action: 'Open BGP routing events feed' },
  { keys: '4', action: 'Open DuckDB-Wasm SQL console' },
  { keys: 'R', action: 'Load or exit historical replay' },
  { keys: '[  /  ]', action: 'Step replay backward / forward' },
  { keys: 'Space', action: 'Play or pause replay while active' },
  { keys: 'F', action: 'Toggle fullscreen operations mode' },
  { keys: 'B', action: 'Toggle synthetic benchmark overlay (not telemetry)' },
  { keys: '?', action: 'Show this help' },
  { keys: 'Esc', action: 'Close overlay / clear country selection' },
];

export function HelpOverlay(props: HelpOverlayProps) {
  return (
    <Show when={props.open}>
      <div class="modal-backdrop" onClick={() => props.onClose()}>
        <div class="help-panel" role="dialog" aria-modal="true" aria-label="Help and data notes" onClick={(event) => event.stopPropagation()}>
          <header class="help-head">
            <div>
              <div class="panel-kicker">OPERATOR MANUAL // REV 0.1</div>
              <h2 class="panel-title">NEXUS KEYBOARD & DATA NOTES</h2>
            </div>
            <button type="button" class="icon-button" onClick={() => props.onClose()} aria-label="Close help">
              ✕
            </button>
          </header>

          <div class="help-columns">
            <section>
              <div class="section-label">KEYBOARD NAVIGATION</div>
              <dl class="help-shortcuts">
                {SHORTCUTS.map((s) => (
                  <>
                    <dt><kbd>{s.keys}</kbd></dt>
                    <dd>{s.action}</dd>
                  </>
                ))}
              </dl>
            </section>
            <section class="help-notes">
              <div class="section-label">DATA TRUTH & OPERATION</div>
              <p>
                NEXUS visualises <b>aggregate</b> Cloudflare Radar telemetry obtained from the documented Cloudflare API with a
                token. It never fabricates attack events and never implies that aggregate statistics are individually observed
                attacks.
              </p>
              <ul>
                <li>
                  <b>No feed:</b> if the token is absent or ingestion has not stored data, telemetry panels stay empty and the
                  terminal says so. The globe still shows procedural geometry and stars only.
                </li>
                <li>
                  <b>Geography:</b> country rankings are percentage shares of aggregate attacks. H3 cells index Natural Earth
                  country label points (resolutions 2–4); they are country-scale indicators, not attack coordinates.
                </li>
                <li>
                  <b>Flows:</b> Layer 7 arrows are Cloudflare's aggregate origin→target country pairs, not packet traces.
                </li>
                <li>
                  <b>Outages & BGP:</b> annotations and events are shown as published by Cloudflare, with cause/type as reported and
                  raw BGP JSON available. NEXUS does not independently verify them.
                </li>
                <li>
                  <b>Anomalies:</b> the Rust processor and local baseline rules use a modified z-score (median/MAD). Zero-MAD
                  baselines are skipped rather than guessed.
                </li>
                <li>
                  <b>Alerts:</b> defensive rules run locally in this browser; no external notifications or actions are performed.
                </li>
                <li>
                  <b>Synthetic benchmark:</b> explicitly labelled “NOT TELEMETRY”, generated only inside the GPU, never sent to the
                  gateway, ClickHouse, NATS or DuckDB tables.
                </li>
                <li>
                  <b>Replay & SQL:</b> replay reconstructs stored gateway snapshots only; DuckDB-Wasm queries run locally over rows
                  already received.
                </li>
              </ul>
              <p class="help-source">
                Source documentation:{' '}
                <a href="https://developers.cloudflare.com/radar/" target="_blank" rel="noopener noreferrer">
                  developers.cloudflare.com/radar ↗
                </a>
              </p>
            </section>
          </div>

          <footer class="help-foot">
            <span class="dim">LOCAL MONITORING RULES — NO EXTERNAL ACTIONS</span>
            <button type="button" class="mini-button active" onClick={() => props.onClose()}>
              CLOSE [ESC]
            </button>
          </footer>
        </div>
      </div>
    </Show>
  );
}
