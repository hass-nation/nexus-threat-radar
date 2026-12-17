#!/usr/bin/env node
// Dev smoke helper: a tiny fake ClickHouse HTTP endpoint that answers the
// gateway's read queries with fixture rows shaped exactly like the contract.
// Used only to verify gateway assembly/routing without a real ClickHouse.
import http from 'node:http';

const PORT = Number(process.env.FAKE_CH_PORT || 18123);
const NOTICE = 'SYNTHETIC SMOKE FIXTURE - NOT REAL TELEMETRY';
const SERIES = [
  {
    series_key: 'attacks.layer3.bytes.global',
    kind: 'attack_l3',
    label: 'Layer 3 attack traffic (smoke fixture)',
    layer: 'L3',
    unit: 'bytes',
    normalization: 'MIN0_MAX',
    agg_interval: '1h',
    points: [
      { ts: 1765936400000, value: 1000 },
      { ts: 1765940000000, value: 1200 },
    ],
    observed_at: 1765940000000,
    fetched_at: 1765943600000,
    last_updated: 1765943000000,
    source: 'cloudflare_radar',
    source_url: 'https://api.cloudflare.com/client/v4/radar/attacks/layer3/timeseries',
    confidence: 5,
    notice: NOTICE,
  },
  {
    series_key: 'attacks.layer7.requests.global',
    kind: 'attack_l7',
    label: 'Layer 7 mitigated attack requests (smoke fixture)',
    layer: 'L7',
    unit: 'requests',
    normalization: 'MIN0_MAX',
    agg_interval: '1h',
    points: [
      { ts: 1765936400000, value: 800 },
      { ts: 1765940000000, value: 1200 },
    ],
    observed_at: 1765940000000,
    fetched_at: 1765943600000,
    last_updated: 1765943000000,
    source: 'cloudflare_radar',
    source_url: 'https://api.cloudflare.com/client/v4/radar/attacks/layer7/timeseries',
    confidence: 5,
    notice: NOTICE,
  },
  {
    series_key: 'bgp.updates.global',
    kind: 'bgp_updates',
    label: 'BGP updates (smoke fixture)',
    layer: 'BGP',
    unit: 'updates',
    normalization: 'RAW_VALUES',
    agg_interval: '1h',
    points: [{ ts: 1765940000000, value: 500 }],
    observed_at: 1765940000000,
    fetched_at: 1765943600000,
    last_updated: 1765943000000,
    source: 'cloudflare_radar',
    source_url: 'https://api.cloudflare.com/client/v4/radar/bgp/timeseries',
    confidence: 4,
    notice: NOTICE,
  },
];
const GEO = [
  { cc: 'US', name: 'United States of America', layer: 'L7', direction: 'origin', value: 12.34, unit: '%', lat: 39.5385, lon: -97.4826, h3_r2: '82a3', h3_r3: '83a3', h3_r4: '84a3' },
  { cc: 'FR', name: 'France', layer: 'L7', direction: 'target', value: 4.32, unit: '%', lat: 46.6, lon: 1.72, h3_r2: '82a4', h3_r3: '83a4', h3_r4: '84a4' },
];
const FLOWS = [
  { layer: 'L7', origin_cc: 'US', origin_name: 'United States', target_cc: 'FR', target_name: 'France', value: 4.32, unit: '%', origin_lat: 39.5385, origin_lon: -97.4826, target_lat: 46.6, target_lon: 1.72 },
];
const OUTAGES = [
  { id: 'smoke-1', event_type: 'OUTAGE', scope: 'Smoke fixture', description: NOTICE, locations: ['FR'], asns: [], start_date: '2026-12-17T10:00:00Z', end_date: null, outage_cause: 'UNKNOWN', outage_type: 'REGIONAL', data_source: 'ALL', linked_url: null },
];
const BGP_EVENTS = [{ event_category: 'hijack', id: 424242, note: NOTICE }];
const ANOMALY = {
  id: 'smoke-anomaly-1',
  series_key: 'attacks.layer7.requests.global',
  ts: 1765940000000,
  observed: 1200,
  baseline_median: 800,
  baseline_mad: 20,
  modified_z: 13.49,
  delta_pct: 50,
  severity: 'critical',
  direction: 'above',
  method: 'modified_z_score_mad',
  window_size: 24,
  detected_at: 1765943600000,
};

function row(fields) {
  return JSON.stringify(fields) + '\n';
}

function snapshotRow(kind, scope, payload, fetchedAt, observedAt, source = 'cloudflare_radar', sourceUrl = 'https://api.cloudflare.com/client/v4/radar/') {
  return {
    kind,
    scope,
    payload: typeof payload === 'string' ? payload : JSON.stringify(payload),
    source,
    source_url: sourceUrl,
    fetched_at_ms: fetchedAt,
    observed_at_ms: observedAt,
  };
}

function answer(sql) {
  if (sql.includes('SELECT 1 FORMAT TabSeparated')) return { body: '1\n' };
  if (sql.includes("kind != 'anomalies'") && sql.includes('FROM snapshots FINAL')) {
    const rows = SERIES.map((s) => snapshotRow('series', s.series_key, s, 1765943600000, s.observed_at, 'cloudflare_radar', s.source_url));
    rows.push(snapshotRow('geo', 'global', GEO, 1765943500000, 1765943500000));
    rows.push(snapshotRow('flows', 'global', FLOWS, 1765943500000, 1765943500000));
    rows.push(snapshotRow('outages', 'global', OUTAGES, 1765943500000, 1765943500000));
    rows.push(snapshotRow('bgp_events', 'global', BGP_EVENTS, 1765943500000, 1765943500000));
    return { body: rows.map(row).join('') };
  }
  if (sql.includes("kind = 'anomalies'") && sql.includes('FROM snapshots FINAL')) {
    return {
      body: row(snapshotRow('anomalies', `${ANOMALY.series_key}:${ANOMALY.ts}`, ANOMALY, 1765943600000, ANOMALY.ts, 'nexus_processor', '')),
    };
  }
  if (sql.includes('FORMAT ArrowStream')) {
    // Starts with the Arrow IPC stream magic "ARROW1" plus non-UTF-8 bytes.
    return { body: Buffer.from([0x41, 0x52, 0x52, 0x4f, 0x57, 0x31, 0x00, 0x00, 0xff, 0x10, 0x20, 0xfe]), contentType: 'application/octet-stream' };
  }
  if (sql.includes('FROM series_points FINAL') && sql.includes('FORMAT JSONEachRow')) {
    return {
      body:
        row({ ts_ms: 1765936400000, value: 1000.5 }) +
        row({ ts_ms: 1765940000000, value: 1200 }) +
        row({ ts_ms: 1765943600000, value: 1300.25 }),
    };
  }
  if (sql.includes('FROM snapshots FINAL') && sql.includes('fetched_at >=') && sql.includes('FORMAT JSONEachRow')) {
    return {
      body:
        row(snapshotRow('series', SERIES[1].series_key, SERIES[1], 1765943500000, SERIES[1].observed_at, 'cloudflare_radar', SERIES[1].source_url)) +
        row(snapshotRow('anomalies', `${ANOMALY.series_key}:${ANOMALY.ts}`, ANOMALY, 1765943600000, ANOMALY.ts, 'nexus_processor', '')),
    };
  }
  return { body: '', status: 404, note: 'unmatched query' };
}

const server = http.createServer((req, res) => {
  const chunks = [];
  req.on('data', (c) => chunks.push(c));
  req.on('end', () => {
    const sql = Buffer.concat(chunks).toString('utf8');
    const result = answer(sql);
    const status = result.status || 200;
    const headers = { 'Content-Type': result.contentType || 'text/plain; charset=utf-8' };
    // Deliberately omit Content-Length so Node uses chunked transfer encoding,
    // exercising the gateway client's chunked-body path.
    res.writeHead(status, headers);
    console.log(JSON.stringify({ method: req.method, url: req.url, user: req.headers['x-clickhouse-user'] || null, bytes: Buffer.byteLength(sql), sql: sql.replace(/\s+/g, ' ').slice(0, 110), status }));
    res.end(result.body);
  });
});

server.listen(PORT, '127.0.0.1', () => {
  console.log(`[fake-clickhouse] listening on http://127.0.0.1:${PORT}`);
});
