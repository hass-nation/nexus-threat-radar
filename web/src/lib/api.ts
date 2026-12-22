// Gateway HTTP client. Only documented endpoints from docs/architecture.md §6.

import { normalizeOverview } from './format';
import type {
  BgpEvent,
  GatewayMeta,
  GeoDensity,
  Health,
  Outage,
  Overview,
  ReplayResponse,
  SeriesSnapshot,
} from './types';

export const API_BASE = (import.meta.env.VITE_GATEWAY_BASE || '/api/v1').replace(/\/+$/, '');

/**
 * Static demo mode (GitHub Pages): there is no gateway behind a static
 * site, so instead of polling a dead /api/v1 the client serves a frozen
 * snapshot captured from the labelled synthetic-fixture pipeline (see
 * docs/followups.md). Every row carries synthetic provenance and the UI
 * banners it as SYNTHETIC DEMO — it is never presented as live telemetry.
 * Enabled only by VITE_STATIC_DEMO=1 at build time (local demo builds;
 * the Pages workflow uses LIVE_PUBLIC instead — see below).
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

/* ------------------------------------------------------------------------ */
/* Live public-API mode (GitHub Pages; VITE_LIVE_PUBLIC=1)                   */
/*                                                                            */
/* No gateway can run behind a static site, and baking a Cloudflare Radar  */
/* token into a public JS bundle would leak it to every visitor. Instead   */
/* the browser fetches genuinely live, keyless public feeds directly:      */
/*   - IODA (Georgia Tech): /v2/outages/events + /v2/signals/raw (bgp)      */
/*   - RIPE RIS Live: wss://ris-live.ripe.net/v1/ws/ BGP UPDATE stream      */
/* Rows are mapped into the Overview shape and labelled with their real     */
/* source (provenance); copy throughout the UI switches to LIVE PUBLIC      */
/* wording in this mode. Nothing here is Cloudflare Radar telemetry.       */
/* ------------------------------------------------------------------------ */

export const LIVE_PUBLIC = import.meta.env.VITE_LIVE_PUBLIC === '1';

const IODA_BASE = 'https://api.ioda.inetintel.cc.gatech.edu/v2';
const IODA_DOCS_URL = 'https://api.ioda.inetintel.cc.gatech.edu/v2/docs';
const LIVE_NOTICE =
  'LIVE PUBLIC-API DATA — IODA outage signals (Georgia Tech) and RIPE RIS Live BGP announcements. Not Cloudflare Radar telemetry.';
export const LIVE_SERIES_COUNTRIES = [
  { cc: 'US', name: 'United States' },
  { cc: 'DE', name: 'Germany' },
  { cc: 'JP', name: 'Japan' },
  { cc: 'FR', name: 'France' },
  { cc: 'GB', name: 'United Kingdom' },
  { cc: 'IN', name: 'India' },
  { cc: 'BR', name: 'Brazil' },
  { cc: 'AU', name: 'Australia' },
] as const;
const LIVE_CACHE_MS = 60_000;

interface CentroidLite {
  name: string;
  lat: number;
  lon: number;
}

function numberOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function stringOrEmpty(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

/** Map one IODA signals/raw response (bgp, one country) to a chart series. */
export function mapIodaSignalSeries(
  raw: unknown,
  cc: string,
  name: string,
  nowMs: number,
): SeriesSnapshot | null {
  const groups = asRecord(raw).data;
  if (!Array.isArray(groups)) return null;
  let found: Record<string, unknown> | null = null;
  for (const group of groups) {
    const items = Array.isArray(group) ? group : [group];
    for (const item of items) {
      const record = asRecord(item);
      if (stringOrEmpty(record.entityCode).toUpperCase() !== cc.toUpperCase()) continue;
      if (!found || stringOrEmpty(record.datasource) === 'bgp') found = record;
    }
  }
  if (!found) return null;
  const fromSec = numberOrNull(found.from);
  const stepSec = numberOrNull(found.step);
  const values = Array.isArray(found.values) ? found.values : [];
  if (fromSec === null || stepSec === null || stepSec <= 0) return null;
  const points = values
    .map((value, index) => {
      const v = numberOrNull(value);
      return v === null ? null : { ts: (fromSec + index * stepSec) * 1000, value: v };
    })
    .filter((p): p is { ts: number; value: number } => p !== null);
  if (points.length === 0) return null;
  const last = points[points.length - 1];
  return {
    series_key: `ioda.bgp.visibility.${cc.toLowerCase()}`,
    kind: 'ioda_bgp_visibility',
    label: `IODA BGP visibility — ${name} (live)`,
    layer: 'BGP',
    unit: 'visible prefixes',
    agg_interval: `${stepSec}s`,
    normalization: 'RAW_VALUES',
    points,
    observed_at: last.ts,
    fetched_at: nowMs,
    last_updated: last.ts,
    source: 'ioda',
    source_url: IODA_DOCS_URL,
    confidence: 0,
    date_start: new Date(points[0].ts).toISOString(),
    date_end: new Date(last.ts).toISOString(),
    notice: 'Live IODA BGP visibility signal (visible prefix counts), not attack traffic.',
  };
}

export interface IodaEventMaps {
  geo: GeoDensity[];
  outages: Outage[];
}

/**
 * Map IODA /outages/events (country level, last 24h) to geo shares and the
 * outage list. Geo values are each country's share of the summed IODA
 * event scores across the returned window (top 15 shown); countries with
 * no Natural Earth label point in the committed dataset are dropped from
 * geo (never invented coordinates) but still appear in the outage list.
 * `layer: 'L7'`/`direction: 'origin'` are the existing UI filter buckets;
 * the true source is IODA, as labelled in-panel and in provenance.
 */
export function mapIodaOutageEvents(
  raw: unknown,
  centroids: ReadonlyMap<string, CentroidLite>,
): IodaEventMaps {
  const data = asRecord(raw).data;
  if (!Array.isArray(data)) return { geo: [], outages: [] };
  interface ParsedEvent {
    cc: string;
    name: string;
    score: number;
    startSec: number;
    durationSec: number;
    datasource: string;
    method: string;
  }
  const parsed: ParsedEvent[] = [];
  for (const item of data) {
    const record = asRecord(item);
    const cc = stringOrEmpty(record.location).split('/')[1]?.toUpperCase() ?? '';
    const score = numberOrNull(record.score);
    const startSec = numberOrNull(record.start);
    if (!/^[A-Z]{2}$/.test(cc) || score === null || score <= 0 || startSec === null) continue;
    parsed.push({
      cc,
      name: stringOrEmpty(record.location_name) || cc,
      score,
      startSec,
      durationSec: numberOrNull(record.duration) ?? 0,
      datasource: stringOrEmpty(record.datasource) || 'ioda',
      method: stringOrEmpty(record.method),
    });
  }
  const byScore = [...parsed].sort((a, b) => b.score - a.score);
  const outages: Outage[] = byScore.slice(0, 15).map((event) => ({
    id: `ioda-${event.cc}-${event.startSec}`,
    event_type: 'outage',
    scope: 'country',
    description: `IODA ${event.datasource} outage signal in ${event.name} (score ${Math.round(event.score)}${event.method ? `, ${event.method}` : ''})`,
    locations: [event.cc],
    asns: [],
    start_date: new Date(event.startSec * 1000).toISOString(),
    end_date: event.durationSec > 0 ? new Date((event.startSec + event.durationSec) * 1000).toISOString() : null,
    outage_cause: event.datasource,
    outage_type: 'ioda_outage_event',
    data_source: 'ioda',
    linked_url: null,
  }));
  const totals = new Map<string, number>();
  for (const event of parsed) totals.set(event.cc, (totals.get(event.cc) ?? 0) + event.score);
  const ranked = [...totals.entries()]
    .filter(([cc]) => centroids.has(cc))
    .sort((a, b) => b[1] - a[1])
    .slice(0, 15);
  const totalScore = ranked.reduce((sum, [, score]) => sum + score, 0);
  const geo: GeoDensity[] =
    totalScore > 0
      ? ranked.map(([cc, score]) => {
          const centroid = centroids.get(cc) as CentroidLite;
          return {
            cc,
            name: centroid.name,
            layer: 'L7',
            direction: 'origin',
            value: (score / totalScore) * 100,
            unit: '%',
            lat: centroid.lat,
            lon: centroid.lon,
            h3_r2: '',
            h3_r3: '',
            h3_r4: '',
          };
        })
      : [];
  return { geo, outages };
}

/** Map one RIS Live UPDATE message payload to a BGP event row (or null). */
export function risAnnouncementToBgpEvent(data: unknown): BgpEvent | null {
  const msg = asRecord(data);
  if (msg.type !== 'UPDATE') return null;
  const announcements = Array.isArray(msg.announcements) ? msg.announcements : [];
  const prefixes: string[] = [];
  for (const item of announcements) {
    const list = asRecord(item).prefixes;
    if (Array.isArray(list)) {
      for (const prefix of list) if (typeof prefix === 'string') prefixes.push(prefix);
    }
  }
  if (prefixes.length === 0) return null;
  const path = (Array.isArray(msg.path) ? msg.path : []).filter(
    (n): n is number => typeof n === 'number' && Number.isFinite(n),
  );
  const tsSec = numberOrNull(msg.timestamp);
  return {
    id: stringOrEmpty(msg.id) || `ris-live-${prefixes[0]}`,
    event_type: 'UPDATE',
    event_category: 'announcement',
    description: `RIPE RIS Live announcement via ${stringOrEmpty(msg.host) || 'RRC'} · peer AS${stringOrEmpty(msg.peer_asn) || '?'}`,
    start_time: tsSec !== null ? new Date(tsSec * 1000).toISOString() : '',
    end_time: null,
    prefixes,
    origin_asns: path.length ? [path[path.length - 1]] : [],
    path,
    peer_asn: stringOrEmpty(msg.peer_asn),
    peer: stringOrEmpty(msg.peer),
    source: 'ripe_ris_live',
  };
}

const risEvents: BgpEvent[] = [];
let risStarted = false;

function ensureRisLive(): void {
  if (risStarted || typeof WebSocket === 'undefined') return;
  risStarted = true;
  try {
    const ws = new WebSocket('wss://ris-live.ripe.net/v1/ws/?client=nexus-threat-radar-pages');
    ws.onopen = () => {
      ws.send(
        JSON.stringify({ type: 'ris_subscribe', data: { host: 'rrc21', type: 'UPDATE', require: 'announcements' } }),
      );
    };
    ws.onmessage = (event) => {
      try {
        const message = asRecord(JSON.parse(String(event.data)) as unknown);
        if (message.type !== 'ris_message') return;
        const bgpEvent = risAnnouncementToBgpEvent(message.data);
        if (!bgpEvent) return;
        if (risEvents.some((existing) => existing.id === bgpEvent.id)) return;
        risEvents.unshift(bgpEvent);
        if (risEvents.length > 25) risEvents.length = 25;
      } catch {
        // Malformed frame: ignore, the next message is independent.
      }
    };
    ws.onclose = () => {
      risStarted = false;
    };
    ws.onerror = () => {
      try {
        ws.close();
      } catch {
        // Already closing; onclose resets the started flag.
      }
    };
  } catch {
    risStarted = false;
  }
}

async function fetchLiveJson(url: string): Promise<unknown> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 12_000);
  try {
    const response = await fetch(url, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      cache: 'no-store',
      signal: controller.signal,
    });
    if (!response.ok) throw new ApiError(`live API HTTP ${response.status} (${url})`, response.status);
    return (await response.json()) as unknown;
  } catch (error) {
    if (error instanceof ApiError) throw error;
    throw new ApiError(`live API fetch failed: ${describeError(error)} (${url})`, 0);
  } finally {
    clearTimeout(timer);
  }
}

let centroidsPromise: Promise<Map<string, CentroidLite>> | null = null;

function loadCentroids(): Promise<Map<string, CentroidLite>> {
  if (!centroidsPromise) {
    centroidsPromise = (async () => {
      const raw = await fetchLiveJson(`${import.meta.env.BASE_URL}data/country_centroids.json`);
      const countries = asRecord(raw).countries;
      const map = new Map<string, CentroidLite>();
      if (Array.isArray(countries)) {
        for (const item of countries) {
          const record = asRecord(item);
          const cc = stringOrEmpty(record.cc).toUpperCase();
          const lat = numberOrNull(record.lat);
          const lon = numberOrNull(record.lon);
          if (/^[A-Z]{2}$/.test(cc) && lat !== null && lon !== null) {
            map.set(cc, { name: stringOrEmpty(record.name) || cc, lat, lon });
          }
        }
      }
      return map;
    })().catch((error: unknown) => {
      centroidsPromise = null;
      throw error;
    });
  }
  return centroidsPromise;
}

async function fetchLiveOverviewUncached(): Promise<Overview> {
  const nowMs = Date.now();
  const until = Math.floor(nowMs / 1000);
  const from = until - 86_400;
  ensureRisLive();
  const [eventsRaw, signalRaws, centroids] = await Promise.all([
    fetchLiveJson(`${IODA_BASE}/outages/events?entityType=country&from=${from}&until=${until}&limit=100`),
    Promise.all(
      LIVE_SERIES_COUNTRIES.map((c) =>
        fetchLiveJson(
          `${IODA_BASE}/signals/raw/country/${c.cc}?from=${from}&until=${until}&datasource=bgp&maxPoints=48`,
        ).catch(() => null),
      ),
    ),
    loadCentroids().catch(() => new Map<string, CentroidLite>()),
  ]);
  const { geo, outages } = mapIodaOutageEvents(eventsRaw, centroids);
  const series = LIVE_SERIES_COUNTRIES.map((c, index) => {
    const raw = signalRaws[index];
    return raw ? mapIodaSignalSeries(raw, c.cc, c.name, nowMs) : null;
  }).filter((s): s is SeriesSnapshot => s !== null);
  if (series.length === 0 && geo.length === 0 && outages.length === 0) {
    throw new ApiError('live public APIs returned no data (IODA unreachable?)', 0);
  }
  const latestObservation = series.reduce(
    (max, s) => Math.max(max, s.points[s.points.length - 1]?.ts ?? 0),
    0,
  );
  const provenanceFor = (kind: string, source: string, url: string) => ({
    kind,
    source,
    source_url: url,
    fetched_at: nowMs,
    observed_at: latestObservation || nowMs,
    confidence: 0,
    age_ms: 0,
    stale: false,
  });
  return normalizeOverview({
    generated_at: nowMs,
    data_state: series.length || geo.length ? 'live' : 'empty',
    notice: LIVE_NOTICE,
    feed: {
      last_fetched_at: nowMs,
      latest_observation_at: latestObservation || nowMs,
      schema_version: 1,
      source: 'ioda',
      stale_after_ms: 3_600_000,
    },
    series,
    geo,
    flows: [],
    outages,
    bgp_events: [...risEvents],
    anomalies: [],
    provenance: [
      ...series.map((s) => ({
        ...provenanceFor('series', 'ioda', IODA_DOCS_URL),
        series_key: s.series_key,
      })),
      provenanceFor('geo', 'ioda', IODA_DOCS_URL),
      provenanceFor('outages', 'ioda', IODA_DOCS_URL),
      provenanceFor('bgp_events', 'ripe_ris_live', 'https://ris-live.ripe.net/manual'),
    ],
  });
}

let liveCache: { at: number; promise: Promise<Overview> } | null = null;

function fetchLiveOverview(): Promise<Overview> {
  const now = Date.now();
  if (liveCache && now - liveCache.at < LIVE_CACHE_MS) return liveCache.promise;
  const promise = fetchLiveOverviewUncached().catch((error: unknown) => {
    if (liveCache?.promise === promise) liveCache = null;
    throw error;
  });
  liveCache = { at: now, promise };
  return promise;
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
  if (LIVE_PUBLIC) {
    return fetchLiveOverview();
  }
  if (STATIC_DEMO) {
    return normalizeOverview(shiftDemoTimestamps(await loadDemoSnapshotRaw(), Date.now()));
  }
  return normalizeOverview(await requestJson<unknown>('/overview'));
}

export async function getHealth(): Promise<Health> {
  if (LIVE_PUBLIC) {
    return {
      status: 'ok',
      service: 'nexus-web (live public APIs)',
      version: '0.1.0',
      schema_version: 1,
      now_ms: Date.now(),
      dependencies: { clickhouse: 'unconfigured', nats: 'unconfigured' },
      cache: { entries: 0, hits: 0, misses: 0 },
    };
  }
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
  if (LIVE_PUBLIC) {
    return {
      service: 'nexus-web (live public APIs)',
      version: '0.1.0',
      schema_version: 1,
      protocol_version: 1,
      now_ms: Date.now(),
      data_source: {
        name: 'IODA + RIPE RIS Live',
        documentation: 'https://api.ioda.inetintel.cc.gatech.edu/v2/docs',
        notice: LIVE_NOTICE,
      },
      endpoints: [],
      transport: 'public_apis',
    };
  }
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
  if (STATIC_DEMO || LIVE_PUBLIC) {
    // A frozen snapshot / live public feed has no stored history to replay.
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
