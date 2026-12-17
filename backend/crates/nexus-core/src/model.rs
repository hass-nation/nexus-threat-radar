//! Canonical JSON snapshot models exchanged between ingestion, storage and the
//! API gateway. Field names and shapes are frozen in docs/architecture.md §4.

use serde::{Deserialize, Serialize};

/// Mandatory disclaimer attached to every aggregate observation.
pub const NOTICE: &str =
    "Live aggregate public threat telemetry. Not individually observed attacks.";

/// One observation in a Cloudflare Radar time series.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct TelemetryPoint {
    /// Unix epoch milliseconds (UTC).
    pub ts: u64,
    pub value: f64,
}

/// Normalized time series snapshot (`kind`: `attack_l3`, `attack_l7`, `bgp_updates`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SeriesSnapshot {
    pub series_key: String,
    pub kind: String,
    pub label: String,
    pub layer: String,
    pub unit: String,
    pub agg_interval: String,
    pub normalization: String,
    pub points: Vec<TelemetryPoint>,
    pub observed_at: u64,
    pub fetched_at: u64,
    pub last_updated: u64,
    pub source: String,
    pub source_url: String,
    pub confidence: u8,
    #[serde(default)]
    pub date_start: Option<String>,
    #[serde(default)]
    pub date_end: Option<String>,
    #[serde(default)]
    pub notice: String,
}

/// Country-level attack origin/target share. Values are percentages of
/// aggregate Cloudflare Radar attacks. Coordinates are Natural Earth label
/// points for the country, not locations of individual attacks.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct GeoDensity {
    pub cc: String,
    pub name: String,
    pub layer: String,
    pub direction: String,
    pub value: f64,
    pub unit: String,
    pub lat: f64,
    pub lon: f64,
    pub h3_r2: String,
    pub h3_r3: String,
    pub h3_r4: String,
}

/// Documented top layer 7 origin→target country pair. `value` is a percentage
/// of total layer 7 attacks (billing-country normalization).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Flow {
    pub layer: String,
    pub origin_cc: String,
    pub origin_name: String,
    pub target_cc: String,
    pub target_name: String,
    pub value: f64,
    pub unit: String,
    pub origin_lat: f64,
    pub origin_lon: f64,
    pub target_lat: f64,
    pub target_lon: f64,
}

/// Cloudflare Radar outage / traffic annotation normalized from
/// `/radar/annotations/outages`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Outage {
    pub id: String,
    pub event_type: String,
    #[serde(default)]
    pub scope: Option<String>,
    #[serde(default)]
    pub description: Option<String>,
    #[serde(default)]
    pub locations: Vec<String>,
    #[serde(default)]
    pub asns: Vec<i64>,
    pub start_date: String,
    #[serde(default)]
    pub end_date: Option<String>,
    #[serde(default)]
    pub outage_cause: Option<String>,
    #[serde(default)]
    pub outage_type: Option<String>,
    #[serde(default)]
    pub data_source: String,
    #[serde(default)]
    pub linked_url: Option<String>,
}

/// Statistical anomaly derived from a series' trailing baseline. Distinct
/// from source-reported Cloudflare annotations.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Anomaly {
    pub id: String,
    pub series_key: String,
    pub ts: u64,
    pub observed: f64,
    pub baseline_median: f64,
    pub baseline_mad: f64,
    pub modified_z: f64,
    pub delta_pct: f64,
    pub severity: String,
    pub direction: String,
    pub method: String,
    pub window_size: u16,
    pub detected_at: u64,
}

/// Diagnostic payload for a feed fetch result (validated separately from
/// intelligence; never plotted).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct StatusPayload {
    pub feed: String,
    pub ok: bool,
    #[serde(default)]
    pub error: Option<String>,
    #[serde(default)]
    pub checked_at: u64,
}
