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

  /* Source-reported outage annotations (not confirmed causes) */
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

  /* BGP hijack/leak events as published by Cloudflare; no local verdicts */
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

