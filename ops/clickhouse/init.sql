-- NEXUS ClickHouse schema (v0.1). Authoritative DDL for docs/architecture.md §5.
-- Apply with: clickhouse-client --multiquery < ops/clickhouse/init.sql
-- All times are UTC DateTime64(3). ReplacingMergeTree(ingested_at) makes
-- redeliveries and repeated polls idempotent at merge time; queries use FINAL
-- where exact deduplicated reads are required.

CREATE DATABASE IF NOT EXISTS nexus;

CREATE TABLE IF NOT EXISTS nexus.snapshots
(
    event_id       String,
    kind           LowCardinality(String),
    scope          String,
    observed_at    DateTime64(3, 'UTC'),
    fetched_at     DateTime64(3, 'UTC'),
    source         LowCardinality(String),
    source_url     String,
    schema_version UInt16,
    payload        String,
    ingested_at    DateTime64(3, 'UTC')
)
ENGINE = ReplacingMergeTree(ingested_at)
PARTITION BY toYYYYMM(fetched_at)
ORDER BY (kind, scope, fetched_at);

CREATE TABLE IF NOT EXISTS nexus.series_points
(
    series_key     LowCardinality(String),
    kind           LowCardinality(String),
    ts             DateTime64(3, 'UTC'),
    value          Float64,
    unit           LowCardinality(String),
    source         LowCardinality(String),
    source_url     String,
    fetched_at     DateTime64(3, 'UTC'),
    observed_at    DateTime64(3, 'UTC'),
    schema_version UInt16,
    event_id       String,
    ingested_at    DateTime64(3, 'UTC')
)
ENGINE = ReplacingMergeTree(ingested_at)
PARTITION BY toYYYYMM(ts)
ORDER BY (series_key, ts);

CREATE TABLE IF NOT EXISTS nexus.anomalies
(
    id              String,
    series_key      LowCardinality(String),
    ts              DateTime64(3, 'UTC'),
    observed        Float64,
    baseline_median Float64,
    baseline_mad    Float64,
    modified_z      Float64,
    delta_pct       Float64,
    severity        LowCardinality(String),
    direction       LowCardinality(String),
    method          LowCardinality(String),
    window_size     UInt16,
    detected_at     DateTime64(3, 'UTC'),
    schema_version  UInt16,
    ingested_at     DateTime64(3, 'UTC')
)
ENGINE = ReplacingMergeTree(ingested_at)
PARTITION BY toYYYYMM(ts)
ORDER BY (series_key, ts);
