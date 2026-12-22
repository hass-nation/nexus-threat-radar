// Local, defensive monitoring rules. Nothing here performs external actions.

import { fmtDurationSeconds, fmtUtcDateShort, humanToken, summarizeBgpEvent } from './format';
import { modifiedZScore, trailingBaseline } from './stats';
import type { Anomaly, Overview } from './types';

export interface AlertRuleConfig {
  zThreshold: number;
  staleSeconds: number;
  anomalyEnabled: boolean;
  outageEnabled: boolean;
  bgpEnabled: boolean;
  staleEnabled: boolean;
}

export interface AlertItem {
  id: string;
  severity: 'critical' | 'elevated' | 'watch' | 'info';
  source: 'anomaly' | 'outage' | 'bgp' | 'stale';
  title: string;
  detail: string;
  rule: string;
  ts: number;
  series_key?: string;
}

export interface LocalBaseline {
  series_key: string;
  ts: number;
  observed: number;
  baseline_median: number;
  baseline_mad: number;
  modified_z: number;
  delta_pct: number;
  baseline_count: number;
}

export interface AlertEvaluation {
  alerts: AlertItem[];
  baselines: LocalBaseline[];
}

export type BaselineZFn = (values: number[]) => number;

export const DEFAULT_ALERT_RULES: AlertRuleConfig = {
  zThreshold: 3.5,
  staleSeconds: 3600,
  anomalyEnabled: true,
  outageEnabled: true,
  bgpEnabled: true,
  staleEnabled: true,
};

export const ALERT_RULES_STORAGE_KEY = 'nexus.alertRules.v1';
export const ALERT_PRESETS_STORAGE_KEY = 'nexus.alertPresets.v1';
export const MAX_USER_PRESETS = 16;
export const ALERT_WINDOW = 24;
export const ALERT_MIN_BASELINE = 8;

const SEVERITY_ORDER: Record<string, number> = {
  critical: 0,
  elevated: 1,
  watch: 2,
  info: 3,
};

export function clampZThreshold(value: number): number {
  if (!Number.isFinite(value)) return DEFAULT_ALERT_RULES.zThreshold;
  return Math.min(10, Math.max(1, value));
}

export function clampStaleSeconds(value: number): number {
  if (!Number.isFinite(value)) return DEFAULT_ALERT_RULES.staleSeconds;
  return Math.min(86_400, Math.max(60, Math.round(value)));
}

/** Parse persisted rules defensively; any malformed field falls back. */
export function parseAlertRules(raw: string | null | undefined): AlertRuleConfig {
  if (!raw) return { ...DEFAULT_ALERT_RULES };
  try {
    const parsed = JSON.parse(raw) as Partial<Record<keyof AlertRuleConfig, unknown>>;
    if (!parsed || typeof parsed !== 'object') return { ...DEFAULT_ALERT_RULES };
    const z = typeof parsed.zThreshold === 'number' ? parsed.zThreshold : Number(parsed.zThreshold);
    const stale = typeof parsed.staleSeconds === 'number' ? parsed.staleSeconds : Number(parsed.staleSeconds);
    return {
      zThreshold: clampZThreshold(z),
      staleSeconds: clampStaleSeconds(stale),
      anomalyEnabled: typeof parsed.anomalyEnabled === 'boolean' ? parsed.anomalyEnabled : true,
      outageEnabled: typeof parsed.outageEnabled === 'boolean' ? parsed.outageEnabled : true,
      bgpEnabled: typeof parsed.bgpEnabled === 'boolean' ? parsed.bgpEnabled : true,
      staleEnabled: typeof parsed.staleEnabled === 'boolean' ? parsed.staleEnabled : true,
    };
  } catch {
    return { ...DEFAULT_ALERT_RULES };
  }
}

export function loadAlertRules(storage: Pick<Storage, 'getItem'> | null | undefined): AlertRuleConfig {
  if (!storage) return { ...DEFAULT_ALERT_RULES };
  try {
    return parseAlertRules(storage.getItem(ALERT_RULES_STORAGE_KEY));
  } catch {
    return { ...DEFAULT_ALERT_RULES };
  }
}

export function saveAlertRules(storage: Pick<Storage, 'setItem'> | null | undefined, rules: AlertRuleConfig): void {
  if (!storage) return;
  try {
    storage.setItem(ALERT_RULES_STORAGE_KEY, JSON.stringify(rules));
  } catch {
    // Storage can be unavailable in private mode; rules stay in memory.
  }
}

/* ------------------------------------------------------------------------ */
/* Alert rule presets (built-in plus user-saved, local browser only)         */
/* ------------------------------------------------------------------------ */

export interface AlertPreset {
  id: string;
  name: string;
  builtin: boolean;
  rules: AlertRuleConfig;
}

export const BUILTIN_ALERT_PRESETS: AlertPreset[] = [
  {
    id: 'balanced',
    name: 'Balanced (default)',
    builtin: true,
    rules: { ...DEFAULT_ALERT_RULES },
  },
  {
    id: 'sensitive',
    name: 'Sensitive',
    builtin: true,
    rules: {
      zThreshold: 2.5,
      staleSeconds: 1800,
      anomalyEnabled: true,
      outageEnabled: true,
      bgpEnabled: true,
      staleEnabled: true,
    },
  },
  {
    id: 'strict',
    name: 'Strict',
    builtin: true,
    rules: {
      zThreshold: 5,
      staleSeconds: 7200,
      anomalyEnabled: true,
      outageEnabled: true,
      bgpEnabled: true,
      staleEnabled: true,
    },
  },
  {
    id: 'outages-stale',
    name: 'Outages & staleness only',
    builtin: true,
    rules: {
      zThreshold: DEFAULT_ALERT_RULES.zThreshold,
      staleSeconds: DEFAULT_ALERT_RULES.staleSeconds,
      anomalyEnabled: false,
      outageEnabled: true,
      bgpEnabled: false,
      staleEnabled: true,
    },
  },
];

function normalizeRules(value: unknown): AlertRuleConfig {
  try {
    return parseAlertRules(JSON.stringify(value ?? {}));
  } catch {
    return { ...DEFAULT_ALERT_RULES };
  }
}

function slugifyPresetName(name: string): string {
  const slug = name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 32);
  return slug || 'preset';
}

/** Parse stored user presets defensively; malformed entries are dropped. */
export function parseUserPresets(raw: string | null | undefined): AlertPreset[] {
  if (!raw) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];
  const out: AlertPreset[] = [];
  const names = new Set<string>();
  for (const entry of parsed) {
    if (!entry || typeof entry !== 'object') continue;
    const rec = entry as Record<string, unknown>;
    const name = typeof rec.name === 'string' ? rec.name.trim().slice(0, 40) : '';
    if (!name) continue;
    const key = name.toLowerCase();
    if (names.has(key)) continue;
    names.add(key);
    const slug = slugifyPresetName(name);
    out.push({
      id: `user:${slug}`,
      name,
      builtin: false,
      rules: normalizeRules(rec.rules),
    });
    if (out.length >= MAX_USER_PRESETS) break;
  }
  return out;
}

export function loadUserPresets(storage: Pick<Storage, 'getItem'> | null | undefined): AlertPreset[] {
  if (!storage) return [];
  try {
    return parseUserPresets(storage.getItem(ALERT_PRESETS_STORAGE_KEY));
  } catch {
    return [];
  }
}

export function saveUserPresets(
  storage: Pick<Storage, 'setItem'> | null | undefined,
  presets: readonly AlertPreset[],
): void {
  if (!storage) return;
  try {
    storage.setItem(
      ALERT_PRESETS_STORAGE_KEY,
      JSON.stringify(presets.filter((preset) => !preset.builtin).map((preset) => ({ name: preset.name, rules: preset.rules }))),
    );
  } catch {
    // Storage unavailable; presets stay in memory for this session.
  }
}

/** Reason a preset name is not usable, or null when it is valid. */
export function presetNameError(name: string, presets: readonly AlertPreset[]): string | null {
  const trimmed = name.trim();
  if (!trimmed) return 'ENTER A PRESET NAME';
  if (trimmed.length > 40) return 'NAME TOO LONG (40 CHARS MAX)';
  if (presets.some((preset) => preset.name.trim().toLowerCase() === trimmed.toLowerCase())) {
    return 'NAME ALREADY EXISTS';
  }
  if (presets.filter((preset) => !preset.builtin).length >= MAX_USER_PRESETS) return 'PRESET LIMIT REACHED (16)';
  return null;
}

/** Save the current rules under a name; an existing user preset with the same name is replaced. */
export function upsertUserPreset(
  presets: readonly AlertPreset[],
  name: string,
  rules: AlertRuleConfig,
): AlertPreset[] {
  const trimmed = name.trim().slice(0, 40);
  if (!trimmed) return [...presets];
  const slug = slugifyPresetName(trimmed);
  const next: AlertPreset = {
    id: `user:${slug}`,
    name: trimmed,
    builtin: false,
    rules: {
      zThreshold: clampZThreshold(rules.zThreshold),
      staleSeconds: clampStaleSeconds(rules.staleSeconds),
      anomalyEnabled: Boolean(rules.anomalyEnabled),
      outageEnabled: Boolean(rules.outageEnabled),
      bgpEnabled: Boolean(rules.bgpEnabled),
      staleEnabled: Boolean(rules.staleEnabled),
    },
  };
  const others = presets.filter(
    (preset) => !preset.builtin && preset.name.trim().toLowerCase() !== trimmed.toLowerCase(),
  );
  const users = [...others, next].slice(-MAX_USER_PRESETS);
  const builtins = presets.filter((preset) => preset.builtin);
  return [...builtins, ...users];
}

/** Remove one user preset by id; built-in presets cannot be removed. */
export function deleteUserPreset(presets: readonly AlertPreset[], id: string): AlertPreset[] {
  return presets.filter((preset) => preset.builtin || preset.id !== id);
}

/** Two rule sets match on every field. */
export function rulesEqual(a: AlertRuleConfig, b: AlertRuleConfig): boolean {
  return (
    clampZThreshold(a.zThreshold) === clampZThreshold(b.zThreshold) &&
    clampStaleSeconds(a.staleSeconds) === clampStaleSeconds(b.staleSeconds) &&
    a.anomalyEnabled === b.anomalyEnabled &&
    a.outageEnabled === b.outageEnabled &&
    a.bgpEnabled === b.bgpEnabled &&
    a.staleEnabled === b.staleEnabled
  );
}

function severityFromZ(z: number): AlertItem['severity'] {
  const abs = Math.abs(z);
  if (abs >= 6) return 'critical';
  if (abs >= 4.5) return 'elevated';
  return 'watch';
}

function severityFromSource(value: string): AlertItem['severity'] {
  return value === 'critical' || value === 'elevated' || value === 'watch' || value === 'info'
    ? value
    : 'watch';
}

function toNumber(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim() !== '') {
    const n = Number(value);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

function asText(value: unknown): string {
  if (typeof value === 'string') return value;
  if (typeof value === 'number') return String(value);
  if (Array.isArray(value)) return value.map((v) => asText(v)).filter(Boolean).join(', ');
  return '';
}

function firstDefined(event: Record<string, unknown>, keys: string[]): unknown {
  for (const key of keys) {
    if (event[key] !== undefined && event[key] !== null && event[key] !== '') return event[key];
  }
  return undefined;
}

/**
 * Evaluate local rules against an overview and trailing-baseline statistics.
 * `baselineZ` lets the caller inject the WASM implementation; it receives the
 * last ALERT_WINDOW+1 values and must return the modified z-score of the last.
 */
export function evaluateAlerts(
  overview: Overview,
  rules: AlertRuleConfig,
  baselineZ: BaselineZFn = modifiedZScore,
  now = Date.now(),
): AlertEvaluation {
  const alerts: AlertItem[] = [];
  const baselines: LocalBaseline[] = [];
  const threshold = clampZThreshold(rules.zThreshold);
  const sourceAnomalyKeys = new Set<string>();

  /* Source-processor anomalies */
  if (rules.anomalyEnabled) {
    for (const a of overview.anomalies) {
      if (!Number.isFinite(a.modified_z) || Math.abs(a.modified_z) < threshold) continue;
      sourceAnomalyKeys.add(`${a.series_key}:${a.ts}`);
      alerts.push({
        id: `anomaly:${a.id}`,
        severity: severityFromSource(a.severity),
        source: 'anomaly',
        title: `PROCESSOR ANOMALY · ${a.series_key}`,
        detail: `${a.observed.toFixed(2)} observed · median ${a.baseline_median.toFixed(2)} · z=${a.modified_z.toFixed(
          2,
        )} (${a.direction}) · Δ ${Number.isFinite(a.delta_pct) ? a.delta_pct.toFixed(1) : '—'}%`,
        rule: `PROCESSOR DETECTION FILTERED · |z| ≥ ${threshold.toFixed(1)}`,
        ts: a.ts,
        series_key: a.series_key,
      });
    }
  }

  /* Client-side trailing-baseline comparison for every series */
  for (const series of overview.series) {
    if (series.points.length < ALERT_MIN_BASELINE + 1) continue;
    const sample = series.points.slice(-(ALERT_WINDOW + 1));
    const values = sample.map((p) => p.value);
    const baselineCount = values.length - 1;
    if (baselineCount < ALERT_MIN_BASELINE) continue;
    let z: number;
    try {
      z = baselineZ(values);
    } catch {
      z = NaN;
    }
    const stats = trailingBaseline(values);
    if (!Number.isFinite(z) || !Number.isFinite(stats.baseline_median) || !(stats.baseline_mad > 0)) {
      continue;
    }
    const observed = values[values.length - 1];
    const prevMedian = stats.baseline_median;
    const deltaPct = prevMedian === 0 ? NaN : ((observed - prevMedian) / Math.abs(prevMedian)) * 100;
    const ts = sample[sample.length - 1].ts;
    baselines.push({
      series_key: series.series_key,
      ts,
      observed,
      baseline_median: stats.baseline_median,
      baseline_mad: stats.baseline_mad,
      modified_z: z,
      delta_pct: deltaPct,
      baseline_count: baselineCount,
    });

    if (!rules.anomalyEnabled) continue;
    if (Math.abs(z) < threshold) continue;
    if (sourceAnomalyKeys.has(`${series.series_key}:${ts}`)) continue;
    const severity = severityFromZ(z);
    alerts.push({
      id: `local:${series.series_key}:${ts}`,
      severity,
      source: 'anomaly',
      title: `LOCAL BASELINE ANOMALY · ${series.series_key.split('.')[1]?.toUpperCase() ?? series.series_key}`,
      detail: `${observed.toFixed(2)} observed · trailing median ${stats.baseline_median.toFixed(
        2,
      )} · MAD ${stats.baseline_mad.toFixed(2)} · z=${z.toFixed(2)} · Δ ${
        Number.isFinite(deltaPct) ? deltaPct.toFixed(1) : '—'
      }%`,
      rule: `LOCAL MODIFIED-Z ENGINE · |z| ≥ ${threshold.toFixed(1)}`,
      ts,
      series_key: series.series_key,
    });
  }

  /* Source-reported outage alerts (not confirmed causes) */
  if (rules.outageEnabled) {
    for (const outage of overview.outages.slice(0, 12)) {
      const ts = Date.parse(outage.start_date);
      const cause = humanToken(outage.outage_cause) || 'cause not stated';
      const type = humanToken(outage.outage_type) || 'type not stated';
      const where = outage.locations.length ? outage.locations.join('/') : 'location not stated';
      const detailParts = [`${cause} · ${type}`, where];
      if (outage.scope) detailParts.push(outage.scope);
      const isIoda = outage.data_source === 'ioda';
      alerts.push({
        id: `outage:${outage.id}`,
        severity: 'watch',
        source: 'outage',
        title: isIoda ? `IODA OUTAGE SIGNAL · ${outage.event_type}` : `RADAR ANNOTATION · ${outage.event_type}`,
        detail: detailParts.join(' · '),
        rule: isIoda ? 'IODA OUTAGE WATCH' : 'CLOUDFLARE RADAR ANNOTATION WATCH',
        ts: Number.isFinite(ts) ? ts : now,
      });
    }
  }

  /* BGP events as published by the upstream source; no local verdicts */
  if (rules.bgpEnabled) {
    for (const event of overview.bgp_events.slice(0, 12)) {
      const summary = summarizeBgpEvent(event);
      const e = event as Record<string, unknown>;
      const confidence = toNumber(firstDefined(e, ['confidence_score', 'confidence']));
      const isHijack = summary.category === 'hijack';
      const severity: AlertItem['severity'] =
        isHijack && confidence !== null && confidence >= 8 ? 'critical' : isHijack ? 'elevated' : 'watch';
      const detail =
        summary.lines
          .slice(0, 3)
          .map((l) => `${l.label} ${l.value}`)
          .join(' · ') || 'no summary fields present';
      const ts = Date.parse(
        asText(firstDefined(e, ['detected_ts', 'min_ts', 'started_ts', 'start_time', 'time'])),
      );
      alerts.push({
        id: `bgp:${summary.category}:${asText(e.id ?? e.detected_ts ?? summary.title)}`,
        severity,
        source: 'bgp',
        title: `BGP ${summary.category.toUpperCase()}`,
        detail,
        rule: 'BGP EVENT WATCH',
        ts: Number.isFinite(ts) ? ts : now,
      });
    }
  }

  /* Freshness rule uses the configured threshold, not only data_state. */
  if (rules.staleEnabled && overview.feed.last_fetched_at !== null) {
    const ageMs = now - overview.feed.last_fetched_at;
    if (ageMs > rules.staleSeconds * 1000) {
      alerts.push({
        id: `stale:${overview.feed.last_fetched_at}`,
        severity: overview.data_state === 'stale' ? 'elevated' : 'watch',
        source: 'stale',
        title: 'FEED STALENESS',
        detail: `Last aggregate refresh was ${fmtDurationSeconds(Math.max(0, Math.floor(ageMs / 1000)))} ago (${fmtUtcDateShort(
          overview.feed.last_fetched_at,
        )}); configured limit ${fmtDurationSeconds(rules.staleSeconds)}.`,
        rule: `FEED STALENESS > ${rules.staleSeconds}s`,
        ts: overview.feed.last_fetched_at,
      });
    }
  }

  alerts.sort((a, b) => {
    const sa = SEVERITY_ORDER[a.severity] ?? 9;
    const sb = SEVERITY_ORDER[b.severity] ?? 9;
    return sa !== sb ? sa - sb : b.ts - a.ts;
  });

  return { alerts, baselines };
}

