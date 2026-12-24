//! NEXUS live telemetry ingestion engine.
//!
//! With `CLOUDFLARE_API_TOKEN` it polls documented Cloudflare Radar endpoints.
//! Without a token (or with `--source free`) it polls free public feeds:
//! SANS ISC DShield, RIPEstat, IODA and api.country.is. Each response is
//! normalized into the canonical NEXUS models, encoded as FlatBuffers and
//! published to NATS JetStream. A feed failure is isolated: other feeds still
//! publish and a diagnostic `Status` envelope records the failure.
//!
//! No synthetic telemetry is generated or published by this binary.

use anyhow::{bail, Context, Result};
use async_nats::header::HeaderMap;
use async_nats::jetstream::stream::{Config as StreamConfig, DiscardPolicy, StorageType};
use async_nats::jetstream;
use bytes::Bytes;
use nexus_core::cloudflare::{
    self, build_bgp_events_envelope, build_flows_envelope, build_geo_envelope, build_outages_envelope,
    build_series_envelope, build_status_envelope, GeoGroup, RawFlow, RawTopLocation, SeriesSpec,
    BGP_SPEC, LAYER3_SPEC, LAYER7_SPEC,
};
use nexus_core::config::{
    cloudflare_token_from_env, IngestConfig, OtelConfig,
};
use nexus_core::model::{Outage, SeriesSnapshot};
use nexus_core::protocol::{encode_envelope, EnvelopeKind, TelemetryEnvelope};
use nexus_core::telemetry::{current_traceparent, init_tracing};
use serde_json::Value;
use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tokio::sync::Semaphore;
use tokio::task::JoinSet;
use tracing::{error, info, info_span, warn, Instrument};

mod free;

const STREAM_NAME: &str = "NEXUS_TELEMETRY";
const STREAM_SUBJECTS: &str = "nexus.telemetry.v1.>";
const STREAM_MAX_AGE_SECS: u64 = 24 * 60 * 60;
const STREAM_MAX_BYTES: i64 = 128 * 1024 * 1024;
const PUBLISH_ACK_TIMEOUT_SECS: u64 = 10;

const USAGE: &str = "\
nexus-ingest — NEXUS live threat ingestion engine

USAGE:
    nexus-ingest [--once] [--source auto|cloudflare|free] [--help]

OPTIONS:
    --once              Run one complete poll cycle, publish the envelopes, then exit.
    --source <mode>     auto (default): Cloudflare if CLOUDFLARE_API_TOKEN is set,
                        otherwise free public feeds.
                        cloudflare: documented Cloudflare Radar API (token required).
                        free: SANS ISC DShield, RIPEstat, IODA and api.country.is
                        (no token required).
    --help              Print this help text and exit.

ENVIRONMENT:
    CLOUDFLARE_API_TOKEN    Optional Cloudflare API token (Account > Radar > Read).

FREE FEEDS (no token):
    SANS ISC DShield daily attack summaries
    SANS ISC DShield top attack-source IPs + api.country.is country lookup
    RIPEstat BGP update activity for AS13335
    IODA Internet outage alerts

See .env.example for all configuration variables. Data is aggregate public
threat telemetry, not individually observed attacks.
";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Mode {
    Loop,
    Once,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum SourceArg {
    Auto,
    Cloudflare,
    Free,
}

enum Cli {
    Help,
    Run { mode: Mode, source: SourceArg },
}

fn parse_cli() -> std::result::Result<Cli, String> {
    let mut mode = Mode::Loop;
    let mut source = SourceArg::Auto;
    let mut args = std::env::args().skip(1);
    while let Some(argument) = args.next() {
        match argument.as_str() {
            "--help" | "-h" => return Ok(Cli::Help),
            "--once" => mode = Mode::Once,
            "--source" => {
                let value = args
                    .next()
                    .ok_or_else(|| "--source requires auto, cloudflare or free".to_string())?;
                source = match value.as_str() {
                    "auto" => SourceArg::Auto,
                    "cloudflare" => SourceArg::Cloudflare,
                    "free" => SourceArg::Free,
                    other => {
                        return Err(format!(
                            "unknown source: {other} (expected auto, cloudflare or free)"
                        ))
                    }
                };
            }
            other => return Err(format!("unknown argument: {other}")),
        }
    }
    Ok(Cli::Run { mode, source })
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_millis() as u64)
        .unwrap_or(0)
}

/// One documented Radar feed fetch task.
#[derive(Debug, Clone, Copy)]
enum FeedTask {
    Series(SeriesSpec),
    Geo {
        name: &'static str,
        layer: &'static str,
        direction: &'static str,
        path: &'static str,
    },
    Flows,
    Outages,
    Bgp {
        name: &'static str,
        category: &'static str,
        path: &'static str,
    },
}

impl FeedTask {
    fn name(&self) -> &'static str {
        match self {
            Self::Series(spec) => spec.series_key,
            Self::Geo { name, .. } => name,
            Self::Flows => "flows.l7",
            Self::Outages => "outages",
            Self::Bgp { name, .. } => name,
        }
    }
}

#[derive(Debug)]
enum FeedData {
    Series {
        spec: SeriesSpec,
        snapshot: Box<SeriesSnapshot>,
    },
    Geo {
        layer: &'static str,
        direction: &'static str,
        rows: Vec<RawTopLocation>,
    },
    Flows {
        rows: Vec<RawFlow>,
    },
    Outages {
        rows: Vec<Outage>,
    },
    BgpEvents {
        rows: Vec<Value>,
    },
}

#[derive(Debug)]
struct FeedOutcome {
    name: &'static str,
    url: String,
    result: std::result::Result<FeedData, String>,
}

fn feed_tasks(cfg: &IngestConfig) -> Vec<FeedTask> {
    let _ = cfg;
    vec![
        FeedTask::Series(LAYER3_SPEC),
        FeedTask::Series(LAYER7_SPEC),
        FeedTask::Series(BGP_SPEC),
        FeedTask::Geo {
            name: "geo.l3.origin",
            layer: "L3",
            direction: "origin",
            path: "/attacks/layer3/top/locations/origin",
        },
        FeedTask::Geo {
            name: "geo.l3.target",
            layer: "L3",
            direction: "target",
            path: "/attacks/layer3/top/locations/target",
        },
        FeedTask::Geo {
            name: "geo.l7.origin",
            layer: "L7",
            direction: "origin",
            path: "/attacks/layer7/top/locations/origin",
        },
        FeedTask::Geo {
            name: "geo.l7.target",
            layer: "L7",
            direction: "target",
            path: "/attacks/layer7/top/locations/target",
        },
        FeedTask::Flows,
        FeedTask::Outages,
        FeedTask::Bgp {
            name: "bgp.hijacks",
            category: "hijack",
            path: "/bgp/hijacks/events",
        },
        FeedTask::Bgp {
            name: "bgp.leaks",
            category: "leak",
            path: "/bgp/leaks/events",
        },
    ]
}

fn feed_url(cfg: &IngestConfig, task: &FeedTask) -> String {
    let base = &cfg.radar_base_url;
    match task {
        FeedTask::Series(spec) => {
            let mut params = vec![
                ("dateRange", cfg.feed_date_range.clone()),
                ("aggInterval", cfg.agg_interval.clone()),
            ];
            if spec.envelope_kind == EnvelopeKind::AttackL3 {
                params.push(("metric", "BYTES".to_string()));
            }
            let name = match spec.envelope_kind {
                EnvelopeKind::AttackL3 => "attack_l3",
                EnvelopeKind::AttackL7 => "attack_l7",
                EnvelopeKind::BgpUpdates => "bgp_updates",
                _ => "series",
            };
            params.push(("name", name.to_string()));
            params.push(("format", "json".to_string()));
            cloudflare::build_radar_url(base, spec.path, &params)
        }
        FeedTask::Geo { path, .. } => cloudflare::build_radar_url(
            base,
            path,
            &[
                ("dateRange", cfg.feed_date_range.clone()),
                ("limit", cfg.geo_limit.to_string()),
                ("format", "json".to_string()),
            ],
        ),
        FeedTask::Flows => cloudflare::build_radar_url(
            base,
            "/attacks/layer7/top/attacks",
            &[
                ("dateRange", cfg.feed_date_range.clone()),
                ("limit", cfg.geo_limit.to_string()),
                ("format", "json".to_string()),
            ],
        ),
        FeedTask::Outages => cloudflare::build_radar_url(
            base,
            "/annotations/outages",
            &[
                ("limit", cfg.outage_limit.to_string()),
                ("offset", "0".to_string()),
                ("dateRange", cfg.outage_date_range.clone()),
                ("format", "json".to_string()),
            ],
        ),
        // BGP hijack/leak events use a fixed 7d window (there is no
        // separate config knob; outages above use outage_date_range).
        FeedTask::Bgp { path, .. } => cloudflare::build_radar_url(
            base,
            path,
            &[
                ("dateRange", "7d".to_string()),
                ("limit", cfg.bgp_event_limit.to_string()),
                ("format", "json".to_string()),
            ],
        ),
    }
}

fn truncate_for_log(text: &str, limit: usize) -> String {
    let mut result: String = text.chars().take(limit).collect();
    if text.chars().count() > limit {
        result.push_str("...");
    }
    result
}

/// Fetch one JSON document with an explicit token, timeout (on the shared
/// client) and a hard response-size cap.
async fn fetch_json(
    client: &reqwest::Client,
    token: &str,
    url: &str,
    max_bytes: usize,
) -> std::result::Result<Value, String> {
    let mut response = client
        .get(url)
        .header(reqwest::header::AUTHORIZATION, format!("Bearer {token}"))
        .header(reqwest::header::ACCEPT, "application/json")
        .send()
        .await
        .map_err(|error| format!("request failed: {error}"))?;

    let status = response.status();
    if !status.is_success() {
        let body = response.text().await.unwrap_or_default();
        let clean = body.replace(['\r', '\n'], " ");
        return Err(format!(
            "Cloudflare returned HTTP {status}: {}",
            truncate_for_log(clean.trim(), 300)
        ));
    }
    if let Some(length) = response.content_length() {
        if length > max_bytes as u64 {
            return Err(format!(
                "response Content-Length {length} exceeds NEXUS_MAX_RESPONSE_BYTES={max_bytes}"
            ));
        }
    }
    // Accumulate chunk by chunk so the cap is enforced while streaming;
    // a chunked/no-Content-Length oversized body is rejected as soon as it
    // crosses the limit instead of being fully materialized first.
    let mut bytes: Vec<u8> = Vec::new();
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|error| format!("reading response body failed: {error}"))?
    {
        if bytes.len() + chunk.len() > max_bytes {
            return Err(format!(
                "response body exceeds NEXUS_MAX_RESPONSE_BYTES={max_bytes} (>{} bytes received)",
                bytes.len() + chunk.len()
            ));
        }
        bytes.extend_from_slice(&chunk);
    }
    serde_json::from_slice(&bytes).map_err(|error| format!("invalid JSON: {error}"))
}

async fn run_feed_task(
    task: FeedTask,
    url: String,
    client: reqwest::Client,
    token: String,
    fetched_at_ms: u64,
    max_bytes: usize,
) -> FeedOutcome {
    let span = info_span!("feed.fetch", feed = task.name());
    async move {
        let result = async {
            let value = fetch_json(&client, &token, &url, max_bytes).await?;
            match task {
                FeedTask::Series(spec) => {
                    let snapshot = cloudflare::parse_timeseries_response(&value, &spec, &url, fetched_at_ms)
                        .map_err(|error| format!("parse timeseries: {error}"))?;
                    Ok(FeedData::Series {
                        spec,
                        snapshot: Box::new(snapshot),
                    })
                }
                FeedTask::Geo { layer, direction, .. } => {
                    let rows = cloudflare::parse_top_locations_response(&value, direction)
                        .map_err(|error| format!("parse top locations: {error}"))?;
                    Ok(FeedData::Geo { layer, direction, rows })
                }
                FeedTask::Flows => {
                    let rows = cloudflare::parse_top_attacks_response(&value)
                        .map_err(|error| format!("parse top attacks: {error}"))?;
                    Ok(FeedData::Flows { rows })
                }
                FeedTask::Outages => {
                    let rows = cloudflare::parse_outages_response(&value)
                        .map_err(|error| format!("parse outages: {error}"))?;
                    Ok(FeedData::Outages { rows })
                }
                FeedTask::Bgp { category, .. } => {
                    let rows = cloudflare::parse_bgp_events_response(&value, category)
                        .map_err(|error| format!("parse BGP events: {error}"))?;
                    Ok(FeedData::BgpEvents { rows })
                }
            }
        }
        .await;

        match &result {
            Ok(_) => info!(feed = task.name(), "feed fetched"),
            Err(error) => warn!(feed = task.name(), %error, "feed fetch failed"),
        }
        FeedOutcome {
            name: task.name(),
            url,
            result,
        }
    }
    .instrument(span)
    .await
}

/// Fetch every feed concurrently, bounded by the semaphore. Task panics are
/// converted into failed feed outcomes rather than aborting the poll.
async fn poll_all(
    http: &reqwest::Client,
    cfg: &IngestConfig,
    token: &str,
    fetched_at_ms: u64,
) -> Vec<FeedOutcome> {
    let semaphore = Arc::new(Semaphore::new(cfg.fetch_concurrency));
    let mut tasks = JoinSet::new();

    for task in feed_tasks(cfg) {
        let url = feed_url(cfg, &task);
        let permit = match semaphore.clone().acquire_owned().await {
            Ok(permit) => permit,
            Err(_) => {
                error!("fetch semaphore closed unexpectedly");
                break;
            }
        };
        let client = http.clone();
        let token = token.to_string();
        let max_bytes = cfg.max_response_bytes;
        tasks.spawn(async move {
            let _permit = permit;
            run_feed_task(task, url, client, token, fetched_at_ms, max_bytes).await
        });
    }

    let mut outcomes = Vec::new();
    while let Some(joined) = tasks.join_next().await {
        match joined {
            Ok(outcome) => outcomes.push(outcome),
            Err(error) => {
                error!(%error, "feed task failed to join");
                outcomes.push(FeedOutcome {
                    name: "unknown",
                    url: String::new(),
                    result: Err(format!("feed task join error: {error}")),
                });
            }
        }
    }
    // Deterministic order keeps logs and tests stable.
    outcomes.sort_by(|left, right| left.name.cmp(right.name));
    outcomes
}

/// Convert feed outcomes into envelopes. Failed feeds produce `Status`
/// envelopes; successful geo endpoints are combined into one Geo envelope.
fn envelopes_from_outcomes(outcomes: Vec<FeedOutcome>, fetched_at_ms: u64) -> Vec<TelemetryEnvelope> {
    let mut envelopes: Vec<TelemetryEnvelope> = Vec::new();
    let mut geo_groups: Vec<GeoGroup> = Vec::new();

    for outcome in outcomes {
        let FeedOutcome { name, url, result } = outcome;
        match result {
            Ok(FeedData::Series { spec, snapshot }) => match build_series_envelope(&spec, &snapshot) {
                Ok(envelope) => envelopes.push(envelope),
                Err(error) => {
                    warn!(feed = name, %error, "series snapshot serialization failed");
                    envelopes.push(build_status_envelope(
                        name,
                        Some(&format!("snapshot error: {error}")),
                        fetched_at_ms,
                        &url,
                    ));
                }
            },
            Ok(FeedData::Geo { layer, direction, rows }) => {
                geo_groups.push(GeoGroup {
                    layer,
                    direction,
                    rows,
                    source_url: url,
                });
            }
            Ok(FeedData::Flows { rows }) => {
                if let Some(envelope) = build_flows_envelope(&rows, fetched_at_ms, &url) {
                    envelopes.push(envelope);
                } else {
                    envelopes.push(build_status_envelope(
                        name,
                        Some("could not serialize flows"),
                        fetched_at_ms,
                        &url,
                    ));
                }
            }
            Ok(FeedData::Outages { rows }) => {
                if let Some(envelope) = build_outages_envelope(&rows, fetched_at_ms, &url) {
                    envelopes.push(envelope);
                } else {
                    envelopes.push(build_status_envelope(
                        name,
                        Some("could not serialize outages"),
                        fetched_at_ms,
                        &url,
                    ));
                }
            }
            Ok(FeedData::BgpEvents { rows }) => {
                if let Some(envelope) = build_bgp_events_envelope(&rows, fetched_at_ms, &url) {
                    envelopes.push(envelope);
                } else {
                    envelopes.push(build_status_envelope(
                        name,
                        Some("could not serialize BGP events"),
                        fetched_at_ms,
                        &url,
                    ));
                }
            }
            Err(error) => {
                envelopes.push(build_status_envelope(
                    name,
                    Some(&error),
                    fetched_at_ms,
                    &url,
                ));
            }
        }
    }

    if let Some(envelope) = build_geo_envelope(&geo_groups, fetched_at_ms) {
        envelopes.push(envelope);
    }
    envelopes
}

#[derive(Debug, Default, Clone, Copy, PartialEq, Eq)]
struct PublishSummary {
    total: usize,
    published: usize,
    failed: usize,
    data_published: usize,
    status_published: usize,
    bytes: usize,
}

async fn publish_envelopes(
    jetstream: &jetstream::Context,
    envelopes: &[TelemetryEnvelope],
) -> Result<PublishSummary> {
    let mut summary = PublishSummary {
        total: envelopes.len(),
        ..PublishSummary::default()
    };

    for envelope in envelopes {
        let encoded = encode_envelope(envelope)
            .with_context(|| format!("encode {:?} envelope {}", envelope.kind, envelope.event_id))?;
        let subject = envelope.kind.subject();
        let payload = Bytes::from(encoded);
        let payload_len = payload.len();
        let is_status = envelope.kind == EnvelopeKind::Status;

        // Propagate W3C trace context only when an OpenTelemetry span context
        // exists. Without OTel, messages are published header-free so minimal
        // core NATS subscribers receive plain MSG deliveries.
        let traceparent = current_traceparent();
        let publish = async {
            if let Some(traceparent) = traceparent {
                let mut headers = HeaderMap::new();
                headers.append("traceparent", traceparent.as_str());
                jetstream
                    .publish_with_headers(subject.clone(), headers, payload)
                    .await
            } else {
                jetstream.publish(subject.clone(), payload).await
            }
        }
        .await;

        match publish {
            Ok(ack_future) => {
                match tokio::time::timeout(Duration::from_secs(PUBLISH_ACK_TIMEOUT_SECS), ack_future).await {
                    Ok(Ok(_ack)) => {
                        summary.published += 1;
                        summary.bytes += payload_len;
                        if is_status {
                            summary.status_published += 1;
                        } else {
                            summary.data_published += 1;
                        }
                        info!(
                            kind = ?envelope.kind,
                            event_id = %envelope.event_id,
                            subject = %subject,
                            bytes = payload_len,
                            "envelope published"
                        );
                    }
                    Ok(Err(error)) => {
                        summary.failed += 1;
                        warn!(%subject, %error, "JetStream publish ack failed");
                    }
                    Err(_) => {
                        summary.failed += 1;
                        warn!(%subject, "JetStream publish ack timed out");
                    }
                }
            }
            Err(error) => {
                summary.failed += 1;
                warn!(%subject, %error, "JetStream publish failed");
            }
        }
    }
    Ok(summary)
}

async fn connect_nats(url: &str, once: bool) -> Result<async_nats::Client> {
    if once {
        for attempt in 1..=3u64 {
            match async_nats::connect(url).await {
                Ok(client) => return Ok(client),
                Err(error) if attempt == 3 => {
                    return Err(error).with_context(|| format!("connect to NATS at {url}"));
                }
                Err(error) => {
                    warn!(attempt, %error, "NATS connect failed; retrying");
                    tokio::time::sleep(Duration::from_millis(500 * attempt)).await;
                }
            }
        }
        unreachable!("loop returns on third attempt");
    }

    let mut delay_ms = 250u64;
    loop {
        match async_nats::connect(url).await {
            Ok(client) => {
                info!(%url, "connected to NATS");
                return Ok(client);
            }
            Err(error) => {
                warn!(%url, %error, delay_ms, "NATS connect failed; retrying");
                tokio::select! {
                    _ = tokio::time::sleep(Duration::from_millis(delay_ms)) => {}
                    _ = tokio::signal::ctrl_c() => bail!("interrupted while waiting for NATS"),
                }
                delay_ms = (delay_ms * 2).min(10_000);
            }
        }
    }
}

async fn ensure_stream(jetstream: &jetstream::Context) -> Result<()> {
    let config = StreamConfig {
        name: STREAM_NAME.to_string(),
        subjects: vec![STREAM_SUBJECTS.to_string()],
        storage: StorageType::File,
        max_age: Duration::from_secs(STREAM_MAX_AGE_SECS),
        max_bytes: STREAM_MAX_BYTES,
        discard: DiscardPolicy::Old,
        ..Default::default()
    };
    let mut stream = jetstream
        .get_or_create_stream(config)
        .await
        .context("ensure JetStream stream NEXUS_TELEMETRY")?;
    let info = stream
        .info()
        .await
        .context("read NEXUS_TELEMETRY stream info")?;
    info!(
        stream = %info.config.name,
        subjects = ?info.config.subjects,
        messages = info.state.messages,
        bytes = info.state.bytes,
        "JetStream stream ready"
    );
    Ok(())
}

async fn run_once_or_loop(mode: Mode, cfg: IngestConfig, token: Option<String>) -> Result<()> {
    let http = reqwest::Client::builder()
        .timeout(Duration::from_secs(cfg.http_timeout_seconds))
        .connect_timeout(Duration::from_secs(5))
        .user_agent(concat!("nexus-ingest/", env!("CARGO_PKG_VERSION")))
        .build()
        .context("build HTTP client")?;
    let geo_cache: free::GeoCache = Arc::new(Mutex::new(HashMap::new()));

    let client = connect_nats(&cfg.nats_url, mode == Mode::Once).await?;
    // The JetStream context keeps its own client clone; async-nats handles
    // reconnects and replays pending subscriptions automatically.
    let jetstream = jetstream::new(client);
    ensure_stream(&jetstream).await?;

    let mut interval = tokio::time::interval(Duration::from_secs(cfg.poll_seconds));
    interval.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);

    loop {
        if mode == Mode::Loop {
            let tick = tokio::select! {
                _ = interval.tick() => true,
                _ = tokio::signal::ctrl_c() => false,
            };
            if !tick {
                info!("shutdown signal received");
                return Ok(());
            }
        }

        let fetched_at_ms = now_ms();
        let poll_span = info_span!("poll", fetched_at_ms);
        let outcome: Result<(PublishSummary, usize, usize)> = async {
            let (envelopes, feeds_ok, feeds_failed) = if let Some(token) = token.as_deref() {
                let outcomes = poll_all(&http, &cfg, token, fetched_at_ms).await;
                let feeds_failed = outcomes.iter().filter(|outcome| outcome.result.is_err()).count();
                let feeds_ok = outcomes.len().saturating_sub(feeds_failed);
                (envelopes_from_outcomes(outcomes, fetched_at_ms), feeds_ok, feeds_failed)
            } else {
                free::poll_free(&http, &cfg, &geo_cache, fetched_at_ms).await
            };
            let summary = publish_envelopes(&jetstream, &envelopes).await?;
            Ok((summary, feeds_ok, feeds_failed))
        }
        .instrument(poll_span)
        .await;

        let (summary, feeds_ok, feeds_failed) = match outcome {
            Ok(values) => values,
            Err(error) => {
                error!(%error, "poll cycle failed");
                if mode == Mode::Once {
                    return Err(error);
                }
                // async-nats reconnects the JetStream client in the background;
                // the next tick reuses the same stream handle.
                continue;
            }
        };

        info!(
            feeds_ok,
            feeds_failed,
            envelopes = summary.total,
            published = summary.published,
            data_published = summary.data_published,
            status_published = summary.status_published,
            failed = summary.failed,
            bytes = summary.bytes,
            mode = ?mode,
            "poll cycle complete"
        );

        if mode == Mode::Once {
            if summary.failed > 0 {
                bail!(
                    "{} of {} envelopes failed to publish",
                    summary.failed,
                    summary.total
                );
            }
            if summary.data_published == 0 {
                bail!(
                    "no live telemetry envelopes published ({} feed(s) failed); inspect feed logs",
                    feeds_failed
                );
            }
            return Ok(());
        }
    }
}

#[tokio::main]
async fn main() {
    let (mode, source_arg) = match parse_cli() {
        Ok(Cli::Help) => {
            print!("{USAGE}");
            return;
        }
        Ok(Cli::Run { mode, source }) => (mode, source),
        Err(error) => {
            eprintln!("error: {error}\n\n{USAGE}");
            std::process::exit(2);
        }
    };

    let cloudflare_token = cloudflare_token_from_env();
    let use_cloudflare = match source_arg {
        SourceArg::Auto => cloudflare_token.is_some(),
        SourceArg::Cloudflare => {
            if cloudflare_token.is_none() {
                eprintln!(
                    "configuration error: --source cloudflare requires CLOUDFLARE_API_TOKEN.\n\
                     Create a Cloudflare API token with Account > Radar > Read and export it as CLOUDFLARE_API_TOKEN.\n\
                     Use --source free (or auto without a token) for free public feeds."
                );
                std::process::exit(2);
            }
            true
        }
        SourceArg::Free => false,
    };
    let token = if use_cloudflare { cloudflare_token } else { None };

    let otel_config = OtelConfig::from_env("nexus-ingest");
    let _tracing_guard = match init_tracing(&otel_config) {
        Ok(guard) => guard,
        Err(error) => {
            eprintln!("failed to initialize tracing: {error:#}");
            std::process::exit(1);
        }
    };

    let cfg = match IngestConfig::from_env() {
        Ok(cfg) => cfg,
        Err(error) => {
            error!(%error, "invalid configuration");
            std::process::exit(2);
        }
    };

    info!(
        source = if token.is_some() { "cloudflare_radar" } else { "free_public_feeds" },
        base_url = %cfg.radar_base_url,
        nats_url = %cfg.nats_url,
        poll_seconds = cfg.poll_seconds,
        concurrency = cfg.fetch_concurrency,
        otel = otel_config.enabled(),
        mode = ?mode,
        "nexus-ingest starting (live aggregate telemetry only)"
    );

    if let Err(error) = run_once_or_loop(mode, cfg, token).await {
        error!(error = %format!("{error:#}"), "nexus-ingest stopped with an error");
        eprintln!("nexus-ingest error: {error:#}");
        std::process::exit(1);
    }
}
