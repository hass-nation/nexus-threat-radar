// Daily history layer read from the static file written by the snapshot job.
//
// `.github/workflows/market-snapshot.yml` appends one record per UTC day to
// `web/data/history.json` (real counts and dated quotes only). The browser
// only reads that file: a missing or invalid file is reported, never filled.

import { assessFreshness, type Freshness, type MarketSourceResult } from './marketLive';

export const HISTORY_SCHEMA_VERSION = 1;
export const HISTORY_URL = `${import.meta.env.BASE_URL}data/history.json`;
export const HISTORY_PROVENANCE_URL =
  'https://github.com/hass-nation/nexus-threat-radar/blob/main/web/data/history.json';
export const MAX_HISTORY_DAYS = 30;
/** The job runs every 30 minutes; allow a missed day plus delay before STALE. */
export const HISTORY_STALE_AFTER_MS = 48 * 3_600_000;
export const HISTORY_NOTICE =
  'One record per UTC day written by the scheduled snapshot job from the real snapshot counts and dated quotes. Counts are raw; no values are estimated.';

export interface HistoryDay {
  /** UTC date, `YYYY-MM-DD`. */
  date: string;
  fetched_at: number | null;
  news_count: number;
  local_news_count: number;
  local_countries: number;
  sources_ok: number;
  sources_total: number;
  /** Dated quote values keyed by symbol (BRENT, WTI, US10Y, US2Y, VIX). */
  quotes: Record<string, number>;
}

export interface MarketHistory {
  schema_version: number;
  updated_at: number | null;
  notice: string;
  days: HistoryDay[];
}

export type HistoryTrendKey =
  | 'news_count'
  | 'local_news_count'
  | 'local_countries'
  | 'sources_ok'
  | 'BRENT'
  | 'WTI'
  | 'US10Y'
  | 'US2Y'
  | 'VIX';

export interface HistoryPoint {
  date: string;
  value: number;
}

export interface HistoryTrend {
  key: HistoryTrendKey;
  window: number;
  points: HistoryPoint[];
  latest: number | null;
  /** Percent change from the oldest point in the window to the latest. */
  change_pct: number | null;
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function asRecord(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function finite(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function count(value: unknown): number {
  const n = finite(value);
  return n !== null && n >= 0 ? Math.trunc(n) : 0;
}

function positive(value: unknown): number | null {
  const n = finite(value);
  return n !== null && n > 0 ? n : null;
}

/** Validate one history day; returns null when the date or counts are unusable. */
export function normalizeHistoryDay(raw: unknown): HistoryDay | null {
  const rec = asRecord(raw);
  const date = typeof rec.date === 'string' ? rec.date.trim() : '';
  if (!DATE_RE.test(date)) return null;
  const quotes: Record<string, number> = {};
  for (const [symbol, value] of Object.entries(asRecord(rec.quotes))) {
    const v = finite(value);
    const key = symbol.trim().toUpperCase();
    if (/^[A-Z0-9]{2,12}$/.test(key) && v !== null) quotes[key] = v;
  }
  return {
    date,
    fetched_at: positive(rec.fetched_at),
    news_count: count(rec.news_count),
    local_news_count: count(rec.local_news_count),
    local_countries: count(rec.local_countries),
    sources_ok: count(rec.sources_ok),
    sources_total: count(rec.sources_total),
    quotes,
  };
}

/** Normalize the static history file at the boundary; null when unsupported. */
export function normalizeHistory(raw: unknown): MarketHistory | null {
  const rec = asRecord(raw);
  if (rec.schema_version !== HISTORY_SCHEMA_VERSION) return null;
  const byDate = new Map<string, HistoryDay>();
  if (Array.isArray(rec.days)) {
    for (const entry of rec.days) {
      const day = normalizeHistoryDay(entry);
      if (day) byDate.set(day.date, day);
    }
  }
  const days = [...byDate.values()].sort((a, b) => a.date.localeCompare(b.date)).slice(-MAX_HISTORY_DAYS);
  return {
    schema_version: HISTORY_SCHEMA_VERSION,
    updated_at: positive(rec.updated_at),
    notice: typeof rec.notice === 'string' && rec.notice.trim() ? rec.notice.trim() : HISTORY_NOTICE,
    days,
  };
}

/** The most recent `window` days (7 or 30), oldest first. */
export function historyWindow(days: readonly HistoryDay[], window: number): HistoryDay[] {
  const size = Math.max(1, Math.trunc(window));
  return days.slice(-size);
}

/** Read one trend value from a day; null when that day has no such value. */
export function historyValue(day: HistoryDay, key: HistoryTrendKey): number | null {
  switch (key) {
    case 'news_count':
      return day.news_count;
    case 'local_news_count':
      return day.local_news_count;
    case 'local_countries':
      return day.local_countries;
    case 'sources_ok':
      return day.sources_total > 0 ? day.sources_ok : null;
    default: {
      const value = day.quotes[key];
      return typeof value === 'number' && Number.isFinite(value) ? value : null;
    }
  }
}

/** Build one 7- or 30-day trend series; missing days are skipped, never filled. */
export function historyTrend(days: readonly HistoryDay[], key: HistoryTrendKey, window = 7): HistoryTrend {
  const points: HistoryPoint[] = [];
  for (const day of historyWindow(days, window)) {
    const value = historyValue(day, key);
    if (value !== null) points.push({ date: day.date, value });
  }
  const first = points.length > 0 ? points[0].value : null;
  const latest = points.length > 0 ? points[points.length - 1].value : null;
  let changePct: number | null = null;
  if (first !== null && latest !== null && first !== 0 && points.length > 1) {
    changePct = ((latest - first) / Math.abs(first)) * 100;
  }
  return { key, window: Math.max(1, Math.trunc(window)), points, latest, change_pct: changePct };
}

/**
 * SVG path for a sparkline inside a `width` × `height` box. Returns '' when
 * there are no points. A single point is drawn as a short flat line.
 */
export function sparklinePath(points: ReadonlyArray<{ value: number }>, width: number, height: number): string {
  if (points.length === 0 || !(width > 0) || !(height > 0)) return '';
  const values = points.map((point) => point.value).filter(Number.isFinite);
  if (values.length === 0) return '';
  const pad = 1;
  const min = Math.min(...values);
  const max = Math.max(...values);
  const span = max - min;
  const x = (index: number) =>
    values.length === 1 ? width / 2 : pad + (index / (values.length - 1)) * (width - pad * 2);
  const y = (value: number) => (span === 0 ? height / 2 : pad + (1 - (value - min) / span) * (height - pad * 2));
  if (values.length === 1) return `M${pad.toFixed(1)} ${y(values[0]).toFixed(1)}L${(width - pad).toFixed(1)} ${y(values[0]).toFixed(1)}`;
  return values
    .map((value, index) => `${index === 0 ? 'M' : 'L'}${x(index).toFixed(1)} ${y(value).toFixed(1)}`)
    .join('');
}

export async function loadMarketHistory(nowMs = Date.now()): Promise<MarketSourceResult<MarketHistory>> {
  const source = 'history';
  const sourceName = 'Scheduled daily history (GitHub Actions)';
  const base = {
    source,
    source_name: sourceName,
    source_url: HISTORY_PROVENANCE_URL,
  } as const;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10_000);
  try {
    let response: Response;
    try {
      response = await fetch(HISTORY_URL, {
        method: 'GET',
        headers: { Accept: 'application/json' },
        cache: 'no-store',
        signal: controller.signal,
      });
    } catch (error) {
      throw new Error(`fetch failed: ${error instanceof Error ? error.message : String(error)} (${HISTORY_URL})`);
    }
    if (response.status === 404) {
      return {
        status: 'missing',
        data: null,
        error: 'history file is not published yet',
        ...base,
        fetched_at: null,
        observed_at: null,
        freshness: assessFreshness(null, nowMs, HISTORY_STALE_AFTER_MS),
      };
    }
    if (!response.ok) throw new Error(`HTTP ${response.status} (${HISTORY_URL})`);
    let raw: unknown;
    try {
      raw = (await response.json()) as unknown;
    } catch {
      throw new Error(`invalid JSON response (${HISTORY_URL})`);
    }
    const history = normalizeHistory(raw);
    if (!history) throw new Error('unsupported or invalid history file');
    const observedAt = history.updated_at;
    const freshness: Freshness = assessFreshness(observedAt, nowMs, HISTORY_STALE_AFTER_MS);
    if (history.days.length === 0) freshness.state = 'empty';
    return {
      status: 'ok',
      data: history,
      error: null,
      ...base,
      fetched_at: nowMs,
      observed_at: observedAt,
      freshness,
    };
  } catch (error) {
    return {
      status: 'error',
      data: null,
      error: error instanceof Error ? error.message : String(error),
      ...base,
      fetched_at: null,
      observed_at: null,
      freshness: assessFreshness(null, 0, HISTORY_STALE_AFTER_MS),
    };
  } finally {
    clearTimeout(timer);
  }
}
