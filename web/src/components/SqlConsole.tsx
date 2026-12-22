import { createEffect, createSignal, For, onCleanup, Show } from 'solid-js';
import {
  DEFAULT_SQL_QUERY,
  DuckDbSession,
  SQL_PRESETS,
  SQL_TABLE_NAMES,
  type DuckDbInfo,
  type SqlQueryResult,
  type SqlTableLoad,
} from '../lib/duckdb';
import { installFocusTrap } from '../lib/focusTrap';
import { animateOverlayPanel } from '../lib/motion';
import { readOnlySqlError } from '../lib/sqlGuard';
import type { DuckDbStatus, Overview } from '../lib/types';

export interface SqlConsoleProps {
  open: boolean;
  /** Buffer snapshot used when tables are (re)loaded; never sent anywhere. */
  overview: Overview;
  replay: boolean;
  onClose: () => void;
  onStatus: (status: DuckDbStatus, message: string) => void;
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function SqlConsole(props: SqlConsoleProps) {
  let session: DuckDbSession | null = null;
  let textareaRef: HTMLTextAreaElement | undefined;
  let panelRef: HTMLElement | undefined;
  let trapCleanup: (() => void) | undefined;

  createEffect(() => {
    if (!props.open) {
      trapCleanup?.();
      trapCleanup = undefined;
      return;
    }
    queueMicrotask(() => {
      if (props.open) trapCleanup = installFocusTrap(panelRef);
    });
  });
  let loadToken = 0;

  const [sql, setSql] = createSignal(DEFAULT_SQL_QUERY);
  const [status, setStatus] = createSignal<DuckDbStatus>('idle');
  const [message, setMessage] = createSignal('IDLE');
  const [busy, setBusy] = createSignal(false);
  const [running, setRunning] = createSignal(false);
  const [result, setResult] = createSignal<SqlQueryResult | null>(null);
  const [error, setError] = createSignal<string | null>(null);
  const [load, setLoad] = createSignal<SqlTableLoad | null>(null);
  const [info, setInfo] = createSignal<DuckDbInfo | null>(null);

  const publishStatus = (next: DuckDbStatus, text: string) => {
    setStatus(next);
    setMessage(text);
    props.onStatus(next, text);
  };

  const ensureSession = async (): Promise<DuckDbSession> => {
    if (!session) session = new DuckDbSession();
    await session.init();
    const current = session.getInfo();
    if (current) setInfo(current);
    return session;
  };

  /** Initialise DuckDB-Wasm lazily and load the current buffer into local tables. */
  async function prepare(forceNew = false): Promise<void> {
    const token = ++loadToken;
    setError(null);
    if (forceNew && session) {
      const old = session;
      session = null;
      setInfo(null);
      void old.dispose();
    }
    setBusy(true);
    publishStatus('loading', 'LOADING');
    try {
      const db = await ensureSession();
      if (token !== loadToken) return;
      const snapshot = props.overview;
      const loaded = await db.reload(snapshot);
      if (token !== loadToken) return;
      setLoad(loaded);
      const total = Object.values(loaded.counts).reduce((sum, count) => sum + count, 0);
      publishStatus('ready', `READY · ${total} ROWS`);
    } catch (caught) {
      if (token !== loadToken) return;
      const text = errorText(caught);
      setError(text);
      publishStatus('error', text);
    } finally {
      if (token === loadToken) setBusy(false);
    }
  }

  async function runQuery(): Promise<void> {
    if (running() || busy()) return;
    const statement = sql().trim();
    const invalid = readOnlySqlError(statement);
    if (invalid) {
      setError(invalid);
      setResult(null);
      return;
    }
    if (!session || !session.isReady || status() !== 'ready') {
      setError('LOCAL DUCKDB ENGINE IS NOT READY — WAIT FOR TABLE LOAD OR RETRY THE ENGINE.');
      return;
    }
    setRunning(true);
    setError(null);
    try {
      const next = await session.query(statement);
      setResult(next);
    } catch (caught) {
      setResult(null);
      setError(errorText(caught));
    } finally {
      setRunning(false);
    }
  }

  function choosePreset(query: string): void {
    setSql(query);
    setError(null);
    textareaRef?.focus();
  }

  createEffect(() => {
    if (!props.open) return;
    // Re-open reloads the latest displayed buffer. Only props.open is tracked.
    void prepare();
    queueMicrotask(() => textareaRef?.focus());
  });

  onCleanup(() => {
    trapCleanup?.();
    trapCleanup = undefined;
    loadToken += 1;
    const old = session;
    session = null;
    void old?.dispose();
  });

  const statusTone = () =>
    status() === 'ready' ? 'tone-green' : status() === 'error' ? 'tone-red' : status() === 'loading' ? 'tone-amber' : 'tone-dim';

  const statusShort = () =>
    status() === 'ready' ? 'READY' : status() === 'error' ? 'ERROR' : status() === 'loading' ? 'LOADING' : 'IDLE';

  return (
    <Show when={props.open}>
      <div class="modal-backdrop sql-backdrop" onClick={() => props.onClose()}>
        <section
          ref={(el) => {
            panelRef = el;
            queueMicrotask(() => animateOverlayPanel(el));
          }}
          tabindex="-1"
          class="sql-panel"
          role="dialog"
          aria-modal="true"
          aria-label="DuckDB-Wasm SQL console"
          onClick={(event) => event.stopPropagation()}
        >
          <header class="sql-head">
            <div>
              <div class="panel-kicker">CLIENT-SIDE ANALYTICAL ENGINE // LOCAL EXECUTION</div>
              <h2 class="panel-title">DUCKDB-WASM SQL CONSOLE</h2>
            </div>
            <div class="sql-head-meta">
              <span class={`mini-chip ${statusTone()}`} title={message()}>
                {statusShort()}
              </span>
              <span class="mini-chip" classList={{ 'tone-amber': props.replay, 'tone-green': !props.replay }}>
                {props.replay ? 'REPLAY BUFFER' : 'LIVE BUFFER'}
              </span>
              <button type="button" class="icon-button" onClick={() => props.onClose()} aria-label="Close SQL console" title="Close (Esc)">
                ✕
              </button>
            </div>
          </header>

          <div class="sql-meta-row">
            <span class="sql-meta-item">
              <em>ENGINE</em> DuckDB-Wasm {info()?.version ?? '—'}
            </span>
            <span class="sql-meta-item">
              <em>BUNDLE</em> {info()?.bundle?.toUpperCase() ?? '—'}
            </span>
            <span class="sql-meta-item">
              <em>LOAD</em> {load() ? `${load()!.elapsedMs} ms` : '—'}
            </span>
            <span class="sql-meta-note">TABLES ARE LOCAL SNAPSHOTS · REFRESH TO RELOAD · NO SQL LEAVES THIS BROWSER</span>
          </div>

          <div class="sql-table-counts" aria-label="Loaded local table row counts">
            <For each={SQL_TABLE_NAMES}>
              {(name) => (
                <span class="sql-count-chip" classList={{ empty: (load()?.counts[name] ?? 0) === 0 }}>
                  <b>{name}</b>
                  <span>{load()?.counts[name] ?? 0}</span>
                </span>
              )}
            </For>
          </div>

          <Show when={error()}>
            <div class="inline-error sql-error" role="alert">
              <span>{error()}</span>
              <Show when={status() === 'error'}>
                <button type="button" class="mini-button" onClick={() => void prepare(true)}>
                  RETRY ENGINE
                </button>
              </Show>
            </div>
          </Show>

          <div class="sql-presets" role="group" aria-label="Query presets">
            <span class="section-label">PRESETS</span>
            <For each={SQL_PRESETS}>
              {(preset) => (
                <button
                  type="button"
                  class="mini-button sql-preset"
                  onClick={() => choosePreset(preset.sql)}
                  title={preset.sql}
                >
                  {preset.label}
                </button>
              )}
            </For>
          </div>

          <div class="sql-editor-wrap">
            <div class="sql-editor-label">
              <span>SQL // READ-ONLY ANALYTICAL QUERY</span>
              <span class="dim">CTRL/⌘ + ENTER TO EXECUTE</span>
            </div>
            <textarea
              ref={textareaRef}
              class="sql-editor"
              aria-label="SQL query editor"
              spellcheck={false}
              autocomplete="off"
              rows={9}
              value={sql()}
              onInput={(event) => setSql(event.currentTarget.value)}
              onKeyDown={(event) => {
                if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
                  event.preventDefault();
                  void runQuery();
                }
              }}
            />
          </div>

          <div class="sql-actions">
            <button
              type="button"
              class="run-button"
              disabled={running() || busy() || status() !== 'ready'}
              onClick={() => void runQuery()}
            >
              {running() ? 'EXECUTING…' : '▶ RUN QUERY'}
            </button>
            <button
              type="button"
              class="mini-button"
              disabled={busy()}
              onClick={() => void prepare(status() === 'error')}
              title="Reload local tables from the current displayed buffer"
            >
              {busy() ? 'LOADING…' : '↻ REFRESH TABLES'}
            </button>
            <span class="dim small">
              {result()
                ? `${result()!.shown} SHOWN / ${result()!.totalRows} TOTAL · ${result()!.elapsedMs} ms`
                : 'READ-ONLY SQL · CLIENT-SIDE EXECUTION'}
            </span>
          </div>

          <Show when={busy() && !load()}>
            <div class="sql-empty">
              <div class="empty-title">LOADING DUCKDB-WASM ENGINE…</div>
              <div class="empty-note">Fetching the WebAssembly bundle and worker; first load can take a few seconds.</div>
            </div>
          </Show>

          <Show when={result()}>
            {(res) => (
              <div class="sql-result-wrap">
                <Show when={res().truncated}>
                  <div class="sql-truncated">
                    DISPLAY CAPPED AT {res().shown} OF {res().totalRows} ROWS · ADD A LIMIT OR AGGREGATION FOR FULL RESULTS
                  </div>
                </Show>
                <Show
                  when={res().rows.length > 0}
                  fallback={
                    <div class="sql-empty compact">
                      <div class="empty-title">QUERY RETURNED ZERO ROWS</div>
                      <div class="empty-note">The local tables are loaded from validated gateway rows; empty tables return no invented rows.</div>
                    </div>
                  }
                >
                  <div class="sql-table-scroll">
                    <table class="sql-table">
                      <thead>
                        <tr>
                          <For each={res().columns}>{(column) => <th>{column}</th>}</For>
                        </tr>
                      </thead>
                      <tbody>
                        <For each={res().rows}>
                          {(row) => (
                            <tr>
                              <For each={res().columns}>{(column) => <td>{row[column] ?? 'NULL'}</td>}</For>
                            </tr>
                          )}
                        </For>
                      </tbody>
                    </table>
                  </div>
                </Show>
              </div>
            )}
          </Show>

          <Show when={!result() && !error() && !busy()}>
            <div class="sql-empty">
              <div class="empty-title">LOCAL ANALYTICS READY</div>
              <div class="empty-note">
                Choose a preset or write a query against series, geo, flows, outages, bgp_events, anomalies and provenance.
                Results are computed in this tab and never sent to the gateway.
              </div>
            </div>
          </Show>

          <footer class="sql-foot">
            <span>LOCAL MONITORING WORKSPACE — NO EXTERNAL QUERY ENGINE</span>
            <button type="button" class="mini-button" onClick={() => props.onClose()}>
              CLOSE [ESC]
            </button>
          </footer>
        </section>
      </div>
    </Show>
  );
}
