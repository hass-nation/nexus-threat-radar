// Pure formatting, normalization and generic BGP-summary helpers.

import {
  AGGREGATE_NOTICE,
  type Anomaly,
  type BgpEvent,
  type DataState,
  type FeedInfo,
  type Flow,
  type GeoDensity,
  type Outage,
  type Overview,
  type Provenance,
  type SeriesSnapshot,
  type TimePoint,
} from './types';

const UTC_MONTHS = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];
const UTC_MONTHS_LONG = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
];

function pad(value: number, width = 2): string {
  return String(Math.trunc(Math.abs(value))).padStart(width, '0');
}

export function isValidTimestamp(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0;
}

/** `YYYY-MM-DD HH:MM:SS UTC` */
export function fmtUtcClock(ms: number): string {
  if (!Number.isFinite(ms)) return '—';
  const d = new Date(ms);
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ${pad(d.getUTCHours())}:${pad(
    d.getUTCMinutes(),
  )}:${pad(d.getUTCSeconds())} UTC`;
}

/** `YYYY-MM-DD HH:MM:SSZ` */
export function fmtUtcDateTime(ms: number): string {
  if (!Number.isFinite(ms)) return '—';
  const d = new Date(ms);
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}T${pad(d.getUTCHours())}:${pad(
    d.getUTCMinutes(),
  )}:${pad(d.getUTCSeconds())}Z`;
}

/** `17 DEC` in UTC. */
export function fmtUtcDayMonth(ms: number): string {
  if (!Number.isFinite(ms)) return '—';
  const d = new Date(ms);
  return `${pad(d.getUTCDate())} ${UTC_MONTHS[d.getUTCMonth()]}`;
}

/** `17 DEC 2026` in UTC. */
export function fmtUtcDateShort(ms: number): string {
  if (!Number.isFinite(ms)) return '—';
  const d = new Date(ms);
  return `${pad(d.getUTCDate())} ${UTC_MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
}

/** `HH:MM` in UTC. */
export function fmtUtcHourMinute(ms: number): string {
  if (!Number.isFinite(ms)) return '—';
  const d = new Date(ms);
  return `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`;
}

/** `17 DEC 13:32 UTC` */
export function fmtUtcCompact(ms: number): string {
  if (!Number.isFinite(ms)) return '—';
  const d = new Date(ms);
  return `${pad(d.getUTCDate())} ${UTC_MONTHS[d.getUTCMonth()]} ${pad(d.getUTCHours())}:${pad(
    d.getUTCMinutes(),
  )} UTC`;
}

/** `17 December 2026, 13:32:05 UTC` — used in tooltips. */
export function fmtUtcLong(ms: number): string {
  if (!Number.isFinite(ms)) return '—';
  const d = new Date(ms);
  return `${d.getUTCDate()} ${UTC_MONTHS_LONG[d.getUTCMonth()]} ${d.getUTCFullYear()}, ${pad(d.getUTCHours())}:${pad(
    d.getUTCMinutes(),
  )}:${pad(d.getUTCSeconds())} UTC`;
}

/** Age marker such as `T-42s`, `T-3m`, `T-2h 05m`, `T-4d 02h`. */
export function fmtAge(ts: number | null | undefined, now: number): string {
  if (!isValidTimestamp(ts) || !Number.isFinite(now)) return 'T-—';
  let delta = Math.floor((now - ts) / 1000);
  const sign = delta < 0 ? '+' : '-';
  delta = Math.abs(delta);
  if (delta < 60) return `T${sign}${delta}s`;
  if (delta < 3600) return `T${sign}${Math.floor(delta / 60)}m`;
  if (delta < 86400) {
    const h = Math.floor(delta / 3600);
    const m = Math.floor((delta % 3600) / 60);
    return `T${sign}${h}h ${pad(m)}m`;
  }
  const d = Math.floor(delta / 86400);
  const h = Math.floor((delta % 86400) / 3600);
  return `T${sign}${d}d ${pad(h)}h`;
}

/** `45 seconds`, `12m`, `2h 10m`, `1d 4h`. */
export function fmtDurationSeconds(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '—';
  const s = Math.floor(seconds);
  if (s < 60) return `${s}s`;
  if (s < 3600) {
    const m = Math.floor(s / 60);
    const rem = s % 60;
    return rem ? `${m}m ${rem}s` : `${m}m`;
  }
  if (s < 86400) {
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    return m ? `${h}h ${m}m` : `${h}h`;
  }
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  return h ? `${d}d ${h}h` : `${d}d`;
}

/** Parse an ISO timestamp (or numeric ms) into epoch ms; NaN when invalid. */
export function parseTimeMs(value: unknown): number {
  if (typeof value === 'number') return Number.isFinite(value) ? value : NaN;
  if (typeof value === 'string' && value.trim()) {
    const parsed = Date.parse(value);
    if (Number.isFinite(parsed)) return parsed;
    const numeric = Number(value);
    if (Number.isFinite(numeric)) return numeric;
  }
  return NaN;
}

export function fmtRelativeTime(value: unknown, now = Date.now()): string {
  const ms = parseTimeMs(value);
  if (!Number.isFinite(ms)) return 'time unknown';
  const delta = Math.floor((now - ms) / 1000);
  if (delta < 0) return `in ${fmtDurationSeconds(-delta)}`;
  if (delta < 5) return 'just now';
  return `${fmtDurationSeconds(delta)} ago`;
}

export function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, value));
}

export function formatNumber(value: number, maximumFractionDigits = 2): string {
  if (!Number.isFinite(value)) return '—';
  return value.toLocaleString('en-US', {
    maximumFractionDigits,
    minimumFractionDigits: 0,
  });
}

function isByteUnit(unit: string): boolean {
  const u = unit.trim().toLowerCase();
  return u === 'bytes' || u === 'byte' || u === 'b' || u === 'octets';
}

function isPercentUnit(unit: string): boolean {
  const u = unit.trim().toLowerCase();
  return u === '%' || u === 'percent' || u === 'percentage' || u === 'pct';
}

const IEC_UNITS = ['B', 'KiB', 'MiB', 'GiB', 'TiB', 'PiB', 'EiB'];
const SI_UNITS = ['', 'K', 'M', 'B', 'T', 'P', 'E'];

export function formatBytes(value: number, digits = 2): string {
  if (!Number.isFinite(value)) return '—';
  const sign = value < 0 ? '-' : '';
  let n = Math.abs(value);
  let unit = 0;
  while (n >= 1024 && unit < IEC_UNITS.length - 1) {
    n /= 1024;
    unit += 1;
  }
  if (unit === 0) return `${sign}${formatNumber(Math.round(n))} B`;
  return `${sign}${formatNumber(n, digits)} ${IEC_UNITS[unit]}`;
}

export function formatCompact(value: number, digits = 2): string {
  if (!Number.isFinite(value)) return '—';
  const sign = value < 0 ? '-' : '';
  let n = Math.abs(value);
  let unit = 0;
  while (n >= 1000 && unit < SI_UNITS.length - 1) {
    n /= 1000;
    unit += 1;
  }
  if (unit === 0) {
    const rounded = Math.abs(n - Math.round(n)) < 1e-9 ? Math.round(n) : Number(n.toFixed(digits));
    return `${sign}${formatNumber(rounded, digits)}`;
  }
  return `${sign}${formatNumber(n, digits)}${SI_UNITS[unit]}`;
}

/** Format a measurement with the unit returned by Cloudflare (or the contract). */
export function formatValue(value: number, unit: string, digits = 2): string {
  if (!Number.isFinite(value)) return '—';
  const u = (unit ?? '').trim();
  if (isByteUnit(u)) return formatBytes(value, digits);
  if (isPercentUnit(u)) return `${formatNumber(value, digits)}%`;
  const compact = formatCompact(value, digits);
  if (!u || u === '*') return compact;
  return `${compact} ${u}`;
}

/** Short labels for chart axes; e.g. `1.2GiB`, `350K`, `12%`. */
export function formatAxisValue(value: number, unit: string): string {
  if (!Number.isFinite(value)) return '';
  const u = (unit ?? '').trim();
  if (isByteUnit(u)) {
    return formatBytes(value, 1).replace(' ', '');
  }
  if (isPercentUnit(u)) return `${formatNumber(value, value >= 100 ? 0 : 1)}%`;
  return formatCompact(value, 1);
}

/** Raw unit for display next to a value; empty for percent signs already shown. */
export function displayUnit(unit: string): string {
  const u = (unit ?? '').trim();
  if (!u || u === '*' || isPercentUnit(u)) return '';
  return u;
}

export interface DeltaInfo {
  text: string;
  direction: 'up' | 'down' | 'flat' | 'none';
}

/** Percent change from previous to current relative to |previous|. */
export function computeDeltaPct(current: number, previous: number): number | null {
  if (!Number.isFinite(current) || !Number.isFinite(previous)) return null;
  if (previous === 0) return current === 0 ? 0 : null;
  return ((current - previous) / Math.abs(previous)) * 100;
}

export function formatDeltaPct(current: number, previous: number): DeltaInfo {
  const pct = computeDeltaPct(current, previous);
  if (pct === null) return { text: 'Δ —', direction: 'none' };
  const rounded = Math.abs(pct) < 0.005 ? 0 : pct;
  const direction: DeltaInfo['direction'] =
    Math.abs(rounded) < 0.05 ? 'flat' : rounded > 0 ? 'up' : 'down';
  const sign = rounded > 0 ? '+' : rounded < 0 ? '−' : '±';
  return { text: `Δ ${sign}${formatNumber(Math.abs(rounded), 2)}%`, direction };
}

export function shortHash(value: string | null | undefined, length = 10): string {
  if (!value) return '—';
  if (value.length <= length) return value;
  return value.slice(0, length);
}

/** `POWER_OUTAGE` -> `Power Outage`; `hijack` -> `Hijack`. */
export function humanToken(value: unknown): string {
  if (value === null || value === undefined) return '';
  return String(value)
    .replace(/[_-]+/g, ' ')
    .toLowerCase()
    .replace(/\b[a-z]/g, (c) => c.toUpperCase());
}

export function isHttpUrl(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  try {
    const url = new URL(value);
    return url.protocol === 'http:' || url.protocol === 'https:';
  } catch {
    return false;
  }
}

/* ------------------------------------------------------------------------ */
/* Normalization at the API boundary                                         */
/* ------------------------------------------------------------------------ */

function asRecord(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function asNumber(value: unknown, fallback = 0): number {
  const n = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function asNullableNumber(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null;
  const n = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(n) ? n : null;
}

function asString(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : typeof value === 'number' ? String(value) : fallback;
}

function asNullableString(value: unknown): string | null {
  return typeof value === 'string' ? value : typeof value === 'number' ? String(value) : null;
}

/** Keep only http(s) URLs at the boundary, so no rendered href (or DuckDB
 * table / copied JSON downstream) can carry a `javascript:` style scheme
 * from a poisoned feed. Render sites re-check with isHttpUrl regardless. */
function asHttpUrl(value: unknown): string | null {
  const text = asNullableString(value);
  return text !== null && isHttpUrl(text) ? text : null;
}

function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

const DATA_STATES: DataState[] = ['live', 'stale', 'empty', 'unavailable'];

function normalizePoints(value: unknown): TimePoint[] {
  return asArray(value)
    .map((item) => {
      const p = asRecord(item);
      return { ts: asNumber(p.ts, NaN), value: asNumber(p.value, NaN) };
    })
    .filter((p) => Number.isFinite(p.ts) && Number.isFinite(p.value))
    .sort((a, b) => a.ts - b.ts);
}

function normalizeSeries(value: unknown): SeriesSnapshot | null {
  const s = asRecord(value);
  const seriesKey = asString(s.series_key);
  if (!seriesKey) return null;
  const points = normalizePoints(s.points);
  const observed = asNumber(s.observed_at, points.length ? points[points.length - 1].ts : 0);
  const fetched = asNumber(s.fetched_at, observed);
  return {
    series_key: seriesKey,
    kind: asString(s.kind),
    label: asString(s.label, seriesKey),
    layer: asString(s.layer),
    unit: asString(s.unit),
    agg_interval: asString(s.agg_interval),
    normalization: asString(s.normalization),
    points,
    observed_at: observed,
    fetched_at: fetched,
    last_updated: asNumber(s.last_updated, 0),
    source: asString(s.source, 'public_live_feeds'),
    source_url: asHttpUrl(s.source_url) ?? '',
    confidence: asNumber(s.confidence, 0),
    date_start: asString(s.date_start),
    date_end: asString(s.date_end),
    notice: typeof s.notice === 'string' ? s.notice : undefined,
  };
}

function normalizeGeo(value: unknown): GeoDensity | null {
  const g = asRecord(value);
  const cc = asString(g.cc).toUpperCase();
  const lat = asNumber(g.lat, NaN);
  const lon = asNumber(g.lon, NaN);
  if (cc.length !== 2 || !Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  if (lat < -90 || lat > 90 || lon < -180 || lon > 180) return null;
  return {
    cc,
    name: asString(g.name, cc),
    layer: asString(g.layer).toUpperCase(),
    direction: asString(g.direction).toLowerCase(),
    value: asNumber(g.value, 0),
    unit: asString(g.unit, '%'),
    lat,
    lon,
    h3_r2: asString(g.h3_r2),
    h3_r3: asString(g.h3_r3),
    h3_r4: asString(g.h3_r4),
  };
}

function normalizeFlow(value: unknown): Flow | null {
  const f = asRecord(value);
  const originCc = asString(f.origin_cc).toUpperCase();
  const targetCc = asString(f.target_cc).toUpperCase();
  const coords = [
    asNumber(f.origin_lat, NaN),
    asNumber(f.origin_lon, NaN),
    asNumber(f.target_lat, NaN),
    asNumber(f.target_lon, NaN),
  ];
  if (!originCc || !targetCc || coords.some((c) => !Number.isFinite(c))) return null;
  return {
    layer: asString(f.layer, 'L7'),
    origin_cc: originCc,
    origin_name: asString(f.origin_name, originCc),
    target_cc: targetCc,
    target_name: asString(f.target_name, targetCc),
    value: asNumber(f.value, 0),
    unit: asString(f.unit, '%'),
    origin_lat: coords[0],
    origin_lon: coords[1],
    target_lat: coords[2],
    target_lon: coords[3],
  };
}

function normalizeOutage(value: unknown): Outage | null {
  const o = asRecord(value);
  if (o.id === null || o.id === undefined) return null;
  return {
    id: asString(o.id),
    event_type: asString(o.event_type, 'ANNOTATION'),
    scope: asNullableString(o.scope),
    description: asNullableString(o.description),
    locations: asArray(o.locations).map((x) => asString(x)).filter(Boolean),
    asns: asArray(o.asns)
      .map((x) => (typeof x === 'number' ? x : Number(x)))
      .filter((x) => Number.isFinite(x)),
    start_date: asString(o.start_date),
    end_date: asNullableString(o.end_date),
    outage_cause: asNullableString(o.outage_cause),
    outage_type: asNullableString(o.outage_type),
    data_source: asString(o.data_source, 'ALL'),
    linked_url: asHttpUrl(o.linked_url),
  };
}

function normalizeAnomaly(value: unknown): Anomaly | null {
  const a = asRecord(value);
  if (!a.id && !a.series_key) return null;
  return {
    id: asString(a.id, `${asString(a.series_key)}:${asNumber(a.ts)}`),
    series_key: asString(a.series_key),
    ts: asNumber(a.ts, 0),
    observed: asNumber(a.observed, NaN),
    baseline_median: asNumber(a.baseline_median, NaN),
    baseline_mad: asNumber(a.baseline_mad, NaN),
    modified_z: asNumber(a.modified_z, NaN),
    delta_pct: asNumber(a.delta_pct, NaN),
    severity: asString(a.severity, 'watch'),
    direction: asString(a.direction, 'above'),
    method: asString(a.method, 'modified_z_score_mad'),
    window_size: asNumber(a.window_size, 0),
    detected_at: asNumber(a.detected_at, 0),
  };
}

function normalizeProvenance(value: unknown): Provenance | null {
  const p = asRecord(value);
  const kind = asString(p.kind);
  if (!kind) return null;
  return {
    kind,
    series_key: p.series_key === undefined ? undefined : asString(p.series_key),
    source: asString(p.source, 'public_live_feeds'),
    source_url: asHttpUrl(p.source_url),
    fetched_at: asNullableNumber(p.fetched_at),
    observed_at: asNullableNumber(p.observed_at),
    confidence: asNullableNumber(p.confidence),
    age_ms: asNullableNumber(p.age_ms),
    stale: typeof p.stale === 'boolean' ? p.stale : undefined,
  };
}

function normalizeFeed(value: unknown): FeedInfo {
  const f = asRecord(value);
  return {
    last_fetched_at: asNullableNumber(f.last_fetched_at),
    latest_observation_at: asNullableNumber(f.latest_observation_at),
    schema_version: asNumber(f.schema_version, 1),
    source: asString(f.source, 'public_live_feeds'),
    stale_after_ms: asNumber(f.stale_after_ms, 3_600_000),
  };
}

/**
 * Runtime-boundary normalizer. Keeps documented fields, drops rows that cannot
 * be placed truthfully (missing coordinates / identity), and never invents
 * telemetry. This protects the UI from partial gateway payloads.
 */
export function normalizeOverview(raw: unknown): Overview {
  const o = asRecord(raw);
  const state = DATA_STATES.includes(o.data_state as DataState) ? (o.data_state as DataState) : 'unavailable';
  const anomaliesRaw = Array.isArray(o.anomalies) ? o.anomalies : [];
  const dedupedAnomalies = new Map<string, Anomaly>();
  for (const item of anomaliesRaw) {
    const a = normalizeAnomaly(item);
    if (a) dedupedAnomalies.set(a.id, a);
  }
  return {
    generated_at: asNumber(o.generated_at, Date.now()),
    data_state: state,
    notice: asString(o.notice, AGGREGATE_NOTICE),
    feed: normalizeFeed(o.feed),
    series: asArray(o.series)
      .map(normalizeSeries)
      .filter((s): s is SeriesSnapshot => s !== null),
    geo: asArray(o.geo)
      .map(normalizeGeo)
      .filter((g): g is GeoDensity => g !== null),
    flows: asArray(o.flows)
      .map(normalizeFlow)
      .filter((f): f is Flow => f !== null),
    outages: asArray(o.outages)
      .map(normalizeOutage)
      .filter((ou): ou is Outage => ou !== null),
    bgp_events: asArray(o.bgp_events).filter(
      (e): e is BgpEvent => e !== null && typeof e === 'object' && !Array.isArray(e),
    ),
    anomalies: [...dedupedAnomalies.values()],
    provenance: asArray(o.provenance)
      .map(normalizeProvenance)
      .filter((p): p is Provenance => p !== null),
  };
}

/* ------------------------------------------------------------------------ */
/* Generic BGP event summary (no invented fields)                            */
/* ------------------------------------------------------------------------ */

export interface BgpSummary {
  category: string;
  title: string;
  lines: Array<{ label: string; value: string }>;
}

function valueToText(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (Array.isArray(value)) {
    return value
      .slice(0, 4)
      .map((v) => valueToText(v))
      .filter(Boolean)
      .join(', ');
  }
  if (typeof value === 'object') {
    try {
      return JSON.stringify(value);
    } catch {
      return String(value);
    }
  }
  return String(value);
}

/**
 * Renders only fields that are actually present on the Cloudflare event.
 * Both hijack and leak endpoints use different names, so look for each
 * documented variant and otherwise fall back to a compact key listing.
 */
export function summarizeBgpEvent(event: BgpEvent): BgpSummary {
  const e = event as Record<string, unknown>;
  const category = asString(e.event_category, 'bgp event');
  const id = valueToText(e.id ?? e.event_id ?? e.detected_ts ?? e.min_ts);
  const lines: Array<{ label: string; value: string }> = [];

  const asnParts: string[] = [];
  if (e.hijacker_asn !== undefined) asnParts.push(`hijacker AS${valueToText(e.hijacker_asn)}`);
  if (e.victim_asns !== undefined) asnParts.push(`victim AS${valueToText(e.victim_asns)}`);
  if (e.leak_asn !== undefined) asnParts.push(`leak AS${valueToText(e.leak_asn)}`);
  if (e.leak_seg !== undefined) asnParts.push(`segment ${valueToText(e.leak_seg)}`);
  if (e.asn !== undefined) asnParts.push(`AS${valueToText(e.asn)}`);
  if (asnParts.length) lines.push({ label: 'ASN', value: asnParts.join(' · ') });

  const prefixes =
    e.prefixes !== undefined
      ? valueToText(e.prefixes)
      : e.prefix !== undefined
        ? valueToText(e.prefix)
        : e.prefix_count !== undefined
          ? `${valueToText(e.prefix_count)} prefix(es)`
          : '';
  if (prefixes) lines.push({ label: 'PREFIX', value: prefixes });

  const confidence = e.confidence_score ?? e.confidence;
  if (confidence !== undefined) lines.push({ label: 'CONFIDENCE', value: valueToText(confidence) });

  const started = e.detected_ts ?? e.min_ts ?? e.started_ts ?? e.time;
  if (started !== undefined) lines.push({ label: 'DETECTED', value: valueToText(started) });
  if (e.max_ts !== undefined && e.max_ts !== started) {
    lines.push({ label: 'LATEST', value: valueToText(e.max_ts) });
  }
  if (e.finished !== undefined) lines.push({ label: 'FINISHED', value: String(e.finished) });

  if (lines.length === 0) {
    for (const [key, value] of Object.entries(e).slice(0, 6)) {
      const text = valueToText(value);
      if (text) lines.push({ label: key.replace(/[_-]+/g, ' ').toUpperCase(), value: text.slice(0, 80) });
    }
  }

  return {
    category,
    title: `${category.toUpperCase()}${id ? ` · ${id}` : ''}`,
    lines,
  };
}
