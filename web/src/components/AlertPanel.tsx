import { createMemo, createSignal, For, Show } from 'solid-js';
import type { AlertItem, AlertPreset, AlertRuleConfig } from '../lib/alerts';
import { clampStaleSeconds, clampZThreshold, presetNameError, rulesEqual } from '../lib/alerts';
import { fmtAge, fmtDurationSeconds } from '../lib/format';

export interface AlertPanelProps {
  rules: AlertRuleConfig;
  alerts: AlertItem[];
  presets: AlertPreset[];
  engineLabel: string;
  baselineCount: number;
  seriesCount: number;
  nowMs: number;
  replayContext: boolean;
  wasmError?: string;
  onChange: (patch: Partial<AlertRuleConfig>) => void;
  onApplyPreset: (preset: AlertPreset) => void;
  onSavePreset: (name: string) => void;
  onDeletePreset: (id: string) => void;
}

export function AlertPanel(props: AlertPanelProps) {
  const [presetPick, setPresetPick] = createSignal('');
  const [presetName, setPresetName] = createSignal('');
  const [presetMsg, setPresetMsg] = createSignal('');
  const activePreset = createMemo(() => props.presets.find((preset) => rulesEqual(preset.rules, props.rules)) ?? null);

  function applyPreset(id: string): void {
    setPresetPick(id);
    setPresetMsg('');
    const preset = props.presets.find((entry) => entry.id === id);
    if (preset) props.onApplyPreset(preset);
  }

  function savePreset(): void {
    const name = presetName().trim();
    const error = presetNameError(name, props.presets);
    if (error) {
      setPresetMsg(error);
      return;
    }
    props.onSavePreset(name);
    setPresetName('');
    setPresetMsg('PRESET SAVED IN THIS BROWSER');
  }

  function deletePreset(): void {
    const active = activePreset();
    if (!active || active.builtin) return;
    props.onDeletePreset(active.id);
    setPresetPick('');
    setPresetMsg('PRESET REMOVED');
  }

  return (
    <section class="panel alert-panel" aria-label="Defensive monitoring alert rules">
      <header class="panel-head">
        <div>
          <div class="panel-kicker">DEFENSIVE MONITORING</div>
          <h2 class="panel-title">ALERT RULES</h2>
        </div>
        <div class="alert-head-meta">
          <span class="mini-chip" classList={{ 'tone-green': props.engineLabel.startsWith('WASM'), 'tone-amber': !props.engineLabel.startsWith('WASM') }}>
            {props.engineLabel}
          </span>
          <span class="count-chip" classList={{ hot: props.alerts.length > 0 }}>
            {props.alerts.length} ACTIVE
          </span>
        </div>
      </header>

      <div class="alert-preset-row">
        <label class="local-picker alert-preset-picker">
          <span>PRESET</span>
          <select
            aria-label="Alert rule preset"
            value={activePreset()?.id ?? presetPick()}
            onChange={(event) => applyPreset(event.currentTarget.value)}
          >
            <Show when={!activePreset()}>
              <option value="">CUSTOM RULES</option>
            </Show>
            <For each={props.presets}>
              {(preset) => (
                <option value={preset.id}>
                  {preset.builtin ? preset.name : `★ ${preset.name}`}
                </option>
              )}
            </For>
          </select>
        </label>
        <Show when={activePreset() && !activePreset()!.builtin}>
          <button type="button" class="mini-button danger" onClick={deletePreset} title="Delete this saved preset">
            DELETE
          </button>
        </Show>
      </div>
      <div class="alert-preset-save">
        <input
          type="text"
          class="preset-name-input"
          aria-label="Name for a saved preset"
          placeholder="SAVE CURRENT RULES AS…"
          maxlength="40"
          value={presetName()}
          onInput={(event) => setPresetName(event.currentTarget.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter') {
              event.preventDefault();
              savePreset();
            }
          }}
        />
        <button type="button" class="mini-button" onClick={savePreset} title="Save the current rules as a local preset">
          SAVE
        </button>
      </div>
      <Show when={presetMsg()}>
        <div class="pane-source" role="status">
          {presetMsg()}
        </div>
      </Show>

      <div class="rule-grid">
        <label class="rule-control" for="rule-z-threshold">
          <span class="rule-label">
            MODIFIED-Z THRESHOLD <b>{props.rules.zThreshold.toFixed(1)}σ</b>
          </span>
          <input
            id="rule-z-threshold"
            class="range-input"
            type="range"
            min="1"
            max="10"
            step="0.1"
            value={props.rules.zThreshold}
            aria-valuetext={`${props.rules.zThreshold.toFixed(1)} sigma`}
            onInput={(e) => props.onChange({ zThreshold: clampZThreshold(Number(e.currentTarget.value)) })}
          />
          <span class="rule-scale">
            <span>1.0 SENSITIVE</span>
            <span>10.0 STRICT</span>
          </span>
        </label>

        <label class="rule-control" for="rule-stale-seconds">
          <span class="rule-label">
            FEED STALENESS LIMIT <b>{fmtDurationSeconds(props.rules.staleSeconds)}</b>
          </span>
          <div class="stale-row">
            <input
              id="rule-stale-seconds"
              class="num-input"
              type="number"
              min="60"
              max="86400"
              step="60"
              value={props.rules.staleSeconds}
              onChange={(e) => props.onChange({ staleSeconds: clampStaleSeconds(Number(e.currentTarget.value)) })}
            />
            <span class="dim small">SECONDS · LOCAL VIEW</span>
          </div>
        </label>

        <div class="toggle-grid" role="group" aria-label="Alert rule toggles">
          <label class="rule-toggle" classList={{ on: props.rules.anomalyEnabled }}>
            <input
              type="checkbox"
              checked={props.rules.anomalyEnabled}
              onChange={(e) => props.onChange({ anomalyEnabled: e.currentTarget.checked })}
            />
            <span class="toggle-mark" aria-hidden="true" />
            ANOMALY Z-SCORE
          </label>
          <label class="rule-toggle" classList={{ on: props.rules.outageEnabled }}>
            <input
              type="checkbox"
              checked={props.rules.outageEnabled}
              onChange={(e) => props.onChange({ outageEnabled: e.currentTarget.checked })}
            />
            <span class="toggle-mark" aria-hidden="true" />
            IODA OUTAGES
          </label>
          <label class="rule-toggle" classList={{ on: props.rules.bgpEnabled }}>
            <input
              type="checkbox"
              checked={props.rules.bgpEnabled}
              onChange={(e) => props.onChange({ bgpEnabled: e.currentTarget.checked })}
            />
            <span class="toggle-mark" aria-hidden="true" />
            BGP EVENTS
          </label>
          <label class="rule-toggle" classList={{ on: props.rules.staleEnabled }}>
            <input
              type="checkbox"
              checked={props.rules.staleEnabled}
              onChange={(e) => props.onChange({ staleEnabled: e.currentTarget.checked })}
            />
            <span class="toggle-mark" aria-hidden="true" />
            STALE FEED
          </label>
        </div>
      </div>

      <div class="rule-foot">
        <span class="dim">
          LOCAL MONITORING RULES — NO EXTERNAL ACTIONS · BASELINES {props.baselineCount}/{props.seriesCount} · PRESETS &amp;
          CUSTOM RULES TRAVEL IN THE VIEW LINK
        </span>
        <Show when={props.replayContext}>
          <span class="tag-chip tone-amber">REPLAY CONTEXT</span>
        </Show>
      </div>

      <Show when={props.wasmError}>
        <div class="inline-warn" title={props.wasmError}>
          WASM ENGINE OFFLINE — USING JS FALLBACK
        </div>
      </Show>

      <div class="alert-feed" aria-live="polite">
        <Show
          when={props.alerts.length > 0}
          fallback={
            <div class="empty-block compact">
              <div class="empty-title">NO RULES TRIGGERED</div>
              <div class="empty-note">
                {props.replayContext
                  ? 'No configured rule matches the replayed observations.'
                  : 'Thresholds are evaluated locally against received telemetry. No fabricated alerts.'}
              </div>
            </div>
          }
        >
          <For each={props.alerts.slice(0, 24)}>
            {(alert: AlertItem) => (
              <article class={`alert-item sev-${alert.severity}`}>
                <div class="alert-line">
                  <span class="alert-sev">{alert.severity.toUpperCase()}</span>
                  <span class="alert-title">{alert.title}</span>
                  <span class="alert-time">{fmtAge(alert.ts, props.nowMs)}</span>
                </div>
                <div class="alert-detail">{alert.detail}</div>
                <div class="alert-rule">{alert.rule}</div>
              </article>
            )}
          </For>
          <Show when={props.alerts.length > 24}>
            <div class="dim small">+{props.alerts.length - 24} more alerts suppressed in this view</div>
          </Show>
        </Show>
      </div>
    </section>
  );
}
