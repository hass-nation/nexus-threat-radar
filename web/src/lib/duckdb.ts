// DuckDB-Wasm client-side SQL console. Initialised lazily by the SQL overlay;
// tables are built only from rows already returned by the gateway. Nothing is
// sent back to the backend.

import * as duckdb from '@duckdb/duckdb-wasm';
import duckdbMvpWasm from '@duckdb/duckdb-wasm/dist/duckdb-mvp.wasm?url';
import duckdbMvpWorker from '@duckdb/duckdb-wasm/dist/duckdb-browser-mvp.worker.js?url';
import duckdbEhWasm from '@duckdb/duckdb-wasm/dist/duckdb-eh.wasm?url';
import duckdbEhWorker from '@duckdb/duckdb-wasm/dist/duckdb-browser-eh.worker.js?url';
import { summarizeBgpEvent } from './format';
import type { Overview } from './types';

export type SqlRow = Record<string, string | number | boolean | null>;

export interface SqlTableBundle {
  series: SqlRow[];
  geo: SqlRow[];
  flows: SqlRow[];
  outages: SqlRow[];
  bgp_events: SqlRow[];
  anomalies: SqlRow[];
  provenance: SqlRow[];
}

export const SQL_TABLE_NAMES = [
  'series',
  'geo',
  'flows',
  'outages',
  'bgp_events',
  'anomalies',
  'provenance',
] as const;

export type SqlTableName = (typeof SQL_TABLE_NAMES)[number];

export const DEFAULT_SQL_QUERY = `SELECT
  series_key,
  count(*) AS points,
  round(min(value), 2) AS min_value,
  round(max(value), 2) AS max_value,
  any_value(unit) AS unit
FROM series
GROUP BY series_key
ORDER BY points DESC;`;

export const SQL_PRESETS: Array<{ label: string; sql: string }> = [
  { label: 'SERIES SUMMARY', sql: DEFAULT_SQL_QUERY },
  {
    label: 'TOP ORIGIN COUNTRIES',
    sql: `SELECT layer, cc, name, round(value, 3) AS share_pct
FROM geo
WHERE direction = 'origin'
ORDER BY layer, value DESC;`,
  },
  {
    label: 'L7 FLOW PAIRS',
    sql: `SELECT origin_cc, target_cc, round(value, 3) AS share_pct
FROM flows
ORDER BY value DESC
LIMIT 20;`,
  },
  {
    label: 'OUTAGES BY CAUSE',
    sql: `SELECT coalesce(outage_cause, 'UNSPECIFIED') AS cause, count(*) AS n
FROM outages
GROUP BY 1
ORDER BY n DESC;`,
  },
  {
    label: 'ANOMALY DISTRIBUTION',
    sql: `SELECT series_key, severity, count(*) AS n, round(max(abs(modified_z)), 2) AS peak_z
FROM anomalies
GROUP BY series_key, severity
ORDER BY n DESC;`,
  },
];

const EMPTY_TABLE_DDL: Record<SqlTableName, string> = {
  series: `CREATE TABLE series (
    series_key VARCHAR, kind VARCHAR, label VARCHAR, layer VARCHAR, unit VARCHAR,
    agg_interval VARCHAR, normalization VARCHAR, ts BIGINT, value DOUBLE,
    fetched_at BIGINT, observed_at BIGINT, confidence INTEGER, source VARCHAR, source_url VARCHAR
  )`,
  geo: `CREATE TABLE geo (
    cc VARCHAR, name VARCHAR, layer VARCHAR, direction VARCHAR, value DOUBLE,
    unit VARCHAR, lat DOUBLE, lon DOUBLE, h3_r2 VARCHAR, h3_r3 VARCHAR, h3_r4 VARCHAR
  )`,
  flows: `CREATE TABLE flows (
    layer VARCHAR, origin_cc VARCHAR, origin_name VARCHAR, target_cc VARCHAR,
    target_name VARCHAR, value DOUBLE, unit VARCHAR, origin_lat DOUBLE,
    origin_lon DOUBLE, target_lat DOUBLE, target_lon DOUBLE
  )`,
  outages: `CREATE TABLE outages (
    id VARCHAR, event_type VARCHAR, scope VARCHAR, description VARCHAR,
    locations VARCHAR, asns VARCHAR, start_date VARCHAR, end_date VARCHAR,
    outage_cause VARCHAR, outage_type VARCHAR, data_source VARCHAR, linked_url VARCHAR
  )`,
  bgp_events: `CREATE TABLE bgp_events (event_category VARCHAR, raw_json VARCHAR)`,
  anomalies: `CREATE TABLE anomalies (
    id VARCHAR, series_key VARCHAR, ts BIGINT, observed DOUBLE, baseline_median DOUBLE,
    baseline_mad DOUBLE, modified_z DOUBLE, delta_pct DOUBLE, severity VARCHAR,
    direction VARCHAR, method VARCHAR, window_size INTEGER, detected_at BIGINT
  )`,
  provenance: `CREATE TABLE provenance (
    kind VARCHAR, series_key VARCHAR, source VARCHAR, source_url VARCHAR,
    fetched_at BIGINT, observed_at BIGINT, confidence INTEGER, age_ms BIGINT, stale BOOLEAN
  )`,
};

/** Flatten the overview into scalar tables understood by DuckDB-Wasm. */
export function buildSqlTables(overview: Overview): SqlTableBundle {
  const tables: SqlTableBundle = {
    series: [],
    geo: [],
    flows: [],
    outages: [],
    bgp_events: [],
    anomalies: [],
    provenance: [],
  };

  for (const s of overview.series) {
    for (const p of s.points) {
      tables.series.push({
        series_key: s.series_key,
        kind: s.kind,
        label: s.label,
        layer: s.layer,
        unit: s.unit,
        agg_interval: s.agg_interval,
        normalization: s.normalization,
        ts: p.ts,
        value: p.value,
        fetched_at: s.fetched_at,
        observed_at: s.observed_at,
        confidence: s.confidence,
        source: s.source,
        source_url: s.source_url,
      });
    }
  }

  for (const g of overview.geo) {
    tables.geo.push({
      cc: g.cc,
      name: g.name,
      layer: g.layer,
      direction: g.direction,
      value: g.value,
      unit: g.unit,
      lat: g.lat,
      lon: g.lon,
      h3_r2: g.h3_r2,
      h3_r3: g.h3_r3,
      h3_r4: g.h3_r4,
    });
  }

  for (const f of overview.flows) {
    tables.flows.push({
      layer: f.layer,
      origin_cc: f.origin_cc,
      origin_name: f.origin_name,
      target_cc: f.target_cc,
      target_name: f.target_name,
      value: f.value,
      unit: f.unit,
      origin_lat: f.origin_lat,
      origin_lon: f.origin_lon,
      target_lat: f.target_lat,
      target_lon: f.target_lon,
    });
  }

  for (const o of overview.outages) {
    tables.outages.push({
      id: o.id,
      event_type: o.event_type,
      scope: o.scope,
      description: o.description,
      locations: o.locations.join(', '),
      asns: o.asns.join(', '),
      start_date: o.start_date,
      end_date: o.end_date,
      outage_cause: o.outage_cause,
      outage_type: o.outage_type,
      data_source: o.data_source,
      linked_url: o.linked_url,
    });
  }

  for (const e of overview.bgp_events) {
    const summary = summarizeBgpEvent(e);
    tables.bgp_events.push({
      event_category: summary.category,
      raw_json: JSON.stringify(e),
    });
  }

  for (const a of overview.anomalies) {
    tables.anomalies.push({
      id: a.id,
      series_key: a.series_key,
      ts: a.ts,
      observed: a.observed,
      baseline_median: a.baseline_median,
      baseline_mad: a.baseline_mad,
      modified_z: a.modified_z,
      delta_pct: a.delta_pct,
      severity: a.severity,
      direction: a.direction,
      method: a.method,
      window_size: a.window_size,
      detected_at: a.detected_at,
    });
  }

  for (const p of overview.provenance) {
    tables.provenance.push({
      kind: p.kind,
      series_key: p.series_key ?? null,
      source: p.source,
      source_url: p.source_url ?? null,
      fetched_at: p.fetched_at ?? null,
      observed_at: p.observed_at ?? null,
      confidence: p.confidence ?? null,
      age_ms: p.age_ms ?? null,
      stale: p.stale ?? null,
    });
  }

  return tables;
}

export interface SqlTableLoad {
  counts: Record<SqlTableName, number>;
  elapsedMs: number;
}

export interface SqlQueryResult {
  columns: string[];
  rows: Array<Record<string, string>>;
  /** Rows shown in `rows` (capped for display). */
  shown: number;
  /** Total rows returned by DuckDB. */
  totalRows: number;
  truncated: boolean;
  elapsedMs: number;
}

export interface DuckDbInfo {
  version: string;
  bundle: string;
}

const MAX_DISPLAY_ROWS = 250;

function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}

function formatCell(value: unknown): string {
  if (value === null || value === undefined) return 'NULL';
  if (typeof value === 'bigint') return value.toString();
  if (value instanceof Date) return value.toISOString();
  if (typeof value === 'number' || typeof value === 'boolean' || typeof value === 'string') {
    return String(value);
  }
  if (ArrayBuffer.isView(value)) {
    return `[${value.constructor.name} ${value.byteLength}b]`;
  }
  if (Array.isArray(value)) {
    try {
      return JSON.stringify(value, (_k, v) => (typeof v === 'bigint' ? v.toString() : v));
    } catch {
      return '[array]';
    }
  }
  if (typeof value === 'object') {
    try {
      return JSON.stringify(value, (_k, v) => (typeof v === 'bigint' ? v.toString() : v));
    } catch {
      return String(value);
    }
  }
  return String(value);
}

export class DuckDbSession {
  private db: duckdb.AsyncDuckDB | null = null;
  private conn: duckdb.AsyncDuckDBConnection | null = null;
  private initPromise: Promise<void> | null = null;
  private info: DuckDbInfo | null = null;

  getInfo(): DuckDbInfo | null {
    return this.info ? { ...this.info } : null;
  }

  get isReady(): boolean {
    return this.conn !== null;
  }

  async init(): Promise<void> {
    if (this.conn) return;
    if (this.initPromise) return this.initPromise;
    this.initPromise = this.initialize().catch((error: unknown) => {
      this.initPromise = null;
      throw new Error(`DuckDB-Wasm init failed: ${errorMessage(error)}`);
    });
    return this.initPromise;
  }

  private async initialize(): Promise<void> {
    if (typeof Worker === 'undefined') throw new Error('Web Workers are unavailable in this context');
    const bundles: duckdb.DuckDBBundles = {
      mvp: { mainModule: duckdbMvpWasm, mainWorker: duckdbMvpWorker },
      eh: { mainModule: duckdbEhWasm, mainWorker: duckdbEhWorker },
    };
    const instantiate = async (bundle: duckdb.DuckDBBundle): Promise<duckdb.AsyncDuckDB> => {
      if (!bundle.mainWorker) throw new Error('DuckDB-Wasm did not provide a worker URL');
      const worker = new Worker(bundle.mainWorker);
      const db = new duckdb.AsyncDuckDB(new duckdb.VoidLogger(), worker);
      await db.instantiate(bundle.mainModule, bundle.pthreadWorker);
      return db;
    };
    let selected: duckdb.DuckDBBundle;
    let db: duckdb.AsyncDuckDB;
    let usedBundle = 'eh';
    try {
      selected = await duckdb.selectBundle(bundles);
    } catch {
      selected = await duckdb.selectBundle({ mvp: bundles.mvp });
    }
    try {
      db = await instantiate(selected);
      usedBundle = selected.mainWorker?.includes('eh') ? 'eh' : 'mvp';
    } catch {
      // EH needs SharedArrayBuffer (COOP/COEP), which static hosts such as
      // GitHub Pages cannot set; retry once with the single-threaded MVP
      // bundle on a fresh worker/DB instead of failing the SQL console.
      const mvp = await duckdb.selectBundle({ mvp: bundles.mvp });
      db = await instantiate(mvp);
      usedBundle = 'mvp';
    }
    const conn = await db.connect();
    let version = 'unknown';
    try {
      version = await db.getVersion();
    } catch {
      version = 'unknown';
    }
    this.db = db;
    this.conn = conn;
    this.info = {
      version,
      bundle: usedBundle,
    };
  }

  /** Replace all local analytical tables with the rows of `overview`. */
  async reload(overview: Overview): Promise<SqlTableLoad> {
    await this.init();
    const db = this.db;
    const conn = this.conn;
    if (!db || !conn) throw new Error('DuckDB-Wasm is not connected');
    const started = performance.now();
    const tables = buildSqlTables(overview);
    const counts = {} as Record<SqlTableName, number>;

    for (const name of SQL_TABLE_NAMES) {
      const rows = tables[name];
      counts[name] = rows.length;
      await conn.query(`DROP TABLE IF EXISTS "${name}"`);
      if (rows.length === 0) {
        await conn.query(EMPTY_TABLE_DDL[name]);
        continue;
      }
      const file = `nexus_${name}.json`;
      await db.registerFileText(file, JSON.stringify(rows));
      try {
        await conn.insertJSONFromPath(file, { name, schema: 'main', create: true });
      } catch (error) {
        // Fall back to an explicit-schema insert for edge cases where JSON
        // type inference rejects an all-null or mixed column.
        await conn.query(EMPTY_TABLE_DDL[name]);
        try {
          await conn.insertJSONFromPath(file, { name, schema: 'main', create: false });
        } catch (fallbackError) {
          throw new Error(
            `could not load table ${name}: ${errorMessage(fallbackError)} (initial: ${errorMessage(error)})`,
          );
        }
      } finally {
        try {
          await db.dropFile(file);
        } catch {
          // Best-effort cleanup of the virtual file.
        }
      }
    }

    return { counts, elapsedMs: Math.round((performance.now() - started) * 10) / 10 };
  }

  async query(sql: string): Promise<SqlQueryResult> {
    const conn = this.conn;
    if (!conn) throw new Error('DuckDB-Wasm is not initialised');
    const started = performance.now();
    let table: Awaited<ReturnType<duckdb.AsyncDuckDBConnection['query']>>;
    try {
      table = await conn.query(sql);
    } catch (error) {
      throw new Error(errorMessage(error));
    }
    const elapsedMs = Math.round((performance.now() - started) * 10) / 10;
    const columns = table.schema.fields.map((field) => String(field.name));
    const totalRows = Number(table.numRows);
    const shownTable = table.slice(0, Math.min(MAX_DISPLAY_ROWS, totalRows));
    const arrowRows = shownTable.toArray();
    const rows = arrowRows.map((row) => {
      const record = row as unknown as Record<string, unknown>;
      const out: Record<string, string> = {};
      for (const column of columns) out[column] = formatCell(record[column]);
      return out;
    });
    return {
      columns,
      rows,
      shown: rows.length,
      totalRows: Number.isFinite(totalRows) ? totalRows : rows.length,
      truncated: totalRows > rows.length,
      elapsedMs,
    };
  }

  async dispose(): Promise<void> {
    const conn = this.conn;
    const db = this.db;
    this.conn = null;
    this.db = null;
    this.initPromise = null;
    this.info = null;
    try {
      await conn?.close();
    } catch {
      // Best-effort teardown.
    }
    try {
      await db?.terminate();
    } catch {
      // Best-effort teardown.
    }
  }
}
