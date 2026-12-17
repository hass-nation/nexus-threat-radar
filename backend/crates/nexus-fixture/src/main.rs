//! SYNTHETIC TEST-FIXTURE PUBLISHER — NOT TELEMETRY.
//!
//! Publishes clearly labelled synthetic envelopes in the frozen FlatBuffers
//! wire format so the real `nexus-processor`, NATS JetStream, ClickHouse and
//! Zig gateway can be integration-tested without a Cloudflare Radar API token.
//! Every envelope carries `source = "synthetic_test_fixture"`, a `fixture://`
//! source URL, a label prefixed `SYNTHETIC FIXTURE`, and a payload notice. Do
//! not point production infrastructure at the database fed by this tool.

use anyhow::{Context, Result};
use async_nats::jetstream::{
    self,
    stream::{Config as StreamConfig, DiscardPolicy, StorageType},
};
use bytes::Bytes;
use nexus_core::{
    centroid,
    geo::H3Cells,
    model::{Flow, GeoDensity, Outage, SeriesSnapshot, TelemetryPoint},
    protocol::{encode_envelope, EnvelopeKind, TelemetryEnvelope},
};
use serde_json::{json, Value};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

const FIXTURE_SOURCE: &str = "synthetic_test_fixture";
const FIXTURE_WARNING: &str =
    "SYNTHETIC TEST FIXTURE — NOT CLOUDFLARE RADAR TELEMETRY. Pipeline integration test only.";
const STREAM_NAME: &str = "NEXUS_TELEMETRY";
const STREAM_SUBJECTS: &str = "nexus.telemetry.v1.>";
const HOUR_MS: u64 = 3_600_000;

const USAGE: &str = "\
nexus-fixture — SYNTHETIC test-fixture publisher (NOT telemetry)

USAGE:
    nexus-fixture [--nats <url>] [--help]

Publishes seven clearly labelled synthetic envelopes (attack L3/L7/BGP series,
geo, flows, outages, BGP events) to JetStream subject nexus.telemetry.v1.>,
then republishes the first envelope to exercise processor deduplication.
The L7 series ends with an injected outlier so the processor's modified
z-score detector emits an anomaly envelope.

Environment:
    NEXUS_NATS_URL   default nats://127.0.0.1:4222

WARNING: this is test data. Never present it as Cloudflare Radar telemetry.
Use a dedicated test database such as NEXUS_CLICKHOUSE_DATABASE=nexus_it.
";

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_millis() as u64)
        .unwrap_or(0)
}

fn geo_row(layer: &str, direction: &str, cc: &str, fallback_name: &str, value: f64) -> Option<GeoDensity> {
    let country = centroid::lookup(cc)?;
    let cells = H3Cells::from_lat_lon(country.lat, country.lon).ok()?;
    Some(GeoDensity {
        cc: cc.to_ascii_uppercase(),
        name: if country.name.trim().is_empty() {
            fallback_name.to_string()
        } else {
            country.name.clone()
        },
        layer: layer.to_string(),
        direction: direction.to_string(),
        value,
        unit: "%".to_string(),
        lat: country.lat,
        lon: country.lon,
        h3_r2: cells.r2,
        h3_r3: cells.r3,
        h3_r4: cells.r4,
    })
}

fn flow(layer: &str, origin_cc: &str, target_cc: &str, value: f64) -> Option<Flow> {
    let origin = centroid::lookup(origin_cc)?;
    let target = centroid::lookup(target_cc)?;
    Some(Flow {
        layer: layer.to_string(),
        origin_cc: origin_cc.to_string(),
        origin_name: origin.name.clone(),
        target_cc: target_cc.to_string(),
        target_name: target.name.clone(),
        value,
        unit: "%".to_string(),
        origin_lat: origin.lat,
        origin_lon: origin.lon,
        target_lat: target.lat,
        target_lon: target.lon,
    })
}

fn build_series(
    kind: EnvelopeKind,
    series_key: &str,
    snapshot_kind: &str,
    layer: &str,
    unit: &str,
    values: Vec<f64>,
    fetched_at_ms: u64,
) -> Result<TelemetryEnvelope> {
    let count = values.len() as u64;
    let start = fetched_at_ms.saturating_sub((count - 1) * HOUR_MS);
    let points: Vec<TelemetryPoint> = values
        .into_iter()
        .enumerate()
        .map(|(index, value)| TelemetryPoint {
            ts: start + index as u64 * HOUR_MS,
            value,
        })
        .collect();
    let label = format!("SYNTHETIC FIXTURE — {layer} {unit} series");
    let source_url = format!("fixture://synthetic/{series_key}");
    let snapshot = SeriesSnapshot {
        series_key: series_key.to_string(),
        kind: snapshot_kind.to_string(),
        label: label.clone(),
        layer: layer.to_string(),
        unit: unit.to_string(),
        agg_interval: "1h".to_string(),
        normalization: "RAW_VALUES".to_string(),
        points: points.clone(),
        observed_at: fetched_at_ms,
        fetched_at: fetched_at_ms,
        last_updated: fetched_at_ms,
        source: FIXTURE_SOURCE.to_string(),
        source_url: source_url.clone(),
        confidence: 0,
        date_start: None,
        date_end: None,
        notice: FIXTURE_WARNING.to_string(),
    };
    let payload_json = serde_json::to_string(&snapshot).context("serialize synthetic series payload")?;
    let mut envelope = TelemetryEnvelope::new(
        kind,
        series_key,
        fetched_at_ms,
        fetched_at_ms,
        source_url,
        fetched_at_ms,
        0,
        series_key,
        label,
        unit,
        payload_json,
        points,
    );
    envelope.source = FIXTURE_SOURCE.to_string();
    Ok(envelope)
}

fn mark(mut envelope: TelemetryEnvelope, label_suffix: &str) -> TelemetryEnvelope {
    envelope.source = FIXTURE_SOURCE.to_string();
    envelope.source_url = format!("fixture://synthetic/{}", envelope.kind.as_str());
    envelope.label = format!("SYNTHETIC FIXTURE — {label_suffix}");
    envelope
}

fn build_fixtures(fetched_at_ms: u64) -> Result<Vec<TelemetryEnvelope>> {
    let mut envelopes = Vec::new();

    // L3 bytes: varying baseline with no injected outlier (modified z-score
    // stays well below the 3.5 threshold; verified in the integration run).
    let l3_values: Vec<f64> = (0..24)
        .map(|i| 2_500_000.0 + ((i * 7 + 3) % 13) as f64 * 20_000.0)
        .collect();
    envelopes.push(build_series(
        EnvelopeKind::AttackL3,
        "attacks.layer3.bytes.global",
        "attack_l3",
        "L3",
        "bytes",
        l3_values,
        fetched_at_ms,
    )?);

    // L7 requests: stable baseline (1000..1040, MAD = 10) then an injected
    // outlier of 5000 at the latest point. This is synthetic, not an attack.
    let mut l7_values: Vec<f64> = (0..23).map(|i| 1000.0 + (i % 5) as f64 * 10.0).collect();
    l7_values.push(5000.0);
    envelopes.push(build_series(
        EnvelopeKind::AttackL7,
        "attacks.layer7.requests.global",
        "attack_l7",
        "L7",
        "requests",
        l7_values,
        fetched_at_ms,
    )?);

    // BGP updates: normal trailing baseline.
    let bgp_values: Vec<f64> = (0..24)
        .map(|i| {
            let base = 80.0 + (i % 7) as f64 * 3.0;
            if i == 23 { base + 4.0 } else { base }
        })
        .collect();
    envelopes.push(build_series(
        EnvelopeKind::BgpUpdates,
        "bgp.updates.global",
        "bgp_updates",
        "BGP",
        "updates",
        bgp_values,
        fetched_at_ms,
    )?);

    // Country aggregates use representative Natural Earth label points.
    let geo_rows: Vec<GeoDensity> = [
        ("L7", "origin", "US", "United States", 42.0),
        ("L7", "origin", "DE", "Germany", 11.5),
        ("L7", "target", "SG", "Singapore", 9.5),
        ("L7", "target", "BR", "Brazil", 6.25),
        ("L7", "target", "FR", "France", 4.2),
        ("L3", "origin", "US", "United States", 31.0),
    ]
    .into_iter()
    .filter_map(|(layer, direction, cc, name, value)| geo_row(layer, direction, cc, name, value))
    .collect();
    let geo_payload = serde_json::to_string(&geo_rows).context("serialize synthetic geo payload")?;
    envelopes.push(mark(
        TelemetryEnvelope::new(
            EnvelopeKind::Geo,
            "global",
            fetched_at_ms,
            fetched_at_ms,
            "fixture://synthetic/geo",
            fetched_at_ms,
            0,
            "geo",
            "geo",
            "%",
            geo_payload,
            Vec::new(),
        ),
        "country aggregates (not real attack locations)",
    ));

    let flows: Vec<Flow> = [
        ("L7", "US", "DE", 4.3),
        ("L7", "SG", "US", 3.1),
        ("L7", "BR", "FR", 1.4),
    ]
    .into_iter()
    .filter_map(|(layer, origin, target, value)| flow(layer, origin, target, value))
    .collect();
    let flows_payload = serde_json::to_string(&flows).context("serialize synthetic flows payload")?;
    envelopes.push(mark(
        TelemetryEnvelope::new(
            EnvelopeKind::Flows,
            "global",
            fetched_at_ms,
            fetched_at_ms,
            "fixture://synthetic/flows",
            fetched_at_ms,
            0,
            "flows",
            "flows",
            "%",
            flows_payload,
            Vec::new(),
        ),
        "origin→target flows (not observed attacks)",
    ));

    let outages = vec![Outage {
        id: "fixture-outage-1".to_string(),
        event_type: "outage".to_string(),
        scope: Some("country".to_string()),
        description: Some("SYNTHETIC TEST FIXTURE — not a real outage".to_string()),
        locations: vec!["US".to_string()],
        asns: vec![64496],
        start_date: "2026-12-17T00:00:00Z".to_string(),
        end_date: None,
        outage_cause: Some("fixture".to_string()),
        outage_type: Some("synthetic".to_string()),
        data_source: FIXTURE_SOURCE.to_string(),
        linked_url: None,
    }];
    let outages_payload = serde_json::to_string(&outages).context("serialize synthetic outages payload")?;
    envelopes.push(mark(
        TelemetryEnvelope::new(
            EnvelopeKind::Outages,
            "global",
            fetched_at_ms,
            fetched_at_ms,
            "fixture://synthetic/outages",
            fetched_at_ms,
            0,
            "outages",
            "outages",
            "",
            outages_payload,
            Vec::new(),
        ),
        "outage annotation (synthetic fixture)",
    ));

    let bgp_events: Vec<Value> = vec![json!({
        "id": "fixture-hijack-1",
        "event_type": "HIJACK",
        "event_category": "hijack",
        "description": "SYNTHETIC TEST FIXTURE — not a real BGP event",
        "start_time": "2026-12-17T00:00:00Z",
        "end_time": null,
        "prefixes": ["203.0.113.0/24"],
        "origin_asns": [64496],
        "target_asns": [64497],
        "source": FIXTURE_SOURCE
    })];
    let bgp_payload = serde_json::to_string(&bgp_events).context("serialize synthetic BGP events payload")?;
    envelopes.push(mark(
        TelemetryEnvelope::new(
            EnvelopeKind::BgpEvents,
            "global",
            fetched_at_ms,
            fetched_at_ms,
            "fixture://synthetic/bgp-events",
            fetched_at_ms,
            0,
            "bgp_events",
            "bgp_events",
            "events",
            bgp_payload,
            Vec::new(),
        ),
        "BGP event (synthetic fixture)",
    ));

    Ok(envelopes)
}

fn parse_args() -> Result<Option<String>> {
    let mut nats_url = std::env::var("NEXUS_NATS_URL")
        .ok()
        .filter(|value| !value.trim().is_empty())
        .unwrap_or_else(|| "nats://127.0.0.1:4222".to_string());
    let mut args = std::env::args().skip(1);
    while let Some(arg) = args.next() {
        match arg.as_str() {
            "--help" | "-h" => {
                print!("{USAGE}");
                return Ok(None);
            }
            "--nats" => {
                nats_url = args.next().context("--nats requires a URL")?;
            }
            other => anyhow::bail!("unknown argument: {other}\n\n{USAGE}"),
        }
    }
    Ok(Some(nats_url))
}

#[tokio::main]
async fn main() -> Result<()> {
    let Some(nats_url) = parse_args()? else {
        return Ok(());
    };

    eprintln!("WARNING: {FIXTURE_WARNING}");
    eprintln!("Do not present this data as Cloudflare Radar telemetry.");

    let fetched_at_ms = now_ms();
    let envelopes = build_fixtures(fetched_at_ms)?;

    let client = async_nats::connect(&nats_url)
        .await
        .with_context(|| format!("connect to NATS at {nats_url}"))?;
    let jetstream = jetstream::new(client);
    jetstream
        .get_or_create_stream(StreamConfig {
            name: STREAM_NAME.to_string(),
            subjects: vec![STREAM_SUBJECTS.to_string()],
            storage: StorageType::File,
            max_age: Duration::from_secs(24 * 60 * 60),
            max_bytes: 128 * 1024 * 1024,
            discard: DiscardPolicy::Old,
            ..Default::default()
        })
        .await
        .context("ensure JetStream stream NEXUS_TELEMETRY")?;

    let mut first: Option<(String, Bytes)> = None;
    for envelope in &envelopes {
        let encoded = encode_envelope(envelope).context("encode FlatBuffers fixture envelope")?;
        let subject = envelope.kind.subject();
        let bytes = Bytes::from(encoded);
        let ack = jetstream
            .publish(subject.clone(), bytes.clone())
            .await
            .with_context(|| format!("publish {subject}"))?;
        tokio::time::timeout(Duration::from_secs(10), ack)
            .await
            .context("timeout waiting for JetStream publish ack")?
            .context("JetStream rejected fixture envelope")?;
        println!(
            "published synthetic fixture kind={} subject={subject} bytes={} event_id={}",
            envelope.kind.as_str(),
            bytes.len(),
            envelope.event_id
        );
        if first.is_none() {
            first = Some((subject, bytes));
        }
    }

    // Give the processor a moment to persist the originals, then republish the
    // first envelope. The processor's bounded dedupe should acknowledge it as a
    // duplicate without writing new rows.
    tokio::time::sleep(Duration::from_millis(1500)).await;
    if let Some((subject, bytes)) = first {
        let ack = jetstream
            .publish(subject.clone(), bytes)
            .await
            .context("republish first fixture for dedupe check")?;
        tokio::time::timeout(Duration::from_secs(10), ack)
            .await
            .context("timeout waiting for duplicate publish ack")?
            .context("JetStream rejected duplicate fixture envelope")?;
        println!("republished first synthetic fixture on {subject} to exercise dedupe");
    }

    println!(
        "done: published {} synthetic fixture envelopes at fetched_at_ms={fetched_at_ms}. \
         This is test data, not Cloudflare Radar telemetry.",
        envelopes.len()
    );
    Ok(())
}
