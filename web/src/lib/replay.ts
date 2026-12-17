// Historical replay timeline construction.

import {
  AGGREGATE_NOTICE,
  LEGACY_SERIES_KEY_ORDER,
  SERIES_KEY_ORDER,
  type Anomaly,
  type BgpEvent,
  type Flow,
  type GeoDensity,
  type Outage,
  type Overview,
  type Provenance,
  type ReplayFrame,
  type ReplayRow,
  type ReplayState,
  type SeriesSnapshot,
} from './types';

function emptyReplayState(): ReplayState {
  return {
    series: [],
    geo: [],
    flows: [],
    outages: [],
    bgp_events: [],
    anomalies: [],
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function asSeries(value: unknown): SeriesSnapshot | null {
  if (!isRecord(value) || typeof value.series_key !== 'string') return null;
  return value as unknown as SeriesSnapshot;
}

function asArrayPayload<T>(value: unknown): T[] | null {
  return Array.isArray(value) ? (value as T[]) : null;
}

function asAnomaly(value: unknown): Anomaly | null {
  if (!isRecord(value) || typeof value.id !== 'string') return null;
  return value as unknown as Anomaly;
}

function upsertSeries(list: SeriesSnapshot[], incoming: SeriesSnapshot): SeriesSnapshot[] {
  const next = list.filter((s) => s.series_key !== incoming.series_key);
  next.push(incoming);
  return next;
}

function upsertAnomalies(list: Anomaly[], incoming: Anomaly[]): Anomaly[] {
  const map = new Map(list.map((a) => [a.id, a]));
  for (const a of incoming) map.set(a.id, a);
  return [...map.values()].sort((a, b) => b.ts - a.ts || b.detected_at - a.detected_at);
}

/**
 * Group snapshot rows by `fetched_at` and build cumulative replay frames in
 * ascending time order. A frame's state is everything known at that fetch:
 * a series snapshot replaces the same key, array kinds replace their previous
 * array, and anomaly objects accumulate by id (most recent 64 kept).
 *
 * `rows` beyond the API limit or with invalid timestamps are ignored.
 */
export function buildReplayFrames(rows: ReplayRow[]): ReplayFrame[] {
  const valid = rows
    .map((row) => ({
      kind: String(row.kind ?? ''),
      scope: String(row.scope ?? ''),
      observed_at: Number(row.observed_at),
      fetched_at: Number(row.fetched_at),
      payload: row.payload,
    }))
    .filter((row) => Number.isFinite(row.fetched_at) && row.fetched_at > 0 && row.kind.length > 0)
    .sort((a, b) => a.fetched_at - b.fetched_at || a.kind.localeCompare(b.kind) || a.scope.localeCompare(b.scope));

  if (valid.length === 0) return [];

  const groups = new Map<number, typeof valid>();
  for (const row of valid) {
    const group = groups.get(row.fetched_at);
    if (group) group.push(row);
    else groups.set(row.fetched_at, [row]);
  }

  let state = emptyReplayState();
  let latestObserved = 0;
  const frames: ReplayFrame[] = [];

  for (const fetchedAt of [...groups.keys()].sort((a, b) => a - b)) {
    const group = groups.get(fetchedAt)!;
    let series = state.series;
    let geo = state.geo;
    let flows = state.flows;
    let outages = state.outages;
    let bgp = state.bgp_events;
    let anomalies = state.anomalies;

    for (const row of group) {
      if (Number.isFinite(row.observed_at) && row.observed_at > latestObserved) {
        latestObserved = row.observed_at;
      }
      switch (row.kind) {
        case 'series': {
          const one = asSeries(row.payload);
          const many = Array.isArray(row.payload) ? row.payload.map(asSeries).filter((s): s is SeriesSnapshot => s !== null) : [];
          for (const s of one ? [one] : many) series = upsertSeries(series, s);
          break;
        }
        case 'geo': {
          const arr = asArrayPayload<GeoDensity>(row.payload);
          if (arr) geo = [...arr];
          break;
        }
        case 'flows': {
          const arr = asArrayPayload<Flow>(row.payload);
          if (arr) flows = [...arr];
          break;
        }
        case 'outages': {
          const arr = asArrayPayload<Outage>(row.payload);
          if (arr) outages = [...arr];
          break;
        }
        case 'bgp_events': {
          const arr = asArrayPayload<BgpEvent>(row.payload);
          if (arr) bgp = [...arr];
          break;
        }
        case 'anomalies': {
          const one = asAnomaly(row.payload);
          const many = Array.isArray(row.payload)
            ? row.payload.map(asAnomaly).filter((a): a is Anomaly => a !== null)
            : [];
          const incoming = one ? [one] : many;
          if (incoming.length) anomalies = upsertAnomalies(anomalies, incoming).slice(0, 64);
          break;
        }
        default:
          // Unknown snapshot kinds are ignored; readers never guess schemas.
          break;
      }
    }

    // Keep series ordered consistently for display and tests.
    const order = [...SERIES_KEY_ORDER, ...LEGACY_SERIES_KEY_ORDER];
    series = [...series].sort((a, b) => {
      const ia = order.indexOf(a.series_key);
      const ib = order.indexOf(b.series_key);
      return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib);
    });

    state = { series, geo, flows, outages, bgp_events: bgp, anomalies };
    const maxSeriesObserved = series.reduce((max, s) => Math.max(max, Number.isFinite(s.observed_at) ? s.observed_at : 0), 0);
    frames.push({
      fetched_at: fetchedAt,
      observed_at: Math.max(latestObserved, maxSeriesObserved),
      row_count: group.length,
      state: {
        series: [...series],
        geo: [...geo],
        flows: [...flows],
        outages: [...outages],
        bgp_events: [...bgp],
        anomalies: [...anomalies],
      },
    });
  }

  return frames;
}

/** Build provenance for replay from the state actually present in a frame. */
export function buildReplayProvenance(frame: ReplayFrame, live?: Overview | null): Provenance[] {
  const out: Provenance[] = [];
  for (const s of frame.state.series) {
    out.push({
      kind: 'series',
      series_key: s.series_key,
      source: s.source,
      source_url: s.source_url,
      fetched_at: s.fetched_at,
      observed_at: s.observed_at,
      confidence: s.confidence,
      age_ms: Math.max(0, frame.fetched_at - (s.fetched_at || frame.fetched_at)),
      stale: false,
    });
  }
  const arrayKinds: Array<[string, number]> = [
    ['geo', frame.state.geo.length],
    ['flows', frame.state.flows.length],
    ['outages', frame.state.outages.length],
    ['bgp_events', frame.state.bgp_events.length],
    ['anomalies', frame.state.anomalies.length],
  ];
  for (const [kind, count] of arrayKinds) {
    if (!count) continue;
    const liveMeta = live?.provenance.find((p) => p.kind === kind);
    out.push({
      kind,
      source: liveMeta?.source ?? 'public_live_feeds',
      source_url: liveMeta?.source_url ?? null,
      fetched_at: frame.fetched_at,
      observed_at: frame.observed_at,
      confidence: null,
      age_ms: 0,
      stale: false,
    });
  }
  return out;
}

/** Compose an Overview for replay at one frame. Explicitly flagged by callers. */
export function overviewFromReplayFrame(frame: ReplayFrame, live?: Overview | null): Overview {
  return {
    generated_at: frame.fetched_at,
    data_state: 'live',
    notice: live?.notice ?? AGGREGATE_NOTICE,
    feed: {
      last_fetched_at: frame.fetched_at,
      latest_observation_at: frame.observed_at,
      schema_version: live?.feed.schema_version ?? 1,
      source: live?.feed.source ?? 'cloudflare_radar',
      stale_after_ms: live?.feed.stale_after_ms ?? 3_600_000,
    },
    series: frame.state.series,
    geo: frame.state.geo,
    flows: frame.state.flows,
    outages: frame.state.outages,
    bgp_events: frame.state.bgp_events,
    anomalies: frame.state.anomalies,
    provenance: buildReplayProvenance(frame, live),
  };
}

/** Clamp cursor to valid frame indices; returns 0 when there are no frames. */
export function clampReplayCursor(index: number, frameCount: number): number {
  if (frameCount <= 0) return 0;
  if (!Number.isFinite(index)) return 0;
  return Math.min(frameCount - 1, Math.max(0, Math.trunc(index)));
}
