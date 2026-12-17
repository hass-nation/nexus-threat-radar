//! Parsers and envelope builders for free, no-token public telemetry feeds.
//!
//! Sources:
//! - SANS ISC DShield daily attack summaries and top attack-source IPs
//! - RIPEstat BGP update activity for AS13335
//! - IODA outage alerts
//!
//! Values are copied or summed from the upstream JSON. No missing point is
//! interpolated and no synthetic value is produced here.

use crate::cloudflare::{
    build_geo_envelope, build_outages_envelope, build_series_envelope, parse_iso_ms, GeoGroup,
    RawTopLocation, SeriesSpec,
};
use crate::model::{Outage, SeriesSnapshot, TelemetryPoint, NOTICE};
use crate::protocol::{EnvelopeKind, TelemetryEnvelope};
use chrono::{DateTime, NaiveDate, SecondsFormat, TimeZone, Utc};
use serde_json::Value;
use std::collections::BTreeMap;
use thiserror::Error;

pub const DSHIELD_SOURCE: &str = "sans_isc_dshield";
pub const RIPESTAT_SOURCE: &str = "ripestat";
pub const IODA_SOURCE: &str = "ioda";

pub const DSHIELD_RECORDS_KEY: &str = "attacks.dshield.records.global";
pub const DSHIELD_SOURCES_KEY: &str = "attacks.dshield.sources.global";
pub const BGP_ACTIVITY_KEY: &str = "bgp.activity.as13335";

pub const DSHIELD_RECORDS_SPEC: SeriesSpec = SeriesSpec {
    envelope_kind: EnvelopeKind::AttackL3,
    series_key: DSHIELD_RECORDS_KEY,
    kind: "attack_l3",
    label: "DShield daily attack records",
    layer: "L3",
    default_unit: "records",
    path: "",
};

pub const DSHIELD_SOURCES_SPEC: SeriesSpec = SeriesSpec {
    envelope_kind: EnvelopeKind::AttackL7,
    series_key: DSHIELD_SOURCES_KEY,
    kind: "attack_sources",
    label: "DShield unique attack sources",
    layer: "L3",
    default_unit: "sources",
    path: "",
};

pub const BGP_ACTIVITY_SPEC: SeriesSpec = SeriesSpec {
    envelope_kind: EnvelopeKind::BgpUpdates,
    series_key: BGP_ACTIVITY_KEY,
    kind: "bgp_updates",
    label: "BGP announcements (AS13335, RIPE RIS)",
    layer: "BGP",
    default_unit: "updates",
    path: "",
};

#[derive(Debug, Error, Clone, PartialEq, Eq)]
pub enum FreeFeedError {
    #[error("malformed feed payload: {0}")]
    Malformed(String),
    #[error("feed returned an error: {0}")]
    Upstream(String),
    #[error("feed contained no usable rows")]
    Empty,
}

fn as_f64(value: Option<&Value>) -> Option<f64> {
    match value? {
        Value::Number(number) => number.as_f64(),
        Value::String(text) => text.trim().replace(',', "").parse::<f64>().ok(),
        _ => None,
    }
    .filter(|value| value.is_finite())
}

fn as_i64(value: Option<&Value>) -> Option<i64> {
    match value? {
        Value::Number(number) => number.as_i64(),
        Value::String(text) => text.trim().parse::<i64>().ok(),
        _ => None,
    }
}

fn as_str<'a>(value: Option<&'a Value>) -> Option<&'a str> {
    value.and_then(Value::as_str).map(str::trim).filter(|text| !text.is_empty())
}

fn day_start_ms(date: &str) -> Option<u64> {
    let day = NaiveDate::parse_from_str(date, "%Y-%m-%d").ok()?;
    let datetime = day.and_hms_opt(0, 0, 0)?;
    let millis = Utc.from_utc_datetime(&datetime).timestamp_millis();
    u64::try_from(millis).ok()
}

fn snapshot(
    spec: &SeriesSpec,
    unit: &str,
    points: Vec<TelemetryPoint>,
    fetched_at_ms: u64,
    source: &str,
    source_url: &str,
    agg_interval: &str,
    normalization: &str,
    date_start: Option<String>,
    date_end: Option<String>,
) -> SeriesSnapshot {
    let observed_at = points.last().map(|point| point.ts).unwrap_or(fetched_at_ms);
    SeriesSnapshot {
        series_key: spec.series_key.to_string(),
        kind: spec.kind.to_string(),
        label: spec.label.to_string(),
        layer: spec.layer.to_string(),
        unit: unit.to_string(),
        agg_interval: agg_interval.to_string(),
        normalization: normalization.to_string(),
        points,
        observed_at,
        fetched_at: fetched_at_ms,
        last_updated: fetched_at_ms,
        source: source.to_string(),
        source_url: source_url.to_string(),
        confidence: 0,
        date_start,
        date_end,
        notice: NOTICE.to_string(),
    }
}

/// Parse SANS ISC DShield daily summary rows and build the two live series
/// envelopes (daily attack records and unique attack sources).
pub fn dshield_daily_envelopes(
    payload: &Value,
    fetched_at_ms: u64,
    source_url: &str,
) -> Result<Vec<TelemetryEnvelope>, FreeFeedError> {
    let rows = payload
        .as_array()
        .ok_or_else(|| FreeFeedError::Malformed("DShield dailysummary is not an array".into()))?;

    let mut records = Vec::new();
    let mut sources = Vec::new();
    let mut dates: Vec<String> = Vec::new();
    for row in rows {
        let Some(date) = as_str(row.get("date")) else {
            continue;
        };
        let Some(ts) = day_start_ms(date) else {
            continue;
        };
        let mut added = false;
        if let Some(value) = as_f64(row.get("records")) {
            records.push(TelemetryPoint { ts, value });
            added = true;
        }
        if let Some(value) = as_f64(row.get("sources")) {
            sources.push(TelemetryPoint { ts, value });
            added = true;
        }
        if added {
            dates.push(date.to_string());
        }
    }
    if records.is_empty() && sources.is_empty() {
        return Err(FreeFeedError::Empty);
    }
    records.sort_by_key(|point| point.ts);
    sources.sort_by_key(|point| point.ts);
    let date_start = dates.first().cloned();
    let date_end = dates.last().cloned();

    let mut envelopes = Vec::new();
    if !records.is_empty() {
        let snap = snapshot(
            &DSHIELD_RECORDS_SPEC,
            "records",
            records,
            fetched_at_ms,
            DSHIELD_SOURCE,
            source_url,
            "1d",
            "daily attack records reported to DShield honeypots",
            date_start.clone(),
            date_end.clone(),
        );
        let mut envelope = build_series_envelope(&DSHIELD_RECORDS_SPEC, &snap)
            .map_err(|error| FreeFeedError::Malformed(error.to_string()))?;
        envelope.source = DSHIELD_SOURCE.to_string();
        envelopes.push(envelope);
    }
    if !sources.is_empty() {
        let snap = snapshot(
            &DSHIELD_SOURCES_SPEC,
            "sources",
            sources,
            fetched_at_ms,
            DSHIELD_SOURCE,
            source_url,
            "1d",
            "unique attacking source IPs reported to DShield honeypots",
            date_start,
            date_end,
        );
        let mut envelope = build_series_envelope(&DSHIELD_SOURCES_SPEC, &snap)
            .map_err(|error| FreeFeedError::Malformed(error.to_string()))?;
        envelope.source = DSHIELD_SOURCE.to_string();
        envelopes.push(envelope);
    }
    Ok(envelopes)
}

/// Parse the top DShield attack-source rows for the current UTC day.
pub fn parse_dshield_top_sources(
    payload: &Value,
    limit: usize,
) -> Result<Vec<(String, f64)>, FreeFeedError> {
    let rows = payload
        .as_array()
        .ok_or_else(|| FreeFeedError::Malformed("DShield source list is not an array".into()))?;
    let mut out = Vec::new();
    for row in rows {
        let Some(ip) = as_str(row.get("ip")) else {
            continue;
        };
        let Some(weight) = as_f64(row.get("attacks")) else {
            continue;
        };
        if weight > 0.0 {
            out.push((ip.to_string(), weight));
        }
        if out.len() >= limit {
            break;
        }
    }
    if out.is_empty() {
        return Err(FreeFeedError::Empty);
    }
    Ok(out)
}

/// Parse RIPEstat `bgp-update-activity` JSON into one BGP series envelope.
pub fn bgp_activity_envelope(
    payload: &Value,
    fetched_at_ms: u64,
    source_url: &str,
) -> Result<TelemetryEnvelope, FreeFeedError> {
    if as_str(payload.get("status")).is_some_and(|status| status != "ok") {
        return Err(FreeFeedError::Upstream(
            as_str(payload.get("message")).unwrap_or("RIPEstat status error").to_string(),
        ));
    }
    let data = payload
        .get("data")
        .ok_or_else(|| FreeFeedError::Malformed("RIPEstat response has no data object".into()))?;
    if data.as_object().is_none_or(|object| object.is_empty()) {
        return Err(FreeFeedError::Upstream("RIPEstat returned no data".into()));
    }
    let updates = data
        .get("updates")
        .and_then(Value::as_array)
        .ok_or_else(|| FreeFeedError::Malformed("RIPEstat data.updates is not an array".into()))?;

    let mut points = Vec::with_capacity(updates.len());
    for update in updates {
        let Some(start) = as_str(update.get("starttime")) else {
            continue;
        };
        let Some(ts) = parse_iso_ms(start) else {
            continue;
        };
        let announcements = as_f64(update.get("announcements")).unwrap_or(0.0);
        let withdrawals = as_f64(update.get("withdrawals")).unwrap_or(0.0);
        points.push(TelemetryPoint {
            ts,
            value: announcements + withdrawals,
        });
    }
    if points.is_empty() {
        return Err(FreeFeedError::Empty);
    }
    points.sort_by_key(|point| point.ts);

    let sampling_seconds = as_i64(data.get("sampling_period")).unwrap_or(600).max(1);
    let agg_interval = if sampling_seconds % 60 == 0 {
        format!("{}m", sampling_seconds / 60)
    } else {
        format!("{sampling_seconds}s")
    };
    let date_start = as_str(data.get("query_starttime")).map(str::to_string);
    let date_end = as_str(data.get("query_endtime")).map(str::to_string);
    let snap = snapshot(
        &BGP_ACTIVITY_SPEC,
        "updates",
        points,
        fetched_at_ms,
        RIPESTAT_SOURCE,
        source_url,
        &agg_interval,
        "announcements plus withdrawals observed by RIPE RIS for AS13335",
        date_start,
        date_end,
    );
    let mut envelope = build_series_envelope(&BGP_ACTIVITY_SPEC, &snap)
        .map_err(|error| FreeFeedError::Malformed(error.to_string()))?;
    envelope.source = RIPESTAT_SOURCE.to_string();
    Ok(envelope)
}

fn slug(text: &str) -> String {
    text.chars()
        .map(|ch| if ch.is_ascii_alphanumeric() { ch.to_ascii_lowercase() } else { '-' })
        .collect::<String>()
        .trim_matches('-')
        .to_string()
}

fn format_number(value: Option<f64>) -> String {
    match value {
        Some(number) => {
            if (number.fract()).abs() < f64::EPSILON {
                format!("{number:.0}")
            } else {
                format!("{number:.2}")
            }
        }
        None => "unknown".to_string(),
    }
}

fn parse_ioda_alert(item: &Value) -> Option<(i64, Outage)> {
    item.as_object()?;
    let datasource = as_str(item.get("datasource"))?;
    let entity = item.get("entity")?.as_object()?;
    let entity_type = as_str(entity.get("type"))?;
    let entity_code = as_str(entity.get("code"))?;
    let entity_name = as_str(entity.get("name")).unwrap_or(entity_code);
    let time = as_i64(item.get("time"))?;
    let start = DateTime::<Utc>::from_timestamp(time, 0)?;
    let level = as_str(item.get("level")).unwrap_or("alert");
    if level.eq_ignore_ascii_case("normal") {
        return None;
    }
    let condition = as_str(item.get("condition")).unwrap_or("condition not stated");
    let method = as_str(item.get("method")).unwrap_or("");
    let value = as_f64(item.get("value"));
    let history = as_f64(item.get("historyValue"));

    let mut locations = Vec::new();
    let mut asns = Vec::new();
    if entity_type == "asn" {
        if let Ok(asn) = entity_code.parse::<i64>() {
            asns.push(asn);
        }
    } else if entity_type == "country" && entity_code.len() == 2 {
        locations.push(entity_code.to_ascii_uppercase());
    } else if entity_type == "geoasn" {
        let parts: Vec<&str> = entity_code.split('-').collect();
        if let Some(first) = parts.first() {
            if let Ok(asn) = first.parse::<i64>() {
                asns.push(asn);
            }
        }
        if let Some(last) = parts.last() {
            if last.len() == 2 && last.chars().all(|ch| ch.is_ascii_alphabetic()) {
                locations.push(last.to_ascii_uppercase());
            }
        }
    }

    let description = format!(
        "{entity_name} {level} alert: {condition} (current {}, history {}, method {})",
        format_number(value),
        format_number(history),
        if method.is_empty() { "unknown" } else { method }
    );
    let id = format!(
        "ioda-{}-{}-{}-{}",
        slug(datasource),
        slug(entity_type),
        slug(entity_code),
        time
    );
    let outage = Outage {
        id,
        event_type: format!("IODA {}", datasource.to_uppercase().replace('-', " ")),
        scope: Some(entity_type.to_string()),
        description: Some(description),
        locations,
        asns,
        start_date: start.to_rfc3339_opts(SecondsFormat::Secs, true),
        end_date: None,
        outage_cause: Some(level.to_string()),
        outage_type: Some(datasource.to_string()),
        data_source: "ioda".to_string(),
        linked_url: None,
    };
    Some((time, outage))
}

/// Parse IODA outage alerts into normalized `Outage` rows, newest first.
pub fn parse_ioda_alerts(payload: &Value, source_url: &str) -> Result<Vec<Outage>, FreeFeedError> {
    if let Some(error) = payload.get("error") {
        if !error.is_null() {
            return Err(FreeFeedError::Upstream(format!("IODA error: {error}")));
        }
    }
    let rows = payload
        .get("data")
        .and_then(Value::as_array)
        .ok_or_else(|| FreeFeedError::Malformed("IODA response has no data array".into()))?;
    let mut parsed: Vec<(i64, Outage)> = rows.iter().filter_map(parse_ioda_alert).collect();
    parsed.sort_by(|left, right| right.0.cmp(&left.0));
    Ok(parsed
        .into_iter()
        .map(|(_, mut outage)| {
            outage.linked_url = Some(source_url.to_string());
            outage
        })
        .collect())
}

/// Build the IODA outages envelope. An empty array is a valid refresh.
pub fn ioda_outages_envelope(
    outages: &[Outage],
    fetched_at_ms: u64,
    source_url: &str,
) -> Result<TelemetryEnvelope, FreeFeedError> {
    let mut envelope = build_outages_envelope(outages, fetched_at_ms, source_url)
        .ok_or_else(|| FreeFeedError::Malformed("could not serialize IODA outages".into()))?;
    envelope.source = IODA_SOURCE.to_string();
    envelope.label = "IODA Internet outage and traffic alerts".to_string();
    Ok(envelope)
}

/// Aggregate resolved country weights into percentage shares.
pub fn aggregate_geo_rows(weighted: &[(String, f64)]) -> Vec<RawTopLocation> {
    let mut totals: BTreeMap<String, f64> = BTreeMap::new();
    for (cc, weight) in weighted {
        let cc = cc.trim().to_ascii_uppercase();
        if cc.len() != 2 || !cc.chars().all(|ch| ch.is_ascii_alphabetic()) || !weight.is_finite() || *weight <= 0.0 {
            continue;
        }
        *totals.entry(cc).or_insert(0.0) += *weight;
    }
    let grand_total: f64 = totals.values().sum();
    if grand_total <= 0.0 {
        return Vec::new();
    }
    totals
        .into_iter()
        .map(|(cc, weight)| RawTopLocation {
            cc,
            name: String::new(),
            value: (weight / grand_total) * 100.0,
        })
        .collect()
}

/// Build the L3 origin Geo envelope from resolved top DShield source IPs.
pub fn dshield_geo_envelope(
    weighted: &[(String, f64)],
    fetched_at_ms: u64,
    source_url: &str,
) -> Option<TelemetryEnvelope> {
    let rows = aggregate_geo_rows(weighted);
    if rows.is_empty() {
        return None;
    }
    let groups = [GeoGroup {
        layer: "L3",
        direction: "origin",
        rows,
        source_url: source_url.to_string(),
    }];
    let mut envelope = build_geo_envelope(&groups, fetched_at_ms)?;
    envelope.source = DSHIELD_SOURCE.to_string();
    envelope.label = "Top DShield attack sources by origin country (geolocated)".to_string();
    Some(envelope)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn fetched_at() -> u64 {
        1_765_943_600_000
    }

    #[test]
    fn parses_dshield_daily_summary_into_two_series() {
        let payload = json!([
            {"date": "2026-12-15", "records": 10, "sources": 3, "targets": 2},
            {"date": "2026-12-16", "records": 12, "sources": 5, "targets": 4}
        ]);
        let envelopes = dshield_daily_envelopes(&payload, fetched_at(), "https://isc.sans.edu/api/dailysummary")
            .expect("parse daily summary");
        assert_eq!(envelopes.len(), 2);
        assert_eq!(envelopes[0].series_key, DSHIELD_RECORDS_KEY);
        assert_eq!(envelopes[0].source, DSHIELD_SOURCE);
        assert_eq!(envelopes[0].points.len(), 2);
        assert_eq!(envelopes[1].series_key, DSHIELD_SOURCES_KEY);
        assert_eq!(envelopes[1].points[1].value, 5.0);
        assert!(envelopes[0].payload_json.contains("DShield daily attack records"));
    }

    #[test]
    fn parses_dshield_top_sources_and_geo_shares() {
        let payload = json!([
            {"ip": "91.191.209.198", "attacks": 8, "count": 100},
            {"ip": "185.94.111.1", "attacks": 2, "count": 50}
        ]);
        let sources = parse_dshield_top_sources(&payload, 10).expect("parse sources");
        assert_eq!(sources.len(), 2);
        let weighted = vec![("US".to_string(), 3.0), ("DE".to_string(), 1.0)];
        let rows = aggregate_geo_rows(&weighted);
        assert_eq!(rows.len(), 2);
        let us = rows.iter().find(|row| row.cc == "US").expect("US row");
        assert!((us.value - 75.0).abs() < 1e-9);
        let envelope = dshield_geo_envelope(&weighted, fetched_at(), "https://isc.sans.edu/api/sources")
            .expect("geo envelope");
        assert_eq!(envelope.source, DSHIELD_SOURCE);
        assert!(envelope.payload_json.contains("\"layer\":\"L3\""));
        assert!(envelope.payload_json.contains("\"direction\":\"origin\""));
        assert!(envelope.payload_json.contains("\"layer\":\"L3\""));
    }

    #[test]
    fn parses_ripestat_bgp_activity() {
        let payload = json!({
            "status": "ok",
            "data": {
                "resource": "13335",
                "query_starttime": "2026-12-17T12:00:00",
                "query_endtime": "2026-12-17T13:00:00",
                "sampling_period": 600,
                "updates": [
                    {"starttime": "2026-12-17T12:00:00", "announcements": 100, "withdrawals": null},
                    {"starttime": "2026-12-17T12:10:00", "announcements": 200, "withdrawals": 5}
                ]
            }
        });
        let envelope = bgp_activity_envelope(&payload, fetched_at(), "https://stat.ripe.net/data/bgp-update-activity")
            .expect("parse BGP activity");
        assert_eq!(envelope.kind, EnvelopeKind::BgpUpdates);
        assert_eq!(envelope.series_key, BGP_ACTIVITY_KEY);
        assert_eq!(envelope.source, RIPESTAT_SOURCE);
        assert_eq!(envelope.points.len(), 2);
        assert_eq!(envelope.points[1].value, 205.0);
        assert_eq!(envelope.unit, "updates");
    }

    #[test]
    fn parses_ioda_alerts_with_entity_scope() {
        let payload = json!({
            "error": null,
            "data": [
                {
                    "datasource": "bgp",
                    "entity": {"code": "37030", "name": "AS37030 (Airtel-Ghana)", "type": "asn"},
                    "time": 1_765_899_900,
                    "level": "critical",
                    "condition": "< 0.99",
                    "value": 28,
                    "historyValue": 31,
                    "method": "median"
                },
                {
                    "datasource": "ping-slash24",
                    "entity": {"code": "DE", "name": "Germany", "type": "country"},
                    "time": 1_765_899_950,
                    "level": "warning",
                    "condition": "< 0.95",
                    "value": 12,
                    "historyValue": 20,
                    "method": "median"
                }
            ]
        });
        let outages = parse_ioda_alerts(&payload, "https://api.ioda.example/alerts").expect("parse IODA");
        assert_eq!(outages.len(), 2);
        assert_eq!(outages[0].locations, vec!["DE".to_string()]);
        assert_eq!(outages[1].asns, vec![37030]);
        assert_eq!(outages[1].outage_cause.as_deref(), Some("critical"));
        assert_eq!(outages[1].data_source, "ioda");
        let envelope = ioda_outages_envelope(&outages, fetched_at(), "https://api.ioda.example/alerts")
            .expect("IODA envelope");
        assert_eq!(envelope.kind, EnvelopeKind::Outages);
        assert_eq!(envelope.source, IODA_SOURCE);
        assert!(envelope.payload_json.contains("ioda-bgp-asn-37030-1765899900"));
    }
}
