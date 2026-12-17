//! ClickHouse row serialization for `JSONEachRow` HTTP inserts.
//!
//! The authoritative DDL lives in `ops/clickhouse/init.sql`. These helpers
//! produce rows whose keys match that DDL exactly; no SQL from external input
//! is interpolated anywhere in the Rust services.

use crate::model::{Anomaly, SeriesSnapshot};
use crate::protocol::{EnvelopeKind, TelemetryEnvelope};
use chrono::{DateTime, Utc};
use serde_json::{json, Value};
use thiserror::Error;

#[derive(Debug, Error, Clone, PartialEq, Eq)]
pub enum ClickHouseRowError {
    #[error("payload_json is not valid JSON for {0}: {1}")]
    InvalidPayload(&'static str, String),
    #[error("series snapshot payload does not match envelope series_key")]
    SeriesKeyMismatch,
    #[error("envelope kind {0:?} does not map to a ClickHouse snapshot kind")]
    UnmappedKind(EnvelopeKind),
}

/// Format epoch milliseconds as a ClickHouse `DateTime64(3, 'UTC')` literal in
/// `YYYY-MM-DD HH:MM:SS.mmm` form.
pub fn ch_datetime_ms(ms: u64) -> String {
    let millis = i64::try_from(ms).unwrap_or(i64::MAX);
    match DateTime::<Utc>::from_timestamp_millis(millis) {
        Some(timestamp) => timestamp.format("%Y-%m-%d %H:%M:%S%.3f").to_string(),
        None => "1970-01-01 00:00:00.000".to_string(),
    }
}

/// Parse the series snapshot carried by a series envelope.
pub fn series_snapshot_from_envelope(envelope: &TelemetryEnvelope) -> Result<SeriesSnapshot, ClickHouseRowError> {
    if !envelope.kind.is_series() {
        return Err(ClickHouseRowError::UnmappedKind(envelope.kind));
    }
    let snapshot: SeriesSnapshot = serde_json::from_str(&envelope.payload_json).map_err(|error| {
        ClickHouseRowError::InvalidPayload("series", error.to_string())
    })?;
    if snapshot.series_key != envelope.series_key {
        return Err(ClickHouseRowError::SeriesKeyMismatch);
    }
    Ok(snapshot)
}

/// Map an envelope to its ClickHouse snapshot `(kind, scope)` per contract §5.
/// `Status` envelopes are diagnostic and intentionally not stored.
pub fn snapshot_kind_scope(envelope: &TelemetryEnvelope) -> Option<(&'static str, String)> {
    match envelope.kind {
        EnvelopeKind::AttackL3 | EnvelopeKind::AttackL7 | EnvelopeKind::BgpUpdates => {
            Some(("series", envelope.series_key.clone()))
        }
        EnvelopeKind::Geo => Some(("geo", "global".to_string())),
        EnvelopeKind::Flows => Some(("flows", "global".to_string())),
        EnvelopeKind::Outages => Some(("outages", "global".to_string())),
        EnvelopeKind::BgpEvents => Some(("bgp_events", "global".to_string())),
        EnvelopeKind::Anomalies => {
            let ts = serde_json::from_str::<Anomaly>(&envelope.payload_json)
                .map(|anomaly| anomaly.ts)
                .unwrap_or(envelope.observed_at_ms);
            Some(("anomalies", format!("{}:{ts}", envelope.series_key)))
        }
        EnvelopeKind::Status => None,
    }
}

/// Row for `nexus.snapshots`.
pub fn make_snapshot_row(envelope: &TelemetryEnvelope, ingested_at_ms: u64) -> Option<Value> {
    let (kind, scope) = snapshot_kind_scope(envelope)?;
    Some(json!({
        "event_id": envelope.event_id,
        "kind": kind,
        "scope": scope,
        "observed_at": ch_datetime_ms(envelope.observed_at_ms),
        "fetched_at": ch_datetime_ms(envelope.fetched_at_ms),
        "source": envelope.source,
        "source_url": envelope.source_url,
        "schema_version": envelope.schema_version,
        "payload": envelope.payload_json,
        "ingested_at": ch_datetime_ms(ingested_at_ms),
    }))
}

/// Rows for `nexus.series_points` from a series envelope and snapshot.
pub fn make_series_point_rows(
    envelope: &TelemetryEnvelope,
    snapshot: &SeriesSnapshot,
    ingested_at_ms: u64,
) -> Vec<Value> {
    snapshot
        .points
        .iter()
        .filter(|point| point.value.is_finite())
        .map(|point| {
            json!({
                "series_key": snapshot.series_key,
                "kind": snapshot.kind,
                "ts": ch_datetime_ms(point.ts),
                "value": point.value,
                "unit": snapshot.unit,
                "source": envelope.source,
                "source_url": envelope.source_url,
                "fetched_at": ch_datetime_ms(envelope.fetched_at_ms),
                "observed_at": ch_datetime_ms(envelope.observed_at_ms),
                "schema_version": envelope.schema_version,
                "event_id": envelope.event_id,
                "ingested_at": ch_datetime_ms(ingested_at_ms),
            })
        })
        .collect()
}

/// Row for `nexus.anomalies`.
pub fn make_anomaly_row(anomaly: &Anomaly, schema_version: u16, ingested_at_ms: u64) -> Value {
    json!({
        "id": anomaly.id,
        "series_key": anomaly.series_key,
        "ts": ch_datetime_ms(anomaly.ts),
        "observed": anomaly.observed,
        "baseline_median": anomaly.baseline_median,
        "baseline_mad": anomaly.baseline_mad,
        "modified_z": anomaly.modified_z,
        "delta_pct": anomaly.delta_pct,
        "severity": anomaly.severity,
        "direction": anomaly.direction,
        "method": anomaly.method,
        "window_size": anomaly.window_size,
        "detected_at": ch_datetime_ms(anomaly.detected_at),
        "schema_version": schema_version,
        "ingested_at": ch_datetime_ms(ingested_at_ms),
    })
}

/// Serialize rows as newline-delimited JSON for `FORMAT JSONEachRow`.
pub fn json_lines(rows: &[Value]) -> Result<String, ClickHouseRowError> {
    let mut output = String::new();
    for row in rows {
        let line = serde_json::to_string(row)
            .map_err(|error| ClickHouseRowError::InvalidPayload("clickhouse_row", error.to_string()))?;
        output.push_str(&line);
        output.push('\n');
    }
    Ok(output)
}

/// Escape a string as a ClickHouse single-quoted SQL literal. Used only for
/// allowlisted constant queries and tests; request input is never inserted
/// into SQL by the Rust services.
pub fn escape_sql_string(value: &str) -> String {
    value.replace('\'', "''")
}

pub fn quote_sql_literal(value: &str) -> String {
    format!("'{}'", escape_sql_string(value))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::cloudflare::{
        self, LAYER7_SPEC,
    };
    use crate::model::TelemetryPoint;

    fn ms(iso: &str) -> u64 {
        cloudflare::parse_iso_ms(iso).unwrap()
    }

    fn fixture_envelope() -> TelemetryEnvelope {
        let fixture = serde_json::json!({
            "success": true,
            "result": {
                "meta": {
                    "aggInterval": "ONE_HOUR",
                    "confidenceInfo": {"level": 5},
                    "dateRange": [{"startTime": "2026-12-16T13:00:00Z", "endTime": "2026-12-17T12:00:00Z"}],
                    "lastUpdated": "2026-12-17T12:05:00Z",
                    "normalization": "RAW_VALUES",
                    "units": [{"name": "*", "value": "requests"}]
                },
                "serie_0": {
                    "timestamps": ["2026-12-17T11:00:00Z", "2026-12-17T12:00:00Z"],
                    "values": ["10", "20.5"]
                }
            }
        });
        let snapshot = cloudflare::parse_timeseries_response(
            &fixture,
            &LAYER7_SPEC,
            "https://example.invalid/radar/attacks/layer7/timeseries",
            ms("2026-12-17T13:00:00Z"),
        )
        .expect("parse");
        cloudflare::build_series_envelope(&LAYER7_SPEC, &snapshot).expect("envelope")
    }

    #[test]
    fn datetime_format_is_utc_with_millis() {
        assert_eq!(ch_datetime_ms(0), "1970-01-01 00:00:00.000");
        assert_eq!(
            ch_datetime_ms(ms("2026-12-17T13:00:00.123Z")),
            "2026-12-17 13:00:00.123"
        );
    }

    #[test]
    fn snapshot_row_has_exact_columns_for_series_and_arrays() {
        let envelope = fixture_envelope();
        let ingested = ms("2026-12-17T13:00:01Z");
        let row = make_snapshot_row(&envelope, ingested).expect("series snapshot row");
        let object = row.as_object().unwrap();
        let expected_keys: Vec<&str> = vec![
            "event_id", "kind", "scope", "observed_at", "fetched_at", "source", "source_url",
            "schema_version", "payload", "ingested_at",
        ];
        assert_eq!(object.len(), expected_keys.len());
        for key in expected_keys {
            assert!(object.contains_key(key), "missing {key}");
        }
        assert_eq!(row["kind"], "series");
        assert_eq!(row["scope"], "attacks.layer7.requests.global");
        assert_eq!(row["fetched_at"], "2026-12-17 13:00:00.000");
        assert_eq!(row["observed_at"], "2026-12-17 12:00:00.000");
        assert_eq!(row["schema_version"], 1);
        assert_eq!(row["source"], "cloudflare_radar");
        assert_eq!(row["ingested_at"], "2026-12-17 13:00:01.000");
        assert_eq!(row["payload"], envelope.payload_json);

        let geo = TelemetryEnvelope::new(
            EnvelopeKind::Geo, "global", 5, 5, "u", 0, 0, "geo", "Geo", "%", "[]".into(), vec![],
        );
        let geo_row = make_snapshot_row(&geo, ingested).expect("geo row");
        assert_eq!(geo_row["kind"], "geo");
        assert_eq!(geo_row["scope"], "global");

        let flows = TelemetryEnvelope::new(
            EnvelopeKind::Flows, "global", 5, 5, "u", 0, 0, "flows", "Flows", "%", "[]".into(), vec![],
        );
        assert_eq!(make_snapshot_row(&flows, ingested).unwrap()["kind"], "flows");

        let status = cloudflare::build_status_envelope("feed", Some("err"), 5, "u");
        assert!(make_snapshot_row(&status, ingested).is_none());
    }

    #[test]
    fn series_point_rows_cover_every_finite_point() {
        let envelope = fixture_envelope();
        let snapshot = series_snapshot_from_envelope(&envelope).expect("snapshot");
        let rows = make_series_point_rows(&envelope, &snapshot, ms("2026-12-17T13:00:01Z"));
        assert_eq!(rows.len(), 2);
        let expected_keys: Vec<&str> = vec![
            "series_key", "kind", "ts", "value", "unit", "source", "source_url", "fetched_at",
            "observed_at", "schema_version", "event_id", "ingested_at",
        ];
        assert_eq!(rows[0].as_object().unwrap().len(), expected_keys.len());
        for key in expected_keys {
            assert!(rows[0].as_object().unwrap().contains_key(key), "missing {key}");
        }
        assert_eq!(rows[0]["series_key"], "attacks.layer7.requests.global");
        assert_eq!(rows[0]["kind"], "attack_l7");
        assert_eq!(rows[0]["ts"], "2026-12-17 11:00:00.000");
        assert_eq!(rows[0]["value"], 10.0);
        assert_eq!(rows[1]["value"], 20.5);
        assert_eq!(rows[0]["unit"], "requests");
        assert_eq!(rows[0]["source"], "cloudflare_radar");
    }

    #[test]
    fn anomaly_rows_and_lines_are_well_formed() {
        let anomaly = Anomaly {
            id: "abc123".into(),
            series_key: "attacks.layer7.requests.global".into(),
            ts: ms("2026-12-17T12:00:00Z"),
            observed: 400.0,
            baseline_median: 100.0,
            baseline_mad: 1.5,
            modified_z: 134.9,
            delta_pct: 300.0,
            severity: "critical".into(),
            direction: "above".into(),
            method: "modified_z_score_mad".into(),
            window_size: 10,
            detected_at: ms("2026-12-17T13:00:01Z"),
        };
        let row = make_anomaly_row(&anomaly, crate::protocol::CURRENT_SCHEMA_VERSION, ms("2026-12-17T13:00:02Z"));
        assert_eq!(row["id"], "abc123");
        assert_eq!(row["ts"], "2026-12-17 12:00:00.000");
        assert_eq!(row["detected_at"], "2026-12-17 13:00:01.000");
        assert_eq!(row["ingested_at"], "2026-12-17 13:00:02.000");
        assert_eq!(row["window_size"], 10);
        assert_eq!(row["modified_z"], 134.9);

        let lines = json_lines(&[row.clone(), row]).expect("lines");
        assert_eq!(lines.lines().count(), 2);
        assert!(lines.ends_with('\n'));
        let parsed: Value = serde_json::from_str(lines.lines().next().unwrap()).unwrap();
        assert_eq!(parsed["severity"], "critical");

        let envelope = cloudflare::build_anomaly_envelope(&anomaly, "https://example.invalid/series").expect("anomaly env");
        assert_eq!(envelope.kind, EnvelopeKind::Anomalies);
        assert_eq!(envelope.event_id, "abc123");
        // Derived anomalies must be attributed to the processor, not to the
        // upstream telemetry source.
        assert_eq!(envelope.source, "nexus_processor");
        let (kind, scope) = snapshot_kind_scope(&envelope).expect("anomaly snapshot mapping");
        assert_eq!(kind, "anomalies");
        assert_eq!(
            scope,
            format!("attacks.layer7.requests.global:{}", ms("2026-12-17T12:00:00Z"))
        );
    }

    #[test]
    fn series_payload_mismatch_is_rejected() {
        let mut envelope = fixture_envelope();
        envelope.series_key = "attacks.layer3.bytes.global".into();
        assert_eq!(
            series_snapshot_from_envelope(&envelope),
            Err(ClickHouseRowError::SeriesKeyMismatch)
        );
        let mut bad = fixture_envelope();
        bad.payload_json = "not json".into();
        assert!(matches!(
            series_snapshot_from_envelope(&bad),
            Err(ClickHouseRowError::InvalidPayload("series", _))
        ));
    }

    #[test]
    fn sql_literal_escaping_is_correct() {
        assert_eq!(escape_sql_string("O'Hare"), "O''Hare");
        assert_eq!(quote_sql_literal("a'b"), "'a''b'");
        assert_eq!(quote_sql_literal("plain"), "'plain'");
    }

    #[test]
    fn non_finite_points_are_not_emitted() {
        let envelope = fixture_envelope();
        let mut snapshot = series_snapshot_from_envelope(&envelope).expect("snapshot");
        snapshot.points.push(TelemetryPoint { ts: 1, value: f64::NAN });
        snapshot.points.push(TelemetryPoint { ts: 2, value: f64::INFINITY });
        let rows = make_series_point_rows(&envelope, &snapshot, 1);
        assert_eq!(rows.len(), 2);
    }
}
