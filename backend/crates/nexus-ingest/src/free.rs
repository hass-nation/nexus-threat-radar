//! No-token live polling for NEXUS.
//!
//! Uses free public feeds: SANS ISC DShield (daily attack summary and top
//! source IPs), api.country.is (IP country lookup), RIPEstat (BGP update
//! activity for AS13335) and IODA (Internet outage alerts). Every envelope
//! carries the real upstream URL and source name.

use chrono::{DateTime, Duration as ChronoDuration, Utc};
use nexus_core::cloudflare::build_status_envelope;
use nexus_core::config::IngestConfig;
use nexus_core::free_feeds::{
    self, DSHIELD_SOURCE, IODA_SOURCE, RIPESTAT_SOURCE,
};
use nexus_core::protocol::TelemetryEnvelope;
use serde_json::Value;
use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use tracing::{info, warn};

pub type GeoCache = Arc<Mutex<HashMap<String, String>>>;

const ISC_BASE: &str = "https://isc.sans.edu";
const GEO_BASE: &str = "https://api.country.is";
const RIPESTAT_BASE: &str = "https://stat.ripe.net";
const IODA_BASE: &str = "https://api.ioda.inetintel.cc.gatech.edu";

fn truncate(text: &str, limit: usize) -> String {
    let mut out: String = text.chars().take(limit).collect();
    if text.chars().count() > limit {
        out.push_str("...");
    }
    out
}

async fn fetch_json(
    client: &reqwest::Client,
    url: &str,
    max_bytes: usize,
) -> Result<Value, String> {
    let response = client
        .get(url)
        .header(reqwest::header::ACCEPT, "application/json")
        .send()
        .await
        .map_err(|error| format!("request failed: {error}"))?;
    let status = response.status();
    if !status.is_success() {
        let body = response.text().await.unwrap_or_default();
        let clean = body.replace(['\r', '\n'], " ");
        return Err(format!(
            "HTTP {status}: {}",
            truncate(clean.trim(), 300)
        ));
    }
    if let Some(length) = response.content_length() {
        if length > max_bytes as u64 {
            return Err(format!(
                "response Content-Length {length} exceeds NEXUS_MAX_RESPONSE_BYTES={max_bytes}"
            ));
        }
    }
    let bytes = response
        .bytes()
        .await
        .map_err(|error| format!("reading response body failed: {error}"))?;
    if bytes.len() > max_bytes {
        return Err(format!(
            "response body {} bytes exceeds NEXUS_MAX_RESPONSE_BYTES={max_bytes}",
            bytes.len()
        ));
    }
    serde_json::from_slice(&bytes).map_err(|error| format!("invalid JSON: {error}"))
}

fn status_envelope(
    feed: &str,
    error: &str,
    url: &str,
    fetched_at_ms: u64,
    source: &str,
) -> TelemetryEnvelope {
    let mut envelope = build_status_envelope(feed, Some(error), fetched_at_ms, url);
    envelope.source = source.to_string();
    envelope
}

async fn geolocate_ip(
    client: &reqwest::Client,
    ip: &str,
    cache: &GeoCache,
    max_bytes: usize,
) -> Option<String> {
    if let Some(cached) = cache
        .lock()
        .ok()
        .and_then(|guard| guard.get(ip).cloned())
    {
        return Some(cached);
    }
    let encoded = nexus_core::cloudflare::percent_encode(ip);
    let url = format!("{GEO_BASE}/{encoded}");
    match fetch_json(client, &url, max_bytes.min(4096)).await {
        Ok(value) => {
            let cc = value
                .get("country")
                .and_then(Value::as_str)
                .map(|code| code.trim().to_ascii_uppercase())
                .filter(|code| code.len() == 2 && code.chars().all(|ch| ch.is_ascii_alphabetic()))?;
            if let Ok(mut guard) = cache.lock() {
                guard.insert(ip.to_string(), cc.clone());
            }
            Some(cc)
        }
        Err(error) => {
            warn!(ip, %error, "country lookup failed; skipping source IP");
            None
        }
    }
}

/// Poll all free live feeds once. Returns envelopes (including diagnostic
/// Status envelopes for failed feeds) and the count of successful/failed feeds.
pub async fn poll_free(
    http: &reqwest::Client,
    cfg: &IngestConfig,
    geo_cache: &GeoCache,
    fetched_at_ms: u64,
) -> (Vec<TelemetryEnvelope>, usize, usize) {
    let mut envelopes = Vec::new();
    let mut feeds_ok = 0usize;
    let mut feeds_failed = 0usize;

    let now = DateTime::<Utc>::from_timestamp_millis(
        i64::try_from(fetched_at_ms).unwrap_or(i64::MAX),
    )
    .unwrap_or_else(Utc::now);
    let today = now.date_naive();

    // 1. SANS ISC DShield daily attack summaries (last 14 complete UTC days).
    let summary_end = today - ChronoDuration::days(1);
    let summary_start = summary_end - ChronoDuration::days(13);
    let summary_url = format!(
        "{ISC_BASE}/api/dailysummary/{}/{}?json",
        summary_start.format("%Y-%m-%d"),
        summary_end.format("%Y-%m-%d")
    );
    let result = async {
        let value = fetch_json(http, &summary_url, cfg.max_response_bytes).await?;
        free_feeds::dshield_daily_envelopes(&value, fetched_at_ms, &summary_url)
            .map_err(|error| error.to_string())
    }
    .await;
    match result {
        Ok(list) if !list.is_empty() => {
            info!(feed = "dshield.daily", points = list.len(), "free feed fetched");
            envelopes.extend(list);
            feeds_ok += 1;
        }
        Ok(_) => {
            let error = "DShield daily summary returned no points".to_string();
            warn!(feed = "dshield.daily", %error, "free feed failed");
            envelopes.push(status_envelope(
                "dshield.daily",
                &error,
                &summary_url,
                fetched_at_ms,
                DSHIELD_SOURCE,
            ));
            feeds_failed += 1;
        }
        Err(error) => {
            warn!(feed = "dshield.daily", %error, "free feed failed");
            envelopes.push(status_envelope(
                "dshield.daily",
                &error,
                &summary_url,
                fetched_at_ms,
                DSHIELD_SOURCE,
            ));
            feeds_failed += 1;
        }
    }

    // 2. SANS ISC top attack-source IPs, geolocated to countries.
    let source_limit = cfg.geo_limit.max(50).min(100);
    let sources_url = format!(
        "{ISC_BASE}/api/sources/attacks/{source_limit}/{}?json",
        today.format("%Y-%m-%d")
    );
    let result = async {
        let value = fetch_json(http, &sources_url, cfg.max_response_bytes).await?;
        let sources = free_feeds::parse_dshield_top_sources(&value, source_limit)
            .map_err(|error| error.to_string())?;
        let mut weighted = Vec::new();
        for (ip, weight) in sources {
            if let Some(cc) = geolocate_ip(http, &ip, geo_cache, cfg.max_response_bytes).await {
                weighted.push((cc, weight));
            }
        }
        free_feeds::dshield_geo_envelope(&weighted, fetched_at_ms, &sources_url)
            .ok_or_else(|| "no top source IPs could be geolocated".to_string())
    }
    .await;
    match result {
        Ok(envelope) => {
            info!(feed = "dshield.geo", sources = source_limit, "free feed fetched");
            envelopes.push(envelope);
            feeds_ok += 1;
        }
        Err(error) => {
            warn!(feed = "dshield.geo", %error, "free feed failed");
            envelopes.push(status_envelope(
                "dshield.geo",
                &error,
                &sources_url,
                fetched_at_ms,
                DSHIELD_SOURCE,
            ));
            feeds_failed += 1;
        }
    }

    // 3. RIPEstat BGP update activity for AS13335 (last 6 hours, max 24 samples).
    let bgp_end = now;
    let bgp_start = now - ChronoDuration::hours(6);
    let bgp_url = format!(
        "{RIPESTAT_BASE}/data/bgp-update-activity/data.json?resource=AS13335&starttime={}&endtime={}&max_samples=24",
        bgp_start.format("%Y-%m-%dT%H:%M:%SZ"),
        bgp_end.format("%Y-%m-%dT%H:%M:%SZ")
    );
    let result = async {
        let value = fetch_json(http, &bgp_url, cfg.max_response_bytes).await?;
        free_feeds::bgp_activity_envelope(&value, fetched_at_ms, &bgp_url)
            .map_err(|error| error.to_string())
    }
    .await;
    match result {
        Ok(envelope) => {
            info!(feed = "ripestat.bgp", points = envelope.points.len(), "free feed fetched");
            envelopes.push(envelope);
            feeds_ok += 1;
        }
        Err(error) => {
            warn!(feed = "ripestat.bgp", %error, "free feed failed");
            envelopes.push(status_envelope(
                "ripestat.bgp",
                &error,
                &bgp_url,
                fetched_at_ms,
                RIPESTAT_SOURCE,
            ));
            feeds_failed += 1;
        }
    }

    // 4. IODA outage alerts for the last 7 days.
    let until_secs = (fetched_at_ms / 1000) as i64;
    let from_secs = until_secs - 7 * 86_400;
    let ioda_url = format!(
        "{IODA_BASE}/v2/outages/alerts?from={from_secs}&until={until_secs}&limit={}",
        cfg.outage_limit
    );
    let result = async {
        let value = fetch_json(http, &ioda_url, cfg.max_response_bytes).await?;
        let outages = free_feeds::parse_ioda_alerts(&value, &ioda_url)
            .map_err(|error| error.to_string())?;
        free_feeds::ioda_outages_envelope(&outages, fetched_at_ms, &ioda_url)
            .map_err(|error| error.to_string())
            .map(|envelope| (envelope, outages.len()))
    }
    .await;
    match result {
        Ok((envelope, count)) => {
            info!(feed = "ioda.outages", alerts = count, "free feed fetched");
            envelopes.push(envelope);
            feeds_ok += 1;
        }
        Err(error) => {
            warn!(feed = "ioda.outages", %error, "free feed failed");
            envelopes.push(status_envelope(
                "ioda.outages",
                &error,
                &ioda_url,
                fetched_at_ms,
                IODA_SOURCE,
            ));
            feeds_failed += 1;
        }
    }

    (envelopes, feeds_ok, feeds_failed)
}
