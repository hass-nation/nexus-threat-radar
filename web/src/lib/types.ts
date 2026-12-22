// Shared API/data types. These mirror docs/architecture.md sections 4 and 6.
// The WebGPU renderer imports GeoDensity, Flow and Outage from this module.

export type DataState = 'live' | 'stale' | 'empty' | 'unavailable';

export interface TimePoint {
  ts: number;
  value: number;
}

export interface SeriesSnapshot {
  series_key: string;
  kind: 'attack_l3' | 'attack_l7' | 'bgp_updates' | string;
  label: string;
  layer: string;
  unit: string;
  agg_interval: string;
  normalization: string;
  points: TimePoint[];
  observed_at: number;
  fetched_at: number;
  last_updated: number;
  source: string;
  source_url: string;
  confidence: number;
  date_start: string;
  date_end: string;
  notice?: string;
}

export interface GeoDensity {
  cc: string;
  name: string;
  layer: string;
  direction: 'origin' | 'target' | string;
  value: number;
  unit: string;
  lat: number;
  lon: number;
  h3_r2: string;
  h3_r3: string;
  h3_r4: string;
}

export interface Flow {
  layer: string;
  origin_cc: string;
  origin_name: string;
  target_cc: string;
  target_name: string;
  value: number;
  unit: string;
  origin_lat: number;
  origin_lon: number;
  target_lat: number;
  target_lon: number;
}

export interface Outage {
  id: string;
  event_type: string;
  scope: string | null;
  description: string | null;
  locations: string[];
  asns: Array<number | string>;
  start_date: string;
  end_date: string | null;
  outage_cause: string | null;
  outage_type: string | null;
  data_source: string;
  linked_url: string | null;
}

/** BGP hijack/leak events retain Cloudflare's original fields. */
export type BgpEvent = Record<string, unknown> & {
  event_category?: string;
};

export type AnomalySeverity = 'watch' | 'elevated' | 'critical' | string;

export interface Anomaly {
  id: string;
  series_key: string;
  ts: number;
  observed: number;
  baseline_median: number;
  baseline_mad: number;
  modified_z: number;
  delta_pct: number;
  severity: AnomalySeverity;
  direction: 'above' | 'below' | string;
  method: string;
  window_size: number;
  detected_at: number;
}

export interface Provenance {
  kind: string;
  series_key?: string;
  source: string;
  source_url?: string | null;
  fetched_at?: number | null;
  observed_at?: number | null;
  confidence?: number | null;
  age_ms?: number | null;
  stale?: boolean;
}

export interface FeedInfo {
  last_fetched_at: number | null;
  latest_observation_at: number | null;
  schema_version: number;
  source: string;
  stale_after_ms: number;
}

export interface Overview {
  generated_at: number;
  data_state: DataState;
  notice?: string;
  feed: FeedInfo;
  series: SeriesSnapshot[];
  geo: GeoDensity[];
  flows: Flow[];
  outages: Outage[];
  bgp_events: BgpEvent[];
  anomalies: Anomaly[];
  provenance: Provenance[];
}

export interface Health {
  status: 'ok' | 'degraded' | string;
  service: string;
  version: string;
  schema_version: number;
  now_ms: number;
  dependencies: {
    clickhouse: 'up' | 'down' | 'unconfigured' | string;
    nats: 'up' | 'down' | 'unconfigured' | string;
  };
  cache?: {
    entries: number;
    hits: number;
    misses: number;
  };
}

export interface GatewayMeta {
  service: string;
  version: string;
  schema_version: number;
  protocol_version: number;
  now_ms: number;
  data_source: {
    name: string;
    documentation: string;
    notice: string;
  };
  endpoints: string[];
  transport: string;
}

export interface ReplayRow {
  kind: string;
  scope: string;
  observed_at: number;
  fetched_at: number;
  payload: unknown;
}

export interface ReplayResponse {
  from: number;
  to: number;
  count: number;
  rows: ReplayRow[];
}

export interface ReplayState {
  series: SeriesSnapshot[];
  geo: GeoDensity[];
  flows: Flow[];
  outages: Outage[];
  bgp_events: BgpEvent[];
  anomalies: Anomaly[];
}

export interface ReplayFrame {
  fetched_at: number;
  observed_at: number;
  row_count: number;
  state: ReplayState;
}

export const AGGREGATE_NOTICE =
  'Live aggregate public threat telemetry. Not individually observed attacks.';

export const SERIES_KEYS = {
  l3: 'attacks.dshield.records.global',
  l7: 'attacks.dshield.sources.global',
  bgp: 'bgp.activity.as13335',
} as const;

export const LEGACY_SERIES_KEY_ORDER: string[] = [
  'attacks.layer3.bytes.global',
  'attacks.layer7.requests.global',
  'bgp.updates.global',
];

export const SERIES_META: Record<string, { label: string; short: string; accent: 'green' | 'amber' | 'cyan' }> = {
  [SERIES_KEYS.l3]: {
    label: 'DShield daily attack records',
    short: 'DSHIELD ATTACK RECORDS',
    accent: 'green',
  },
  [SERIES_KEYS.l7]: {
    label: 'DShield unique attack sources',
    short: 'DSHIELD SOURCES',
    accent: 'amber',
  },
  [SERIES_KEYS.bgp]: {
    label: 'BGP announcements (AS13335, RIPE RIS)',
    short: 'BGP ACTIVITY · AS13335',
    accent: 'cyan',
  },
  'attacks.layer3.bytes.global': {
    label: 'Layer 3 attack traffic (bytes)',
    short: 'L3 ATTACK TRAFFIC',
    accent: 'green',
  },
  'attacks.layer7.requests.global': {
    label: 'Layer 7 mitigated attack requests',
    short: 'L7 MITIGATED REQUESTS',
    accent: 'amber',
  },
  'bgp.updates.global': {
    label: 'BGP updates (global)',
    short: 'BGP UPDATES',
    accent: 'cyan',
  },
};

export const SERIES_KEY_ORDER: string[] = [SERIES_KEYS.l3, SERIES_KEYS.l7, SERIES_KEYS.bgp];

/** Live public-API mode (see lib/api.ts LIVE_PUBLIC): IODA BGP visibility
 * signals for eight reference countries across regions, fetched directly in
 * the browser (no key). */
export const LIVE_SERIES_KEY_ORDER: string[] = [
  'ioda.bgp.visibility.us',
  'ioda.bgp.visibility.de',
  'ioda.bgp.visibility.jp',
  'ioda.bgp.visibility.fr',
  'ioda.bgp.visibility.gb',
  'ioda.bgp.visibility.in',
  'ioda.bgp.visibility.br',
  'ioda.bgp.visibility.au',
];

export const LIVE_SERIES_META: Record<string, { label: string; short: string; accent: 'green' | 'amber' | 'cyan' }> = {
  'ioda.bgp.visibility.us': { label: 'IODA BGP visibility — United States', short: 'IODA BGP · US', accent: 'green' },
  'ioda.bgp.visibility.de': { label: 'IODA BGP visibility — Germany', short: 'IODA BGP · DE', accent: 'amber' },
  'ioda.bgp.visibility.jp': { label: 'IODA BGP visibility — Japan', short: 'IODA BGP · JP', accent: 'cyan' },
  'ioda.bgp.visibility.fr': { label: 'IODA BGP visibility — France', short: 'IODA BGP · FR', accent: 'green' },
  'ioda.bgp.visibility.gb': { label: 'IODA BGP visibility — United Kingdom', short: 'IODA BGP · GB', accent: 'amber' },
  'ioda.bgp.visibility.in': { label: 'IODA BGP visibility — India', short: 'IODA BGP · IN', accent: 'cyan' },
  'ioda.bgp.visibility.br': { label: 'IODA BGP visibility — Brazil', short: 'IODA BGP · BR', accent: 'green' },
  'ioda.bgp.visibility.au': { label: 'IODA BGP visibility — Australia', short: 'IODA BGP · AU', accent: 'amber' },
};

export type DiagDir = 'RX' | 'SYS' | 'CTL' | 'ERR';

/** One line in the binary-stream diagnostic panel. */
export interface DiagEntry {
  seq: number;
  t: number;
  dir: DiagDir;
  label: string;
  bytes?: number;
  eventId?: string;
  seriesKey?: string;
  note?: string;
  ok?: boolean;
}

export type WasmState = 'loading' | 'ready' | 'offline';
export type DuckDbStatus = 'idle' | 'loading' | 'ready' | 'error';

export function emptyOverview(now = Date.now()): Overview {
  return {
    generated_at: now,
    data_state: 'empty',
    notice: AGGREGATE_NOTICE,
    feed: {
      last_fetched_at: null,
      latest_observation_at: null,
      schema_version: 1,
      source: 'public_live_feeds',
      stale_after_ms: 3_600_000,
    },
    series: [],
    geo: [],
    flows: [],
    outages: [],
    bgp_events: [],
    anomalies: [],
    provenance: [],
  };
}
