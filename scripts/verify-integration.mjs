#!/usr/bin/env node
// Strict verification for the labelled synthetic fixture integration.
//
// Expected state: the isolated ClickHouse database `nexus_it` was populated by
// `nexus-fixture` (7 synthetic envelopes + 1 processor-derived anomaly), and
// `nexus-gateway` points at that database with NATS connected.
//
// This script only reads. It never touches the production `nexus` database
// except to confirm it received no fixture rows.
//
// Usage: node scripts/verify-integration.mjs
// Env:   NEXUS_GATEWAY_URL         (default http://127.0.0.1:8080)
//        NEXUS_CLICKHOUSE_URL      (default http://127.0.0.1:8123)
//        NEXUS_CLICKHOUSE_USER     (default "default")
//        NEXUS_CLICKHOUSE_PASSWORD (default empty)

const GATEWAY_URL = (process.env.NEXUS_GATEWAY_URL ?? 'http://127.0.0.1:8080').replace(/\/+$/, '');
const CLICKHOUSE_URL = (process.env.NEXUS_CLICKHOUSE_URL ?? 'http://127.0.0.1:8123').replace(/\/+$/, '');
const CLICKHOUSE_USER = process.env.NEXUS_CLICKHOUSE_USER ?? 'default';
const CLICKHOUSE_PASSWORD = process.env.NEXUS_CLICKHOUSE_PASSWORD ?? '';
const CLICKHOUSE_HEADERS = {};
if (CLICKHOUSE_USER) CLICKHOUSE_HEADERS['X-ClickHouse-User'] = CLICKHOUSE_USER;
if (CLICKHOUSE_PASSWORD) CLICKHOUSE_HEADERS['X-ClickHouse-Key'] = CLICKHOUSE_PASSWORD;
const FIXTURE_DB = 'nexus_it';

if (process.argv.includes('--help') || process.argv.includes('-h')) {
  console.log(
    'Usage: node scripts/verify-integration.mjs\n\n' +
      'Checks the isolated nexus_it fixture rows in ClickHouse and the gateway HTTP contract. ' +
      'Exits 0 only when every check passes. Requires a running gateway and ClickHouse.',
  );
  process.exit(0);
}

const results = [];
let overviewCounts = {};
let dbSnapshotTotal = null;

function check(name, ok, detail) {
  const passed = Boolean(ok);
  results.push({ name, ok: passed, detail });
  const suffix = detail === undefined ? '' : ' — ' + (typeof detail === 'string' ? detail : JSON.stringify(detail));
  console.log(`${passed ? 'PASS' : 'FAIL'} ${name}${suffix}`);
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function clickhouse(sql, database = FIXTURE_DB) {
  const res = await fetch(`${CLICKHOUSE_URL}/?database=${encodeURIComponent(database)}`, {
    method: 'POST',
    headers: CLICKHOUSE_HEADERS,
    body: sql,
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`ClickHouse HTTP ${res.status}: ${text.replace(/\s+/g, ' ').slice(0, 300)}`);
  return text;
}

async function chRows(sql) {
  const text = await clickhouse(`${sql} FORMAT JSONEachRow`);
  return text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => JSON.parse(line));
}

async function chCount(sql) {
  const rows = await chRows(sql);
  return Number(rows[0]?.n ?? 0);
}

async function fetchJson(path, options) {
  const res = await fetch(`${GATEWAY_URL}${path}`, options);
  const text = await res.text();
  let body = null;
  try {
    body = JSON.parse(text);
  } catch {
    body = null;
  }
  return { res, body, text };
}

function sameCounts(actual, expected) {
  const keys = Object.keys(expected);
  return Object.keys(actual).length === keys.length && keys.every((key) => Number(actual[key]) === expected[key]);
}

async function waitForServices() {
  for (let i = 0; i < 40; i += 1) {
    try {
      const res = await fetch(`${CLICKHOUSE_URL}/ping`);
      if (res.ok) break;
    } catch {}
    await sleep(250);
  }
  for (let i = 0; i < 40; i += 1) {
    try {
      const res = await fetch(`${GATEWAY_URL}/api/v1/health`);
      if (res.ok) {
        const body = await res.json();
        if (body.status === 'ok') break;
      }
    } catch {}
    await sleep(250);
  }
}

async function verifyDatabase() {
  dbSnapshotTotal = await chCount('SELECT count() AS n FROM snapshots FINAL');
  check(
    'db: snapshots FINAL = 8 (7 fixtures + 1 anomaly; duplicate suppressed)',
    dbSnapshotTotal === 8,
    dbSnapshotTotal,
  );

  const kindRows = await chRows('SELECT kind, count() AS n FROM snapshots FINAL GROUP BY kind ORDER BY kind');
  const kindCounts = Object.fromEntries(kindRows.map((row) => [row.kind, Number(row.n)]));
  const expectedKinds = { anomalies: 1, bgp_events: 1, flows: 1, geo: 1, outages: 1, series: 3 };
  check('db: snapshot kinds', sameCounts(kindCounts, expectedKinds), kindCounts);

  const sourceRows = await chRows('SELECT source, count() AS n FROM snapshots FINAL GROUP BY source ORDER BY source');
  const sourceCounts = Object.fromEntries(sourceRows.map((row) => [row.source, Number(row.n)]));
  check(
    'db: snapshot sources',
    sameCounts(sourceCounts, { nexus_processor: 1, synthetic_test_fixture: 7 }),
    sourceCounts,
  );

  const labelledFixtureRows = await chCount(
    "SELECT count() AS n FROM snapshots FINAL WHERE source = 'synthetic_test_fixture' AND startsWith(source_url, 'fixture://synthetic/')",
  );
  check('db: fixture rows carry synthetic source and fixture:// URL', labelledFixtureRows === 7, labelledFixtureRows);

  const labelledAnomalyRows = await chCount(
    "SELECT count() AS n FROM snapshots FINAL WHERE kind = 'anomalies' AND source = 'nexus_processor' AND startsWith(source_url, 'fixture://synthetic/')",
  );
  check('db: derived anomaly is attributed to nexus_processor', labelledAnomalyRows === 1, labelledAnomalyRows);

  const l3Rows = await chCount(
    "SELECT count() AS n FROM snapshots FINAL WHERE kind = 'series' AND scope = 'attacks.layer3.bytes.global'",
  );
  check('db: first fixture was not duplicated', l3Rows === 1, l3Rows);

  const seriesPointCount = await chCount('SELECT count() AS n FROM series_points FINAL');
  check('db: series_points FINAL = 72', seriesPointCount === 72, seriesPointCount);

  const anomalyRows = await chRows('SELECT series_key, severity, modified_z FROM anomalies FINAL');
  const anomaly = anomalyRows[0];
  check('db: exactly one anomaly row', anomalyRows.length === 1, anomalyRows.length);
  check(
    'db: anomaly is critical L7 series',
    anomaly?.series_key === 'attacks.layer7.requests.global' &&
      anomaly?.severity === 'critical' &&
      Number(anomaly?.modified_z) > 100,
    anomaly ?? null,
  );

  const nexusTables = await chCount(
    "SELECT count() AS n FROM system.tables WHERE database = 'nexus' AND name IN ('snapshots', 'series_points', 'anomalies')",
  );
  if (nexusTables > 0) {
    const prodText = await clickhouse(
      'SELECT (SELECT count() FROM snapshots) + (SELECT count() FROM series_points) + (SELECT count() FROM anomalies) AS n FORMAT JSONEachRow',
      'nexus',
    );
    const prodRows = Number(JSON.parse(prodText.trim().split(/\r?\n/)[0]).n);
    check('db: production nexus database has zero rows', prodRows === 0, prodRows);
  } else {
    check('db: production nexus database has no fixture tables', true, '0 nexus tables');
  }
}

async function verifyGateway() {
  const health = await fetchJson('/api/v1/health');
  check(
    'gateway: /api/v1/health ok with ClickHouse and NATS up',
    health.res.status === 200 &&
      health.body?.status === 'ok' &&
      health.body?.dependencies?.clickhouse === 'up' &&
      health.body?.dependencies?.nats === 'up',
    { status: health.body?.status, dependencies: health.body?.dependencies },
  );

  const meta = await fetchJson('/api/v1/meta');
  check(
    'gateway: /api/v1/meta reports websocket_fallback',
    meta.res.status === 200 &&
      meta.body?.transport === 'websocket_fallback' &&
      Array.isArray(meta.body?.endpoints) &&
      meta.body.endpoints.includes('/api/v1/overview'),
    { transport: meta.body?.transport },
  );

  const overviewRes = await fetchJson('/api/v1/overview');
  const ov = overviewRes.body;
  overviewCounts = {
    data_state: ov?.data_state,
    series: ov?.series?.length,
    geo: ov?.geo?.length,
    flows: ov?.flows?.length,
    outages: ov?.outages?.length,
    bgp_events: ov?.bgp_events?.length,
    anomalies: ov?.anomalies?.length,
    provenance: ov?.provenance?.length,
  };
  check('gateway: /api/v1/overview is live', overviewRes.res.status === 200 && ov?.data_state === 'live', overviewCounts);
  check(
    'gateway: overview counts match the fixture set',
    overviewCounts.series === 3 &&
      overviewCounts.geo === 5 &&
      overviewCounts.flows === 2 &&
      overviewCounts.outages === 1 &&
      overviewCounts.bgp_events === 1 &&
      overviewCounts.anomalies === 1 &&
      overviewCounts.provenance === 8,
    overviewCounts,
  );

  const expectedKeys = ['attacks.layer3.bytes.global', 'attacks.layer7.requests.global', 'bgp.updates.global'];
  const seriesKeys = (ov?.series ?? []).map((series) => series.series_key).sort();
  check('gateway: overview series keys', JSON.stringify(seriesKeys) === JSON.stringify(expectedKeys), seriesKeys);
  check(
    'gateway: overview series are labelled synthetic fixtures',
    (ov?.series ?? []).length === 3 &&
      ov.series.every(
        (series) =>
          typeof series.label === 'string' &&
          series.label.startsWith('SYNTHETIC FIXTURE') &&
          typeof series.notice === 'string' &&
          series.notice.includes('NOT CLOUDFLARE RADAR TELEMETRY'),
      ),
    (ov?.series ?? []).map((series) => series.label),
  );

  const provenanceRows = ov?.provenance ?? [];
  const provenanceSources = {};
  for (const row of provenanceRows) {
    provenanceSources[row.source] = (provenanceSources[row.source] ?? 0) + 1;
  }
  check(
    'gateway: provenance sources',
    sameCounts(provenanceSources, { nexus_processor: 1, synthetic_test_fixture: 7 }),
    provenanceSources,
  );
  check(
    'gateway: aggregate notice is present',
    typeof ov?.notice === 'string' && ov.notice.includes('Live aggregate public threat telemetry'),
    ov?.notice,
  );

  const outage = ov?.outages?.[0];
  const bgpEvent = ov?.bgp_events?.[0];
  check(
    'gateway: outage fixture is labelled synthetic',
    ov?.outages?.length === 1 && typeof outage?.description === 'string' && outage.description.includes('SYNTHETIC'),
    outage?.description ?? null,
  );
  check(
    'gateway: BGP event fixture is labelled synthetic',
    ov?.bgp_events?.length === 1 &&
      typeof bgpEvent?.description === 'string' &&
      bgpEvent.description.includes('SYNTHETIC'),
    bgpEvent?.description ?? null,
  );

  const anomaly = ov?.anomalies?.[0];
  check(
    'gateway: overview exposes the critical L7 anomaly',
    ov?.anomalies?.length === 1 &&
      anomaly?.severity === 'critical' &&
      anomaly?.series_key === 'attacks.layer7.requests.global' &&
      Number(anomaly?.observed) === 5000 &&
      Number(anomaly?.modified_z) > 100,
    anomaly
      ? {
          severity: anomaly.severity,
          series_key: anomaly.series_key,
          observed: anomaly.observed,
          modified_z: anomaly.modified_z,
        }
      : null,
  );

  const seriesKey = 'attacks.layer7.requests.global';
  const seriesRes = await fetchJson(`/api/v1/series/${seriesKey}?limit=5000`);
  const points = Array.isArray(seriesRes.body?.points) ? seriesRes.body.points : [];
  const values = points.map((point) => Number(point.value));
  check(
    'gateway: L7 series returns 24 points including the injected outlier',
    seriesRes.res.status === 200 &&
      seriesRes.body?.series_key === seriesKey &&
      Number(seriesRes.body?.count) === 24 &&
      points.length === 24 &&
      Math.max(...values) === 5000,
    {
      status: seriesRes.res.status,
      count: seriesRes.body?.count,
      points: points.length,
      max: values.length ? Math.max(...values) : null,
    },
  );

  const replayRes = await fetchJson('/api/v1/replay?limit=100');
  const replayRows = Array.isArray(replayRes.body?.rows) ? replayRes.body.rows : [];
  check(
    'gateway: replay returns 8 stored snapshots',
    replayRes.res.status === 200 && replayRows.length === 8,
    { status: replayRes.res.status, rows: replayRows.length },
  );

  const arrowRes = await fetch(`${GATEWAY_URL}/api/v1/export/series.arrow?key=${encodeURIComponent(seriesKey)}`);
  const arrowBytes = new Uint8Array(await arrowRes.arrayBuffer());
  const firstHex = [...arrowBytes.slice(0, 8)].map((byte) => byte.toString(16).padStart(2, '0')).join(' ');
  const arrowMagicOk =
    arrowBytes.byteLength >= 8 &&
    arrowBytes[0] === 0xff &&
    arrowBytes[1] === 0xff &&
    arrowBytes[2] === 0xff &&
    arrowBytes[3] === 0xff;
  check(
    'gateway: ArrowStream export returns IPC stream bytes',
    arrowRes.status === 200 &&
      (arrowRes.headers.get('content-type') ?? '').includes('application/vnd.apache.arrow.stream') &&
      arrowMagicOk,
    {
      status: arrowRes.status,
      contentType: arrowRes.headers.get('content-type'),
      bytes: arrowBytes.byteLength,
      firstHex,
    },
  );

  const badSeries = await fetch(`${GATEWAY_URL}/api/v1/series/not.allowlisted`);
  check('gateway: unknown series key rejected with 400', badSeries.status === 400, badSeries.status);
  const badArrow = await fetch(`${GATEWAY_URL}/api/v1/export/series.arrow?key=bad.key`);
  check('gateway: unknown Arrow series key rejected with 400', badArrow.status === 400, badArrow.status);
  const missing = await fetch(`${GATEWAY_URL}/api/v1/no-such-route`);
  check('gateway: unknown route returns 404', missing.status === 404, missing.status);
  const options = await fetch(`${GATEWAY_URL}/api/v1/overview`, { method: 'OPTIONS' });
  check(
    'gateway: OPTIONS returns 204 with CORS',
    options.status === 204 && options.headers.get('access-control-allow-origin') === '*',
    { status: options.status, cors: options.headers.get('access-control-allow-origin') },
  );
}

async function main() {
  await waitForServices();
  try {
    await verifyDatabase();
  } catch (error) {
    check('db: verification queries completed', false, String(error?.message ?? error));
  }
  try {
    await verifyGateway();
  } catch (error) {
    check('gateway: verification requests completed', false, String(error?.message ?? error));
  }

  const failed = results.filter((result) => !result.ok);
  console.log(
    JSON.stringify({
      label: 'synthetic_fixture_integration',
      timestamp_utc: new Date().toISOString(),
      gateway_url: GATEWAY_URL,
      clickhouse_url: CLICKHOUSE_URL,
      fixture_database: FIXTURE_DB,
      snapshots: dbSnapshotTotal,
      overview: overviewCounts,
      passed: results.length - failed.length,
      failed: failed.length,
    }),
  );
  process.exit(failed.length === 0 ? 0 : 1);
}

main().catch((error) => {
  console.error('verify-integration failed:', error);
  process.exit(1);
});
