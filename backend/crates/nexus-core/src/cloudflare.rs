//! Adapters for the documented Cloudflare Radar API.
//!
//! Every parser in this module consumes the JSON envelope returned by
//! `https://api.cloudflare.com/client/v4/radar/...` (`{ success, errors,
//! result }`). No parser invents missing values: invalid rows are skipped with
//! a warning or rejected with an error, and country coordinates come only from
//! the embedded Natural Earth label-point dataset.

use crate::geo;
use crate::model::{
    Anomaly, Flow, GeoDensity, Outage, SeriesSnapshot, StatusPayload, TelemetryPoint, NOTICE,
};
use crate::protocol::{EnvelopeKind, TelemetryEnvelope, CURRENT_SCHEMA_VERSION};
use chrono::{DateTime, NaiveDateTime, Utc};
use serde_json::Value;
use thiserror::Error;

pub const SOURCE_NAME: &str = "cloudflare_radar";

#[derive(Debug, Error, Clone, PartialEq)]
pub enum CloudflareError {
    #[error("Cloudflare API reported an error: {0}")]
    Api(String),
    #[error("response is missing the result object")]
    MissingResult,
    #[error("response does not contain a timestamps/values series object")]
    MissingSeries,
    #[error("invalid timestamp: {0}")]
    InvalidTimestamp(String),
    #[error("invalid numeric value: {0}")]
    InvalidNumber(String),
    #[error("malformed Cloudflare response: {0}")]
    Malformed(String),
}

/// Static description of one documented timeseries feed.
#[derive(Debug, Clone, Copy)]
pub struct SeriesSpec {
    pub envelope_kind: EnvelopeKind,
    pub series_key: &'static str,
    pub kind: &'static str,
    pub label: &'static str,
    pub layer: &'static str,
    pub default_unit: &'static str,
    pub path: &'static str,
}

/// Layer 3 attacks over time by bytes (`metric=BYTES`).
pub const LAYER3_SPEC: SeriesSpec = SeriesSpec {
    envelope_kind: EnvelopeKind::AttackL3,
    series_key: "attacks.layer3.bytes.global",
    kind: "attack_l3",
    label: "Layer 3 attack traffic (bytes)",
    layer: "L3",
    default_unit: "bytes",
    path: "/attacks/layer3/timeseries",
};

/// Layer 7 mitigated attacks over time.
pub const LAYER7_SPEC: SeriesSpec = SeriesSpec {
    envelope_kind: EnvelopeKind::AttackL7,
    series_key: "attacks.layer7.requests.global",
    kind: "attack_l7",
    label: "Layer 7 mitigated attack requests",
    layer: "L7",
    default_unit: "requests",
    path: "/attacks/layer7/timeseries",
};

/// BGP updates over time.
pub const BGP_SPEC: SeriesSpec = SeriesSpec {
    envelope_kind: EnvelopeKind::BgpUpdates,
    series_key: "bgp.updates.global",
    kind: "bgp_updates",
    label: "BGP updates over time",
    layer: "BGP",
    default_unit: "updates",
    path: "/bgp/timeseries",
};

pub const SERIES_SPECS: [SeriesSpec; 3] = [LAYER3_SPEC, LAYER7_SPEC, BGP_SPEC];

/// One row parsed from a top origin/target locations endpoint (value is a
/// percentage of aggregate attacks, as documented by Cloudflare Radar).
#[derive(Debug, Clone, PartialEq)]
pub struct RawTopLocation {
    pub cc: String,
    pub name: String,
    pub value: f64,
}

/// One row parsed from `/radar/attacks/layer7/top/attacks` (percentage of
/// total layer 7 attacks for an origin country → target country pair).
#[derive(Debug, Clone, PartialEq)]
pub struct RawFlow {
    pub origin_cc: String,
    pub origin_name: String,
    pub target_cc: String,
    pub target_name: String,
    pub value: f64,
}

/// A successful top-locations fetch group to combine into one Geo envelope.
#[derive(Debug, Clone)]
pub struct GeoGroup {
    pub layer: &'static str,
    pub direction: &'static str,
    pub rows: Vec<RawTopLocation>,
    pub source_url: String,
}

pub fn percent_encode(value: &str) -> String {
    let mut encoded = String::with_capacity(value.len());
    for byte in value.bytes() {
        match byte {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                encoded.push(byte as char)
            }
            _ => encoded.push_str(&format!("%{byte:02X}")),
        }
    }
    encoded
}

/// Build a Radar URL from a base URL, path and query parameters, encoding
/// query values conservatively.
pub fn build_radar_url(base_url: &str, path: &str, params: &[(&str, String)]) -> String {
    let mut url = format!("{}{}", base_url.trim_end_matches('/'), path);
    if !params.is_empty() {
        url.push('?');
        for (index, (key, value)) in params.iter().enumerate() {
            if index > 0 {
                url.push('&');
            }
            url.push_str(key);
            url.push('=');
            url.push_str(&percent_encode(value));
        }
    }
    url
}

/// Parse a Cloudflare ISO-8601 timestamp into Unix epoch milliseconds.
pub fn parse_iso_ms(value: &str) -> Option<u64> {
    if let Ok(parsed) = DateTime::parse_from_rfc3339(value) {
        let millis = parsed.timestamp_millis();
        return u64::try_from(millis).ok();
    }
    // Some Radar fields omit a timezone designator; treat them as UTC.
    if let Ok(naive) = NaiveDateTime::parse_from_str(value, "%Y-%m-%dT%H:%M:%S") {
        let millis = DateTime::<Utc>::from_naive_utc_and_offset(naive, Utc).timestamp_millis();
        return u64::try_from(millis).ok();
    }
    None
}

fn value_to_f64(value: &Value) -> Option<f64> {
    let number = match value {
        Value::Number(number) => number.as_f64()?,
        Value::String(text) => text.trim().parse::<f64>().ok()?,
        _ => return None,
    };
    number.is_finite().then_some(number)
}

fn value_to_u64(value: &Value) -> Option<u64> {
    match value {
        Value::Number(number) => number.as_u64(),
        Value::String(text) => text.trim().parse::<u64>().ok(),
        _ => None,
    }
}

fn optional_string(value: &Value, key: &str) -> Option<String> {
    value.get(key).and_then(Value::as_str).map(str::to_string)
}

fn check_api_success(payload: &Value) -> Result<(), CloudflareError> {
    if payload.get("success").and_then(Value::as_bool) == Some(false) {
        let message = payload
            .get("errors")
            .and_then(Value::as_array)
            .and_then(|errors| {
                errors.iter().find_map(|error| {
                    error
                        .get("message")
                        .and_then(Value::as_str)
                        .map(str::to_string)
                })
            })
            .unwrap_or_else(|| "success=false".to_string());
        return Err(CloudflareError::Api(message));
    }
    Ok(())
}

/// Find the first array value under `result` whose key is not `meta`.
fn first_result_array(result: &Value) -> Option<&Vec<Value>> {
    let object = result.as_object()?;
    for (key, value) in object {
        if key == "meta" {
            continue;
        }
        if let Some(array) = value.as_array() {
            return Some(array);
        }
    }
    None
}

fn first_meta_unit(meta: &Value, fallback: &str) -> String {
    meta.get("units")
        .and_then(Value::as_array)
        .and_then(|units| units.first())
        .and_then(|unit| unit.get("value"))
        .and_then(Value::as_str)
        .filter(|unit| !unit.trim().is_empty())
        .unwrap_or(fallback)
        .to_string()
}

/// Parse a documented Radar timeseries response into a `SeriesSnapshot`.
///
/// The timeseries object can be named after the request's `name` parameter or
/// be `serie_0`; we select the first object under `result` besides `meta`
/// that has `timestamps` and `values` arrays, as required by the contract.
pub fn parse_timeseries_response(
    payload: &Value,
    spec: &SeriesSpec,
    source_url: &str,
    fetched_at_ms: u64,
) -> Result<SeriesSnapshot, CloudflareError> {
    check_api_success(payload)?;
    let result = payload.get("result").ok_or(CloudflareError::MissingResult)?;
    let meta = result.get("meta").unwrap_or(&Value::Null);

    let mut series_pair = None;
    if let Some(object) = result.as_object() {
        for (key, value) in object {
            if key == "meta" {
                continue;
            }
            let Some(timestamps) = value.get("timestamps").and_then(Value::as_array) else {
                continue;
            };
            let Some(values) = value.get("values").and_then(Value::as_array) else {
                continue;
            };
            series_pair = Some((timestamps, values));
            break;
        }
    }
    let (timestamps, values) = series_pair.ok_or(CloudflareError::MissingSeries)?;
    if timestamps.len() != values.len() {
        return Err(CloudflareError::Malformed(format!(
            "timestamps ({}) and values ({}) lengths differ",
            timestamps.len(),
            values.len()
        )));
    }

    let mut points = Vec::with_capacity(timestamps.len());
    for (timestamp, value) in timestamps.iter().zip(values.iter()) {
        let timestamp_text = timestamp
            .as_str()
            .ok_or_else(|| CloudflareError::InvalidTimestamp(timestamp.to_string()))?;
        let ts = parse_iso_ms(timestamp_text)
            .ok_or_else(|| CloudflareError::InvalidTimestamp(timestamp_text.to_string()))?;
        let parsed = value_to_f64(value)
            .ok_or_else(|| CloudflareError::InvalidNumber(value.to_string()))?;
        points.push(TelemetryPoint { ts, value: parsed });
    }

    let date_range = meta
        .get("dateRange")
        .and_then(Value::as_array)
        .and_then(|ranges| ranges.first());
    let date_start = date_range
        .and_then(|range| range.get("startTime"))
        .and_then(Value::as_str)
        .map(str::to_string);
    let date_end = date_range
        .and_then(|range| range.get("endTime"))
        .and_then(Value::as_str)
        .map(str::to_string);

    let observed_at = points
        .last()
        .map(|point| point.ts)
        .or_else(|| date_end.as_deref().and_then(parse_iso_ms))
        .unwrap_or(fetched_at_ms);

    let last_updated = meta
        .get("lastUpdated")
        .and_then(Value::as_str)
        .and_then(parse_iso_ms)
        .unwrap_or(0);

    let confidence = meta
        .get("confidenceInfo")
        .and_then(|info| info.get("level"))
        .and_then(value_to_u64)
        .unwrap_or(0)
        .min(255) as u8;

    Ok(SeriesSnapshot {
        series_key: spec.series_key.to_string(),
        kind: spec.kind.to_string(),
        label: spec.label.to_string(),
        layer: spec.layer.to_string(),
        unit: first_meta_unit(meta, spec.default_unit),
        agg_interval: optional_string(meta, "aggInterval").unwrap_or_default(),
        normalization: optional_string(meta, "normalization").unwrap_or_default(),
        points,
        observed_at,
        fetched_at: fetched_at_ms,
        last_updated,
        source: SOURCE_NAME.to_string(),
        source_url: source_url.to_string(),
        confidence,
        date_start,
        date_end,
        notice: NOTICE.to_string(),
    })
}

/// Parse a top origin/target locations response. `direction` is `"origin"` or
/// `"target"`; it selects the documented field names.
pub fn parse_top_locations_response(
    payload: &Value,
    direction: &str,
) -> Result<Vec<RawTopLocation>, CloudflareError> {
    check_api_success(payload)?;
    let result = payload.get("result").ok_or(CloudflareError::MissingResult)?;
    let array = first_result_array(result)
        .ok_or_else(|| CloudflareError::Malformed("no top-locations array under result".to_string()))?;

    let (code_keys, name_keys): (&[&str], &[&str]) = if direction == "origin" {
        (
            &["originCountryAlpha2", "clientCountryAlpha2"],
            &["originCountryName", "clientCountryName"],
        )
    } else {
        (
            &["targetCountryAlpha2", "clientCountryAlpha2"],
            &["targetCountryName", "clientCountryName"],
        )
    };

    let mut rows = Vec::with_capacity(array.len());
    for item in array {
        let Some(object) = item.as_object() else {
            continue;
        };
        let cc = code_keys
            .iter()
            .find_map(|key| object.get(*key).and_then(Value::as_str))
            .map(|code| code.trim().to_ascii_uppercase())
            .unwrap_or_default();
        if cc.len() != 2 {
            tracing::warn!(direction, "skipping top-location row without a two-letter country code");
            continue;
        }
        let name = name_keys
            .iter()
            .find_map(|key| object.get(*key).and_then(Value::as_str))
            .unwrap_or_default()
            .to_string();
        let Some(value) = object.get("value").and_then(value_to_f64) else {
            tracing::warn!(direction, country = %cc, "skipping top-location row without numeric value");
            continue;
        };
        rows.push(RawTopLocation { cc, name, value });
    }
    Ok(rows)
}

/// Parse `/radar/attacks/layer7/top/attacks` into documented origin→target
/// country pairs with percentage values.
pub fn parse_top_attacks_response(payload: &Value) -> Result<Vec<RawFlow>, CloudflareError> {
    check_api_success(payload)?;
    let result = payload.get("result").ok_or(CloudflareError::MissingResult)?;
    let array = first_result_array(result)
        .ok_or_else(|| CloudflareError::Malformed("no top-attacks array under result".to_string()))?;

    let mut rows = Vec::with_capacity(array.len());
    for item in array {
        let Some(object) = item.as_object() else {
            continue;
        };
        let origin_cc = object
            .get("originCountryAlpha2")
            .and_then(Value::as_str)
            .map(|code| code.trim().to_ascii_uppercase())
            .unwrap_or_default();
        let target_cc = object
            .get("targetCountryAlpha2")
            .and_then(Value::as_str)
            .map(|code| code.trim().to_ascii_uppercase())
            .unwrap_or_default();
        if origin_cc.len() != 2 || target_cc.len() != 2 {
            tracing::warn!("skipping top-attack row without origin/target country codes");
            continue;
        }
        let Some(value) = object.get("value").and_then(value_to_f64) else {
            tracing::warn!(origin = %origin_cc, target = %target_cc, "skipping top-attack row without numeric value");
            continue;
        };
        rows.push(RawFlow {
            origin_name: object
                .get("originCountryName")
                .and_then(Value::as_str)
                .unwrap_or_default()
                .to_string(),
            target_name: object
                .get("targetCountryName")
                .and_then(Value::as_str)
                .unwrap_or_default()
                .to_string(),
            origin_cc,
            target_cc,
            value,
        });
    }
    Ok(rows)
}

fn parse_outage(item: &Value) -> Option<Outage> {
    let object = item.as_object()?;
    let id = match object.get("id")? {
        Value::String(text) => text.clone(),
        Value::Number(number) => number.to_string(),
        _ => return None,
    };
    let start_date = object.get("startDate")?.as_str()?.to_string();
    let outage = object.get("outage").filter(|value| value.is_object());
    let locations = object
        .get("locations")
        .and_then(Value::as_array)
        .map(|items| {
            items
                .iter()
                .filter_map(Value::as_str)
                .map(str::to_string)
                .collect()
        })
        .unwrap_or_default();
    let asns = object
        .get("asns")
        .and_then(Value::as_array)
        .map(|items| items.iter().filter_map(value_to_u64).map(|asn| asn as i64).collect())
        .unwrap_or_default();

    Some(Outage {
        id,
        event_type: optional_string(item, "eventType").unwrap_or_default(),
        scope: optional_string(item, "scope"),
        description: optional_string(item, "description"),
        locations,
        asns,
        start_date,
        end_date: optional_string(item, "endDate"),
        outage_cause: outage.and_then(|value| optional_string(value, "outageCause")),
        outage_type: outage.and_then(|value| optional_string(value, "outageType")),
        data_source: optional_string(item, "dataSource").unwrap_or_default(),
        linked_url: optional_string(item, "linkedUrl"),
    })
}

/// Parse `/radar/annotations/outages` annotations. Nullable fields map to
/// `None`; malformed individual entries are skipped rather than invented.
pub fn parse_outages_response(payload: &Value) -> Result<Vec<Outage>, CloudflareError> {
    check_api_success(payload)?;
    let result = payload.get("result").ok_or(CloudflareError::MissingResult)?;
    let annotations = result
        .get("annotations")
        .and_then(Value::as_array)
        .ok_or_else(|| CloudflareError::Malformed("result.annotations is not an array".to_string()))?;
    Ok(annotations.iter().filter_map(parse_outage).collect())
}

/// Parse BGP hijack/leak events. Each event object is preserved verbatim and
/// tagged with `event_category` (`"hijack"` or `"leak"`). No fields are
/// renamed or synthesized.
pub fn parse_bgp_events_response(payload: &Value, category: &str) -> Result<Vec<Value>, CloudflareError> {
    if category != "hijack" && category != "leak" {
        return Err(CloudflareError::Malformed(format!(
            "unknown BGP event category: {category}"
        )));
    }
    check_api_success(payload)?;
    let result = payload.get("result").ok_or(CloudflareError::MissingResult)?;
    let events = result
        .get("events")
        .and_then(Value::as_array)
        .ok_or_else(|| CloudflareError::Malformed("result.events is not an array".to_string()))?;

    let mut tagged = Vec::with_capacity(events.len());
    for event in events {
        let Some(object) = event.as_object() else {
            tracing::warn!(category, "skipping non-object BGP event");
            continue;
        };
        let mut copy = object.clone();
        copy.insert("event_category".to_string(), Value::String(category.to_string()));
        tagged.push(Value::Object(copy));
    }
    Ok(tagged)
}

/// Build the contract's series envelope (points + payload JSON + event id).
pub fn build_series_envelope(spec: &SeriesSpec, snapshot: &SeriesSnapshot) -> Result<TelemetryEnvelope, CloudflareError> {
    let payload_json = serde_json::to_string(snapshot)
        .map_err(|error| CloudflareError::Malformed(format!("serialize series snapshot: {error}")))?;
    Ok(TelemetryEnvelope::new(
        spec.envelope_kind,
        spec.series_key,
        snapshot.fetched_at,
        snapshot.observed_at,
        snapshot.source_url.clone(),
        snapshot.last_updated,
        snapshot.confidence,
        spec.series_key,
        spec.label,
        snapshot.unit.clone(),
        payload_json,
        snapshot.points.clone(),
    ))
}

/// Combine successful top-locations fetches into one Geo envelope. Rows for
/// countries without Natural Earth label points are skipped. Returns `None`
/// only when no endpoint succeeded (`groups` is empty); a successful fetch
/// with zero rows still produces an empty array so stale data is cleared.
pub fn build_geo_envelope(groups: &[GeoGroup], fetched_at_ms: u64) -> Option<TelemetryEnvelope> {
    if groups.is_empty() {
        return None;
    }
    let mut rows: Vec<GeoDensity> = Vec::new();
    let mut urls: Vec<String> = Vec::new();
    for group in groups {
        if !group.source_url.is_empty() {
            urls.push(group.source_url.clone());
        }
        for raw in &group.rows {
            if let Some(density) = geo::build_geo_density(
                group.layer,
                group.direction,
                &raw.cc,
                &raw.name,
                raw.value,
                "%",
            ) {
                rows.push(density);
            }
        }
    }
    let payload_json = serde_json::to_string(&rows).ok()?;
    Some(TelemetryEnvelope::new(
        EnvelopeKind::Geo,
        "global",
        fetched_at_ms,
        fetched_at_ms,
        urls.join(", "),
        0,
        0,
        "geo",
        "Country-level attack origin/target shares",
        "%",
        payload_json,
        Vec::new(),
    ))
}

/// Build the flows envelope from documented layer 7 origin→target pairs.
/// Flows missing country coordinates are skipped. An empty successful result
/// still produces an empty array.
pub fn build_flows_envelope(
    raw_flows: &[RawFlow],
    fetched_at_ms: u64,
    source_url: impl Into<String>,
) -> Option<TelemetryEnvelope> {
    let flows: Vec<Flow> = raw_flows
        .iter()
        .filter_map(|raw| {
            geo::build_flow(
                "L7",
                &raw.origin_cc,
                &raw.origin_name,
                &raw.target_cc,
                &raw.target_name,
                raw.value,
                "%",
            )
        })
        .collect();
    let payload_json = serde_json::to_string(&flows).ok()?;
    Some(TelemetryEnvelope::new(
        EnvelopeKind::Flows,
        "global",
        fetched_at_ms,
        fetched_at_ms,
        source_url,
        0,
        0,
        "flows",
        "Layer 7 top origin-target attack shares",
        "%",
        payload_json,
        Vec::new(),
    ))
}

/// Build the outages envelope (normalized annotations array).
pub fn build_outages_envelope(
    outages: &[Outage],
    fetched_at_ms: u64,
    source_url: impl Into<String>,
) -> Option<TelemetryEnvelope> {
    let payload_json = serde_json::to_string(outages).ok()?;
    Some(TelemetryEnvelope::new(
        EnvelopeKind::Outages,
        "global",
        fetched_at_ms,
        fetched_at_ms,
        source_url,
        0,
        0,
        "outages",
        "Cloudflare Radar outage and traffic annotations",
        "",
        payload_json,
        Vec::new(),
    ))
}

/// Build the BGP events envelope (tagged, unmodified Cloudflare event objects).
pub fn build_bgp_events_envelope(
    events: &[Value],
    fetched_at_ms: u64,
    source_url: impl Into<String>,
) -> Option<TelemetryEnvelope> {
    let payload_json = serde_json::to_string(events).ok()?;
    Some(TelemetryEnvelope::new(
        EnvelopeKind::BgpEvents,
        "global",
        fetched_at_ms,
        fetched_at_ms,
        source_url,
        0,
        0,
        "bgp_events",
        "BGP hijack and route leak events",
        "events",
        payload_json,
        Vec::new(),
    ))
}

/// Diagnostic status envelope for a failed (or recovered) feed fetch.
pub fn build_status_envelope(
    feed: &str,
    error: Option<&str>,
    fetched_at_ms: u64,
    source_url: impl Into<String>,
) -> TelemetryEnvelope {
    let payload = StatusPayload {
        feed: feed.to_string(),
        ok: error.is_none(),
        error: error.map(str::to_string),
        checked_at: fetched_at_ms,
    };
    let payload_json = serde_json::to_string(&payload).unwrap_or_else(|_| {
        format!(
            "{{\"feed\":\"{}\",\"ok\":{},\"checked_at\":{}}}",
            feed.replace('"', ""),
            error.is_none(),
            fetched_at_ms
        )
    });
    TelemetryEnvelope::new(
        EnvelopeKind::Status,
        feed,
        fetched_at_ms,
        fetched_at_ms,
        source_url,
        0,
        0,
        feed,
        "Feed fetch status",
        "",
        payload_json,
        Vec::new(),
    )
}

/// Wrap a statistical anomaly in an `Anomalies` envelope. Per the contract the
/// envelope's event id is the deterministic anomaly id, so repeated detection
/// of the same anomaly deduplicates cleanly.
pub fn build_anomaly_envelope(
    anomaly: &Anomaly,
    source_url: impl Into<String>,
) -> Option<TelemetryEnvelope> {
    let payload_json = serde_json::to_string(anomaly).ok()?;
    let mut envelope = TelemetryEnvelope::new(
        EnvelopeKind::Anomalies,
        &format!("{}:{}", anomaly.series_key, anomaly.ts),
        anomaly.detected_at,
        anomaly.ts,
        source_url,
        0,
        0,
        anomaly.series_key.clone(),
        "Statistical anomaly (modified z-score)",
        "",
        payload_json,
        Vec::new(),
    );
    envelope.event_id = anomaly.id.clone();
    // Statistical anomalies are derived by NEXUS, not reported by Cloudflare.
    // Keep the originating series URL for traceability but do not attribute
    // the derived judgement to the Cloudflare Radar source.
    envelope.source = "nexus_processor".to_string();
    debug_assert_eq!(envelope.schema_version, CURRENT_SCHEMA_VERSION);
    Some(envelope)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn fetched_at() -> u64 {
        parse_iso_ms("2026-12-17T13:00:00Z").unwrap()
    }

    fn series_fixture(series_name: &str) -> Value {
        json!({
            "success": true,
            "errors": [],
            "result": {
                "meta": {
                    "aggInterval": "ONE_HOUR",
                    "confidenceInfo": { "annotations": [], "level": 5 },
                    "dateRange": [{
                        "endTime": "2026-12-17T12:00:00Z",
                        "startTime": "2026-12-16T12:00:00Z"
                    }],
                    "lastUpdated": "2026-12-17T12:05:00Z",
                    "normalization": "MIN0_MAX",
                    "units": [{ "name": "*", "value": "bytes" }]
                },
                series_name: {
                    "timestamps": [
                        "2026-12-17T10:00:00Z",
                        "2026-12-17T11:00:00Z",
                        "2026-12-17T12:00:00Z"
                    ],
                    "values": ["100", "250.5", "0"]
                }
            }
        })
    }

    #[test]
    fn timeseries_parses_named_or_serie_0_objects() {
        for name in ["attack_l3", "serie_0"] {
            let fixture = series_fixture(name);
            let url = build_radar_url(
                "https://api.cloudflare.com/client/v4/radar/",
                LAYER3_SPEC.path,
                &[("dateRange", "1d".into()), ("aggInterval", "1h".into())],
            );
            assert_eq!(
                url,
                "https://api.cloudflare.com/client/v4/radar/attacks/layer3/timeseries?dateRange=1d&aggInterval=1h"
            );
            let snapshot = parse_timeseries_response(&fixture, &LAYER3_SPEC, &url, fetched_at()).expect("parse");
            assert_eq!(snapshot.series_key, "attacks.layer3.bytes.global");
            assert_eq!(snapshot.kind, "attack_l3");
            assert_eq!(snapshot.layer, "L3");
            assert_eq!(snapshot.unit, "bytes");
            assert_eq!(snapshot.agg_interval, "ONE_HOUR");
            assert_eq!(snapshot.normalization, "MIN0_MAX");
            assert_eq!(snapshot.confidence, 5);
            assert_eq!(snapshot.points.len(), 3);
            assert_eq!(snapshot.points[0].value, 100.0);
            assert_eq!(snapshot.points[1].value, 250.5);
            assert_eq!(snapshot.points[2].value, 0.0);
            assert_eq!(snapshot.observed_at, parse_iso_ms("2026-12-17T12:00:00Z").unwrap());
            assert_eq!(snapshot.last_updated, parse_iso_ms("2026-12-17T12:05:00Z").unwrap());
            assert_eq!(snapshot.date_start.as_deref(), Some("2026-12-16T12:00:00Z"));
            assert_eq!(snapshot.date_end.as_deref(), Some("2026-12-17T12:00:00Z"));
            assert_eq!(snapshot.notice, NOTICE);
            assert_eq!(snapshot.fetched_at, fetched_at());
            assert_eq!(snapshot.source, "cloudflare_radar");
            assert_eq!(snapshot.source_url, url);
        }
    }

    #[test]
    fn series_envelope_is_deterministic_for_same_fetch() {
        let url = "https://example.invalid/radar/attacks/layer7/timeseries";
        let snapshot = parse_timeseries_response(&series_fixture("serie_0"), &LAYER7_SPEC, url, fetched_at()).expect("parse");
        let first = build_series_envelope(&LAYER7_SPEC, &snapshot).expect("envelope");
        let second = build_series_envelope(&LAYER7_SPEC, &snapshot).expect("envelope");
        assert_eq!(first, second);
        assert_eq!(first.kind, EnvelopeKind::AttackL7);
        assert_eq!(first.event_id.len(), 64);
        assert_eq!(first.points, snapshot.points);
        let roundtrip: SeriesSnapshot = serde_json::from_str(&first.payload_json).expect("payload json");
        assert_eq!(roundtrip, snapshot);
    }

    #[test]
    fn api_errors_and_missing_series_are_reported() {
        let api_error = json!({"success": false, "errors": [{"message": "Authentication error"}], "result": {}});
        assert_eq!(
            parse_timeseries_response(&api_error, &LAYER3_SPEC, "u", 1),
            Err(CloudflareError::Api("Authentication error".into()))
        );
        let missing_series = json!({"success": true, "result": {"meta": {}}});
        assert_eq!(
            parse_timeseries_response(&missing_series, &LAYER3_SPEC, "u", 1),
            Err(CloudflareError::MissingSeries)
        );
        let mismatched = json!({"success": true, "result": {"meta": {}, "serie_0": {"timestamps": ["2026-12-17T12:00:00Z"], "values": []}}});
        assert!(matches!(
            parse_timeseries_response(&mismatched, &LAYER3_SPEC, "u", 1),
            Err(CloudflareError::Malformed(_))
        ));
    }

    #[test]
    fn top_locations_origin_and_target_parse_documented_fields() {
        let origin = json!({
            "success": true,
            "result": {
                "meta": {"units": [{"name": "*", "value": "percentage"}]},
                "top_0": [
                    {"originCountryAlpha2": "US", "originCountryName": "United States", "rank": 1, "value": "12.5"},
                    {"originCountryAlpha2": "ZZ", "originCountryName": "Nowhere", "rank": 2, "value": "1.0"}
                ]
            }
        });
        let rows = parse_top_locations_response(&origin, "origin").expect("parse origin");
        assert_eq!(rows.len(), 2);
        assert_eq!(rows[0], RawTopLocation { cc: "US".into(), name: "United States".into(), value: 12.5 });

        let target = json!({
            "success": true,
            "result": {
                "top_0": [
                    {"targetCountryAlpha2": "fr", "targetCountryName": "France", "rank": 1, "value": 4.323214}
                ]
            }
        });
        let rows = parse_top_locations_response(&target, "target").expect("parse target");
        assert_eq!(rows[0].cc, "FR");
        assert!((rows[0].value - 4.323214).abs() < 1e-12);
    }

    #[test]
    fn geo_envelope_combines_groups_and_skips_unknown_countries() {
        let origin = vec![
            RawTopLocation { cc: "US".into(), name: "United States".into(), value: 12.5 },
            RawTopLocation { cc: "ZZ".into(), name: "Nowhere".into(), value: 1.0 },
        ];
        let target = vec![RawTopLocation { cc: "FR".into(), name: "France".into(), value: 4.0 }];
        let groups = vec![
            GeoGroup { layer: "L7", direction: "origin", rows: origin, source_url: "https://example.invalid/origin".into() },
            GeoGroup { layer: "L7", direction: "target", rows: target, source_url: "https://example.invalid/target".into() },
        ];
        let envelope = build_geo_envelope(&groups, fetched_at()).expect("geo envelope");
        assert_eq!(envelope.kind, EnvelopeKind::Geo);
        let rows: Vec<GeoDensity> = serde_json::from_str(&envelope.payload_json).expect("geo json");
        assert_eq!(rows.len(), 2);
        assert_eq!(rows[0].cc, "US");
        assert_eq!(rows[0].direction, "origin");
        assert_eq!(rows[0].unit, "%");
        assert!(rows[0].h3_r2.starts_with('8'));
        assert_eq!(rows[1].cc, "FR");
        assert_eq!(rows[1].direction, "target");

        let empty = build_geo_envelope(&[GeoGroup { layer: "L3", direction: "origin", rows: vec![], source_url: "u".into() }], fetched_at()).expect("empty success still refreshes");
        assert_eq!(empty.payload_json, "[]");
        assert!(build_geo_envelope(&[], fetched_at()).is_none());
    }

    #[test]
    fn top_attacks_parse_and_enrich_flows() {
        let fixture = json!({
            "success": true,
            "result": {
                "meta": {"normalization": "PERCENTAGE"},
                "top_0": [
                    {"originCountryAlpha2": "US", "originCountryName": "United States", "targetCountryAlpha2": "FR", "targetCountryName": "France", "value": "4.323214"},
                    {"originCountryAlpha2": "US", "originCountryName": "United States", "targetCountryAlpha2": "ZZ", "targetCountryName": "Nowhere", "value": "1.0"}
                ]
            }
        });
        let raw = parse_top_attacks_response(&fixture).expect("parse top attacks");
        assert_eq!(raw.len(), 2);
        let envelope = build_flows_envelope(&raw, fetched_at(), "https://example.invalid/top/attacks").expect("flows envelope");
        assert_eq!(envelope.kind, EnvelopeKind::Flows);
        let flows: Vec<Flow> = serde_json::from_str(&envelope.payload_json).expect("flows json");
        assert_eq!(flows.len(), 1, "unknown target country is skipped");
        assert_eq!(flows[0].origin_cc, "US");
        assert_eq!(flows[0].target_cc, "FR");
        assert_eq!(flows[0].unit, "%");
        assert!(flows[0].origin_lat.is_finite() && flows[0].target_lon.is_finite());
    }

    #[test]
    fn outages_parse_nullable_fields_without_inventing() {
        let fixture = json!({
            "success": true,
            "result": {
                "annotations": [
                    {
                        "id": "550",
                        "eventType": "OUTAGE",
                        "scope": "Colima, Michoacán, México",
                        "description": null,
                        "locations": ["MX"],
                        "asns": [189, 174],
                        "startDate": "2026-12-10T14:15:22Z",
                        "endDate": null,
                        "dataSource": "ALL",
                        "linkedUrl": null,
                        "outage": {"outageCause": "CABLE_CUT", "outageType": "NATIONWIDE"}
                    },
                    {
                        "id": 551,
                        "eventType": "TRAFFIC_ANOMALY",
                        "locations": ["US"],
                        "asns": [],
                        "startDate": "2026-12-11T00:00:00Z",
                        "dataSource": "ALL",
                        "outage": null
                    }
                ]
            }
        });
        let outages = parse_outages_response(&fixture).expect("parse outages");
        assert_eq!(outages.len(), 2);
        assert_eq!(outages[0].id, "550");
        assert_eq!(outages[0].outage_cause.as_deref(), Some("CABLE_CUT"));
        assert_eq!(outages[0].outage_type.as_deref(), Some("NATIONWIDE"));
        assert_eq!(outages[0].asns, vec![189, 174]);
        assert_eq!(outages[0].description, None);
        assert_eq!(outages[0].end_date, None);
        assert_eq!(outages[0].linked_url, None);
        assert_eq!(outages[1].id, "551");
        assert_eq!(outages[1].event_type, "TRAFFIC_ANOMALY");
        assert_eq!(outages[1].outage_cause, None);
        let envelope = build_outages_envelope(&outages, fetched_at(), "https://example.invalid/outages").expect("outages envelope");
        assert_eq!(envelope.kind, EnvelopeKind::Outages);
        let decoded: Vec<Outage> = serde_json::from_str(&envelope.payload_json).expect("outage json");
        assert_eq!(decoded, outages);
    }

    #[test]
    fn bgp_events_keep_original_fields_and_add_category() {
        let fixture = json!({
            "success": true,
            "result": {
                "asn_info": [{"asn": 64512, "org_name": "EXAMPLE", "country_code": "XX"}],
                "events": [
                    {"detected_ts": "2026-12-10T23:10:06", "finished": false, "id": 1234, "leak_asn": 64512, "leak_count": 14, "leak_seg": [64514, 64512, 64513]}
                ]
            }
        });
        let events = parse_bgp_events_response(&fixture, "leak").expect("parse");
        assert_eq!(events.len(), 1);
        assert_eq!(events[0]["event_category"], "leak");
        assert_eq!(events[0]["id"], 1234);
        assert_eq!(events[0]["leak_asn"], 64512);
        assert_eq!(events[0]["leak_seg"], json!([64514, 64512, 64513]));
        assert!(events[0].get("detected_ts").is_some());
        assert!(parse_bgp_events_response(&fixture, "other").is_err());
    }

    #[test]
    fn status_envelope_is_diagnostic_and_clear() {
        let status = build_status_envelope("bgp.leaks", Some("HTTP 429"), fetched_at(), "https://example.invalid/leaks");
        assert_eq!(status.kind, EnvelopeKind::Status);
        let payload: StatusPayload = serde_json::from_str(&status.payload_json).expect("status json");
        assert!(!payload.ok);
        assert_eq!(payload.feed, "bgp.leaks");
        assert_eq!(payload.error.as_deref(), Some("HTTP 429"));
        let recovered = build_status_envelope("bgp.leaks", None, fetched_at(), "https://example.invalid/leaks");
        let payload: StatusPayload = serde_json::from_str(&recovered.payload_json).expect("status json");
        assert!(payload.ok);
        assert_eq!(payload.error, None);
    }
}
