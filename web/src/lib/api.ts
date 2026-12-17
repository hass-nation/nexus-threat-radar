// Gateway HTTP client. Only documented endpoints from docs/architecture.md §6.

import { normalizeOverview } from './format';
import type { GatewayMeta, Health, Overview, ReplayResponse } from './types';

export const API_BASE = (import.meta.env.VITE_GATEWAY_BASE || '/api/v1').replace(/\/+$/, '');

/**
 * Static demo mode (GitHub Pages): there is no gateway behind a static
 * site, so instead of polling a dead /api/v1 the client serves a frozen
 * snapshot captured from the labelled synthetic-fixture pipeline (see
 * docs/followups.md). Every row carries synthetic provenance and the UI
 * banners it as SYNTHETIC DEMO — it is never presented as live telemetry.
 * Enabled only by VITE_STATIC_DEMO=1 at build time (the Pages workflow).
 */
export const STATIC_DEMO = import.meta.env.VITE_STATIC_DEMO === '1';
const DEMO_SNAPSHOT_URL = `${import.meta.env.BASE_URL}data/demo-overview.json`;

function asRecord(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function shiftedEpoch(value: unknown, delta: number): unknown {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value + delta : value;
}

/**
 * Re-anchor a captured snapshot to page load: every epoch-ms field the UI
 * age-checks (generated_at, series points/fetched/observed, anomalies,
 * provenance) is shifted by the same delta, preserving intervals and
 * values. ISO-string dates (outages/BGP events) are annotations and are
 * left untouched. Pure: the input is deep-cloned, never mutated.
 */
export function shiftDemoTimestamps(raw: unknown, nowMs: number): unknown {
  if (raw === null || typeof raw !== 'object') return raw;
  const snapshot = JSON.parse(JSON.stringify(raw)) as Record<string, unknown>;
  const base = snapshot.generated_at;
  if (typeof base !== 'number' || !Number.isFinite(base) || base <= 0) return snapshot;
  const delta = nowMs - base;
  if (delta === 0) return snapshot;
  snapshot.generated_at = nowMs;
  const feed = asRecord(snapshot.feed);
  feed.last_fetched_at = shiftedEpoch(feed.last_fetched_at, delta);
  feed.latest_observation_at = shiftedEpoch(feed.latest_observation_at, delta);
  for (const item of Array.isArray(snapshot.series) ? snapshot.series : []) {
    const series = asRecord(item);
    series.observed_at = shiftedEpoch(series.observed_at, delta);
    series.fetched_at = shiftedEpoch(series.fetched_at, delta);
    series.last_updated = shiftedEpoch(series.last_updated, delta);
    for (const point of Array.isArray(series.points) ? series.points : []) {
      const p = asRecord(point);
      p.ts = shiftedEpoch(p.ts, delta);
    }
  }
  for (const item of Array.isArray(snapshot.anomalies) ? snapshot.anomalies : []) {
    const anomaly = asRecord(item);
    anomaly.ts = shiftedEpoch(anomaly.ts, delta);
    anomaly.detected_at = shiftedEpoch(anomaly.detected_at, delta);
  }
  for (const item of Array.isArray(snapshot.provenance) ? snapshot.provenance : []) {
    const provenance = asRecord(item);
    provenance.fetched_at = shiftedEpoch(provenance.fetched_at, delta);
    provenance.observed_at = shiftedEpoch(provenance.observed_at, delta);
  }
  return snapshot;
}

let demoRawPromise: Promise<unknown> | null = null;

async function loadDemoSnapshotRaw(): Promise<unknown> {
  if (!demoRawPromise) {
    demoRawPromise = (async () => {
      let response: Response;
      try {
        response = await fetch(DEMO_SNAPSHOT_URL, { cache: 'no-store' });
      } catch (error) {
        throw new ApiError(`static demo snapshot fetch failed: ${describeError(error)}`, 0);
      }
      if (!response.ok) {
        throw new ApiError(`static demo snapshot HTTP ${response.status} (${DEMO_SNAPSHOT_URL})`, response.status);
      }
      return (await response.json()) as unknown;
    })().catch((error: unknown) => {
      demoRawPromise = null;
      throw error;
    });
  }
  return demoRawPromise;
}

export class ApiError extends Error {
  status: number;
  constructor(message: string, status = 0) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
  }
}

function describeError(error: unknown): string {
  if (error instanceof DOMException && error.name === 'AbortError') return 'request timed out';
  if (error instanceof Error) return error.message;
  return String(error);
}

async function requestJson<T>(path: string, timeoutMs = 12_000): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let response: Response;
  try {
    response = await fetch(`${API_BASE}${path}`, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      cache: 'no-store',
      signal: controller.signal,
    });
  } catch (error) {
    throw new ApiError(`gateway unreachable: ${describeError(error)}`, 0);
  } finally {
    clearTimeout(timer);
  }

  const text = await response.text();
  if (!response.ok) {
    let message = text.slice(0, 240) || `HTTP ${response.status}`;
    try {
      const parsed = JSON.parse(text) as { error?: string; message?: string };
      if (parsed.error) message = parsed.error;
      else if (parsed.message) message = parsed.message;
    } catch {
      // Non-JSON error body (e.g. a static host's HTML 404 page on GitHub
      // Pages): summarise instead of dumping raw markup into the banner.
      if (/^\s*</.test(text)) {
        message =
          'gateway returned a non-JSON response — point VITE_GATEWAY_BASE at the Zig gateway (127.0.0.1:8080) for live data';
      }
    }
    throw new ApiError(`HTTP ${response.status}: ${message}`, response.status);
  }

  try {
    return JSON.parse(text) as T;
  } catch {
    throw new ApiError('gateway returned invalid JSON', response.status);
  }
}

export async function getOverview(): Promise<Overview> {
  if (STATIC_DEMO) {
    return normalizeOverview(shiftDemoTimestamps(await loadDemoSnapshotRaw(), Date.now()));
  }
  return normalizeOverview(await requestJson<unknown>('/overview'));
}

export async function getHealth(): Promise<Health> {
  if (STATIC_DEMO) {
    return {
      status: 'ok',
      service: 'nexus-gateway (static demo)',
      version: '0.1.0',
      schema_version: 1,
      now_ms: Date.now(),
      dependencies: { clickhouse: 'unconfigured', nats: 'unconfigured' },
      cache: { entries: 0, hits: 0, misses: 0 },
    };
  }
  return requestJson<Health>('/health', 5000);
}

export async function getMeta(): Promise<GatewayMeta> {
  if (STATIC_DEMO) {
    return {
      service: 'nexus-gateway (static demo)',
      version: '0.1.0',
      schema_version: 1,
      protocol_version: 1,
      now_ms: Date.now(),
      data_source: {
        name: 'synthetic_test_fixture',
        documentation: 'https://github.com/hass-nation/nexus-threat-radar/blob/main/docs/data-provenance.md',
        notice: 'SYNTHETIC DEMO SNAPSHOT — NOT LIVE TELEMETRY. Captured from the labelled fixture pipeline; no gateway runs on this static site.',
      },
      endpoints: [],
      transport: 'static_snapshot',
    };
  }
  return requestJson<GatewayMeta>('/meta', 5000);
}

export async function getReplay(from: number, to: number, limit = 500): Promise<ReplayResponse> {
  if (STATIC_DEMO) {
    // A frozen snapshot has no stored history to replay; the panel says so.
    void limit;
    return { from, to, count: 0, rows: [] };
  }
  const params = new URLSearchParams({
    from: String(Math.trunc(from)),
    to: String(Math.trunc(to)),
    limit: String(Math.trunc(limit)),
  });
  const raw = await requestJson<ReplayResponse>(`/replay?${params.toString()}`, 15_000);
  const rows = Array.isArray(raw.rows) ? raw.rows : [];
  const prepared = rows
    .map((row) => ({
      kind: String(row?.kind ?? ''),
      scope: String(row?.scope ?? ''),
      observed_at: Number(row?.observed_at),
      fetched_at: Number(row?.fetched_at),
      payload: row?.payload,
    }))
    .filter((row) => row.kind && Number.isFinite(row.fetched_at))
    .sort((a, b) => a.fetched_at - b.fetched_at);
  return {
    from: Number.isFinite(Number(raw.from)) ? Number(raw.from) : from,
    to: Number.isFinite(Number(raw.to)) ? Number(raw.to) : to,
    count: Number.isFinite(Number(raw.count)) ? Number(raw.count) : prepared.length,
    rows: prepared as ReplayResponse['rows'],
  };
}
