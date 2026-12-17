//! NEXUS distributed telemetry processor.
//!
//! Consumes binary FlatBuffers envelopes from the durable JetStream consumer
//! `nexus-processor`, deduplicates by event id, persists series/snapshots/
//! anomalies to ClickHouse, computes modified z-score anomalies against a
//! trailing baseline, and publishes anomaly envelopes for fan-out.
//!
//! Delivery is at-least-once. Updates are idempotent because ClickHouse tables
//! use ReplacingMergeTree and because the in-memory dedupe set records an event
//! only after persistence (and anomaly publication) has succeeded.

use anyhow::{bail, Context, Result};
use async_nats::jetstream::consumer::{pull, AckPolicy, DeliverPolicy, PullConsumer};
use async_nats::jetstream::message::AckKind;
use async_nats::jetstream::stream::{Config as StreamConfig, DiscardPolicy, StorageType};
use async_nats::jetstream::{self, Context as JetStreamContext, Message as JetStreamMessage};
use bytes::Bytes;
use futures_util::StreamExt;
use nexus_core::analytics::detect_anomaly;
use nexus_core::clickhouse::{
    json_lines, make_anomaly_row, make_series_point_rows, make_snapshot_row,
    series_snapshot_from_envelope,
};
use nexus_core::cloudflare::build_anomaly_envelope;
use nexus_core::config::{OtelConfig, ProcessorConfig};
use nexus_core::dedupe::BoundedDedupe;
use nexus_core::model::Anomaly;
use nexus_core::protocol::{
    compute_event_id, decode_envelope, encode_envelope, EnvelopeKind,
};
use nexus_core::telemetry::init_tracing;
use serde_json::Value;
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tokio::sync::mpsc;
use tracing::{debug, error, info, info_span, warn, Instrument};

const STREAM_NAME: &str = "NEXUS_TELEMETRY";
const STREAM_SUBJECTS: &str = "nexus.telemetry.v1.>";
const CONSUMER_NAME: &str = "nexus-processor";
const STREAM_MAX_AGE_SECS: u64 = 24 * 60 * 60;
const STREAM_MAX_BYTES: i64 = 128 * 1024 * 1024;
const FETCH_EXPIRES_SECS: u64 = 5;
const FETCH_RETRY_BACKOFF_SECS: u64 = 2;
const INSERT_ATTEMPTS: u32 = 5;
const CLICKHOUSE_TIMEOUT_SECS: u64 = 10;
const ANOMALY_PUBLISH_ACK_SECS: u64 = 10;

const USAGE: &str = "\
nexus-processor — NEXUS JetStream -> ClickHouse telemetry processor

USAGE:
    nexus-processor [--help]

Consumes the durable pull consumer `nexus-processor` on stream
NEXUS_TELEMETRY, deduplicates, writes nexus.snapshots / nexus.series_points /
nexus.anomalies to ClickHouse via the HTTP interface, and detects anomalies
with a modified z-score against a trailing baseline.

Environment: see .env.example (NEXUS_NATS_URL, NEXUS_CLICKHOUSE_*,
NEXUS_BATCH_SIZE, NEXUS_DEDUPE_CAPACITY, NEXUS_ANOMALY_*, NEXUS_RETRY_*).
OTEL_EXPORTER_OTLP_ENDPOINT enables OTLP span export when set.
";

fn parse_cli() -> std::result::Result<bool, String> {
    let mut help = false;
    for argument in std::env::args().skip(1) {
        match argument.as_str() {
            "--help" | "-h" => help = true,
            other => return Err(format!("unknown argument: {other}")),
        }
    }
    Ok(help)
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_millis() as u64)
        .unwrap_or(0)
}

fn truncate_for_log(text: &str, limit: usize) -> String {
    let mut result: String = text.chars().take(limit).collect();
    if text.chars().count() > limit {
        result.push_str("...");
    }
    result
}

#[derive(Clone)]
struct ClickHouseWriter {
    client: reqwest::Client,
    base_url: String,
    database: String,
    user: String,
    password: String,
    retry_base_ms: u64,
    retry_max_ms: u64,
}

impl ClickHouseWriter {
    fn new(cfg: &ProcessorConfig) -> Result<Self> {
        if cfg.clickhouse_database.is_empty()
            || !cfg
                .clickhouse_database
                .bytes()
                .all(|byte| byte.is_ascii_alphanumeric() || byte == b'_')
        {
            bail!("NEXUS_CLICKHOUSE_DATABASE must contain only ASCII alphanumerics and underscore");
        }
        let client = reqwest::Client::builder()
            .timeout(Duration::from_secs(CLICKHOUSE_TIMEOUT_SECS))
            .connect_timeout(Duration::from_secs(3))
            .user_agent(concat!("nexus-processor/", env!("CARGO_PKG_VERSION")))
            .build()
            .context("build ClickHouse HTTP client")?;
        Ok(Self {
            client,
            base_url: cfg.clickhouse_url.clone(),
            database: cfg.clickhouse_database.clone(),
            user: cfg.clickhouse_user.clone(),
            password: cfg.clickhouse_password.clone(),
            retry_base_ms: cfg.retry_base_ms,
            retry_max_ms: cfg.retry_max_ms,
        })
    }

    async fn try_insert(&self, table: &str, body: &str) -> Result<()> {
        let mut url = reqwest::Url::parse(&self.base_url)
            .with_context(|| format!("invalid NEXUS_CLICKHOUSE_URL {:?}", self.base_url))?;
        url.query_pairs_mut()
            .append_pair("database", &self.database)
            .append_pair("query", &format!("INSERT INTO {table} FORMAT JSONEachRow"));
        let mut request = self
            .client
            .post(url)
            .header(reqwest::header::CONTENT_TYPE, "text/plain; charset=utf-8")
            .body(body.to_string());
        if !self.user.is_empty() {
            request = request.header("X-ClickHouse-User", &self.user);
        }
        if !self.password.is_empty() {
            request = request.header("X-ClickHouse-Key", &self.password);
        }
        let response = request.send().await.context("ClickHouse HTTP request failed")?;
        let status = response.status();
        if !status.is_success() {
            let text = response.text().await.unwrap_or_default();
            let clean = text.replace(['\r', '\n'], " ");
            bail!(
                "ClickHouse insert into {table} failed with HTTP {status}: {}",
                truncate_for_log(clean.trim(), 400)
            );
        }
        Ok(())
    }

    /// Insert rows into a fixed, allowlisted NEXUS table with bounded
    /// exponential retries. Never ack a message until this succeeds.
    async fn insert_rows(&self, table: &str, rows: &[Value]) -> Result<()> {
        let table = match table {
            "snapshots" => "snapshots",
            "series_points" => "series_points",
            "anomalies" => "anomalies",
            other => bail!("unknown ClickHouse table {other}"),
        };
        if rows.is_empty() {
            return Ok(());
        }
        let body = json_lines(rows).context("serialize ClickHouse rows")?;
        let mut delay_ms = self.retry_base_ms.max(1);

        for attempt in 1..=INSERT_ATTEMPTS {
            match self.try_insert(table, &body).await {
                Ok(()) => return Ok(()),
                Err(error) if attempt == INSERT_ATTEMPTS => {
                    return Err(error).with_context(|| {
                        format!(
                            "ClickHouse insert into {table} failed after {INSERT_ATTEMPTS} attempts"
                        )
                    });
                }
                Err(error) => {
                    warn!(
                        table,
                        attempt,
                        delay_ms,
                        error = %format!("{error:#}"),
                        "ClickHouse insert failed; retrying"
                    );
                    tokio::time::sleep(Duration::from_millis(delay_ms)).await;
                    delay_ms = delay_ms.saturating_mul(2).min(self.retry_max_ms.max(1));
                }
            }
        }
        unreachable!("retry loop returns on the last attempt");
    }
}

/// Ensure the bounded JetStream stream and durable pull consumer exist.
async fn ensure_topology(jetstream: &JetStreamContext, cfg: &ProcessorConfig) -> Result<()> {
    let stream = jetstream
        .get_or_create_stream(StreamConfig {
            name: STREAM_NAME.to_string(),
            subjects: vec![STREAM_SUBJECTS.to_string()],
            storage: StorageType::File,
            max_age: Duration::from_secs(STREAM_MAX_AGE_SECS),
            max_bytes: STREAM_MAX_BYTES,
            discard: DiscardPolicy::Old,
            ..Default::default()
        })
        .await
        .context("ensure JetStream stream NEXUS_TELEMETRY")?;

    let consumer_config = pull::Config {
        durable_name: Some(CONSUMER_NAME.to_string()),
        description: Some("NEXUS processor: dedupe, analytics, ClickHouse persistence".to_string()),
        deliver_policy: DeliverPolicy::All,
        ack_policy: AckPolicy::Explicit,
        ack_wait: Duration::from_secs(cfg.ack_wait_seconds),
        max_deliver: cfg.max_deliver,
        max_ack_pending: (cfg.batch_size as i64 * 2).max(64),
        filter_subject: STREAM_SUBJECTS.to_string(),
        ..Default::default()
    };
    let _consumer = stream
        .get_or_create_consumer(CONSUMER_NAME, consumer_config)
        .await
        .context("ensure durable consumer nexus-processor")?;
    debug!(consumer = %CONSUMER_NAME, "JetStream durable consumer ready");
    Ok(())
}

/// Pull batches and forward them into the bounded worker channel. Sending
/// awaits when the channel is full, which stops further fetches and provides
/// end-to-end backpressure via JetStream's `max_ack_pending`.
async fn produce_messages(
    consumer: PullConsumer,
    tx: mpsc::Sender<JetStreamMessage>,
    cfg: ProcessorConfig,
) -> Result<()> {
    loop {
        let mut messages = consumer
            .fetch()
            .max_messages(cfg.batch_size)
            .expires(Duration::from_secs(FETCH_EXPIRES_SECS))
            .messages()
            .await
            .context("start JetStream pull fetch")?;

        while let Some(item) = messages.next().await {
            match item {
                Ok(message) => {
                    if tx.send(message).await.is_err() {
                        debug!("worker channel closed; producer stopping");
                        return Ok(());
                    }
                }
                Err(error) => {
                    // Drop back to the reconnect supervisor so the durable
                    // consumer resumes from its last acknowledged position.
                    return Err(anyhow::anyhow!("JetStream pull stream error: {error}"));
                }
            }
        }
    }
}

#[derive(Debug, PartialEq)]
enum ProcessOutcome {
    Processed { kind: EnvelopeKind, event_id: String },
    Duplicate(String),
    Ignored(String),
}

/// Validate and persist one envelope. Returns an error only when a retry could
/// succeed (persistence/publish failure); permanent poison messages are
/// explicitly acknowledged as ignored after logging.
async fn process_envelope(
    payload: &[u8],
    jetstream: &JetStreamContext,
    writer: &ClickHouseWriter,
    dedupe: &mut BoundedDedupe,
    cfg: &ProcessorConfig,
) -> Result<ProcessOutcome> {
    let mut envelope = match decode_envelope(payload) {
        Ok(envelope) => envelope,
        Err(error @ nexus_core::protocol::ProtocolError::UnsupportedSchemaVersion(_)) => {
            warn!(%error, "unsupported schema version; skipping envelope (never guessing fields)");
            return Ok(ProcessOutcome::Ignored(format!("unsupported schema: {error}")));
        }
        Err(error) => {
            warn!(%error, "invalid telemetry envelope; skipping");
            return Ok(ProcessOutcome::Ignored(format!("invalid envelope: {error}")));
        }
    };

    if envelope.event_id.trim().is_empty() {
        envelope.event_id = compute_event_id(
            envelope.kind,
            &envelope.series_key,
            envelope.fetched_at_ms,
            &envelope.payload_json,
        );
        debug!(event_id = %envelope.event_id, "envelope had no event_id; derived deterministic id");
    }

    // Phase one of dedupe: check only. The id is remembered in phase two after
    // persistence succeeds, so a failed attempt can be retried safely.
    if dedupe.contains(&envelope.event_id) {
        debug!(event_id = %envelope.event_id, kind = ?envelope.kind, "duplicate envelope; acking without reprocessing");
        return Ok(ProcessOutcome::Duplicate(envelope.event_id));
    }

    match envelope.kind {
        EnvelopeKind::Status => {
            debug!(
                event_id = %envelope.event_id,
                payload = %truncate_for_log(&envelope.payload_json, 300),
                "feed status diagnostic received"
            );
            Ok(ProcessOutcome::Ignored("status diagnostic".to_string()))
        }
        EnvelopeKind::AttackL3 | EnvelopeKind::AttackL7 | EnvelopeKind::BgpUpdates => {
            let snapshot = series_snapshot_from_envelope(&envelope)
                .with_context(|| format!("series snapshot payload for {}", envelope.event_id))?;
            let ingested_at = now_ms();
            let snapshot_row = make_snapshot_row(&envelope, ingested_at)
                .context("series envelope has no snapshot mapping")?;
            let point_rows = make_series_point_rows(&envelope, &snapshot, ingested_at);

            writer.insert_rows("snapshots", &[snapshot_row]).await?;
            writer.insert_rows("series_points", &point_rows).await?;

            // Detect anomalies from the trailing baseline carried in the
            // snapshot. Anomaly publication must succeed before the original
            // message is acknowledged; the resulting anomaly envelope returns
            // through this same consumer and is persisted there.
            if let Some(anomaly) = detect_anomaly(&snapshot, &cfg.anomaly, now_ms()) {
                if let Some(anomaly_envelope) =
                    build_anomaly_envelope(&anomaly, envelope.source_url.clone())
                {
                    let encoded = encode_envelope(&anomaly_envelope)
                        .context("encode anomaly envelope")?;
                    let subject = EnvelopeKind::Anomalies.subject();
                    let ack = jetstream
                        .publish(subject.clone(), Bytes::from(encoded))
                        .await
                        .context("publish anomaly envelope")?;
                    tokio::time::timeout(Duration::from_secs(ANOMALY_PUBLISH_ACK_SECS), ack)
                        .await
                        .context("timeout waiting for anomaly publish ack")?
                        .context("JetStream rejected anomaly envelope")?;
                    info!(
                        anomaly_id = %anomaly.id,
                        series_key = %anomaly.series_key,
                        severity = %anomaly.severity,
                        modified_z = anomaly.modified_z,
                        "anomaly detected and published"
                    );
                }
            }

            let _ = dedupe.check_and_insert(&envelope.event_id);
            Ok(ProcessOutcome::Processed {
                kind: envelope.kind,
                event_id: envelope.event_id,
            })
        }
        EnvelopeKind::Geo
        | EnvelopeKind::Flows
        | EnvelopeKind::Outages
        | EnvelopeKind::BgpEvents => {
            let payload: Value = serde_json::from_str(&envelope.payload_json)
                .context("array envelope payload is not valid JSON")?;
            if !payload.is_array() {
                bail!("array envelope payload must be a JSON array");
            }
            let row = make_snapshot_row(&envelope, now_ms())
                .context("array envelope has no snapshot mapping")?;
            writer.insert_rows("snapshots", &[row]).await?;
            let _ = dedupe.check_and_insert(&envelope.event_id);
            Ok(ProcessOutcome::Processed {
                kind: envelope.kind,
                event_id: envelope.event_id,
            })
        }
        EnvelopeKind::Anomalies => {
            let anomaly: Anomaly = serde_json::from_str(&envelope.payload_json)
                .context("anomaly envelope payload is not a valid Anomaly object")?;
            let ingested_at = now_ms();
            let snapshot_row = make_snapshot_row(&envelope, ingested_at)
                .context("anomaly envelope has no snapshot mapping")?;
            let anomaly_row = make_anomaly_row(&anomaly, envelope.schema_version, ingested_at);
            writer.insert_rows("snapshots", &[snapshot_row]).await?;
            writer.insert_rows("anomalies", &[anomaly_row]).await?;
            let _ = dedupe.check_and_insert(&envelope.event_id);
            Ok(ProcessOutcome::Processed {
                kind: envelope.kind,
                event_id: envelope.event_id,
            })
        }
    }
}

/// One consumer session. Returns `Ok(())` on graceful shutdown; returns `Err`
/// for the supervisor to reconnect and resume from the durable position.
/// `dedupe` is owned by the supervisor (`run`) so dedupe state survives
/// reconnects instead of resetting (and re-detecting/republishing anomalies)
/// every session.
async fn consume_connection(cfg: &ProcessorConfig, dedupe: &mut BoundedDedupe) -> Result<()> {
    let client = async_nats::connect(&cfg.nats_url)
        .await
        .with_context(|| format!("connect to NATS at {}", cfg.nats_url))?;
    let jetstream = jetstream::new(client);
    ensure_topology(&jetstream, cfg).await?;

    let stream = jetstream
        .get_stream(STREAM_NAME)
        .await
        .context("get NEXUS_TELEMETRY stream")?;
    let consumer: PullConsumer = stream
        .get_consumer(CONSUMER_NAME)
        .await
        .map_err(|error| anyhow::anyhow!("get durable consumer nexus-processor: {error}"))?;
    let writer = ClickHouseWriter::new(cfg)?;

    let (tx, mut rx) = mpsc::channel::<JetStreamMessage>(cfg.channel_capacity);
    let producer_cfg = cfg.clone();
    let mut producer = tokio::spawn(async move {
        let result = produce_messages(consumer, tx, producer_cfg).await;
        if let Err(error) = &result {
            warn!(error = %format!("{error:#}"), "JetStream producer stopped");
        }
        result
    });

    let mut processed_total: u64 = 0;
    let mut duplicate_total: u64 = 0;
    let mut ignored_total: u64 = 0;
    let mut retry_total: u64 = 0;

    loop {
        tokio::select! {
            _ = tokio::signal::ctrl_c() => {
                info!("shutdown signal received; finishing in-flight message");
                break;
            }
            // The producer owns the channel sender, so its completion means
            // the pull stream ended (in practice: errored, since send only
            // fails once this loop has gone). Surface that as a session
            // error for the supervisor instead of draining to a clean
            // channel close and exiting 0; unacked messages redeliver to
            // the durable consumer on reconnect.
            producer_result = &mut producer => {
                return Err(match producer_result {
                    Ok(Err(error)) => error
                        .context("JetStream producer stopped; reconnecting from durable consumer position"),
                    Ok(Ok(())) => anyhow::anyhow!(
                        "JetStream producer ended unexpectedly; reconnecting from durable consumer position"
                    ),
                    Err(join_error) => anyhow::anyhow!(
                        "JetStream producer task failed ({join_error}); reconnecting from durable consumer position"
                    ),
                });
            }
            maybe_message = rx.recv() => {
                let Some(message) = maybe_message else {
                    return Err(anyhow::anyhow!(
                        "worker channel closed by JetStream producer; reconnecting from durable consumer position"
                    ));
                };
                let subject = message.message.subject.to_string();
                let payload = message.message.payload.clone();
                let span = info_span!("process_message", %subject, bytes = payload.len());

                let result = process_envelope(&payload, &jetstream, &writer, dedupe, cfg)
                    .instrument(span)
                    .await;

                match result {
                    Ok(ProcessOutcome::Processed { kind, event_id }) => {
                        processed_total += 1;
                        debug!(?kind, %event_id, processed_total, "envelope persisted");
                        if let Err(error) = message.ack().await {
                            warn!(%subject, %error, "failed to ack processed message; redelivery will be deduplicated");
                        }
                    }
                    Ok(ProcessOutcome::Duplicate(event_id)) => {
                        duplicate_total += 1;
                        debug!(%event_id, duplicate_total, "duplicate acked");
                        if let Err(error) = message.ack().await {
                            warn!(%subject, %error, "failed to ack duplicate message");
                        }
                    }
                    Ok(ProcessOutcome::Ignored(reason)) => {
                        ignored_total += 1;
                        debug!(%reason, ignored_total, "message ignored and acked");
                        if let Err(error) = message.ack().await {
                            warn!(%subject, %error, "failed to ack ignored message");
                        }
                    }
                    Err(error) => {
                        retry_total += 1;
                        warn!(
                            %subject,
                            attempt = retry_total,
                            error = %format!("{error:#}"),
                            "processing failed; naking message for delayed redelivery"
                        );
                        if let Err(ack_error) = message
                            .ack_with(AckKind::Nak(Some(Duration::from_secs(FETCH_RETRY_BACKOFF_SECS))))
                            .await
                        {
                            warn!(%subject, error = %ack_error, "failed to nak message; redelivery will occur after ack_wait");
                        }
                    }
                }
            }
        }
    }

    producer.abort();
    let stats = dedupe.stats();
    info!(
        processed_total,
        duplicate_total,
        ignored_total,
        retry_total,
        dedupe_len = stats.len,
        dedupe_evicted = stats.evicted,
        "consumer session finished"
    );
    Ok(())
}

async fn run(cfg: ProcessorConfig) -> Result<()> {
    let mut backoff_ms = cfg.retry_base_ms.max(100);
    // Hoisted out of the per-session scope: dedupe survives reconnects.
    let mut dedupe = BoundedDedupe::new(cfg.dedupe_capacity);
    loop {
        match consume_connection(&cfg, &mut dedupe).await {
            Ok(()) => return Ok(()),
            Err(error) => {
                error!(
                    error = %format!("{error:#}"),
                    backoff_ms,
                    "processor session ended; reconnecting from durable consumer position"
                );
                tokio::select! {
                    _ = tokio::time::sleep(Duration::from_millis(backoff_ms)) => {}
                    _ = tokio::signal::ctrl_c() => {
                        info!("shutdown signal received while reconnecting");
                        return Ok(());
                    }
                }
                backoff_ms = backoff_ms.saturating_mul(2).min(cfg.retry_max_ms.max(100));
            }
        }
    }
}

#[tokio::main]
async fn main() {
    match parse_cli() {
        Ok(true) => {
            print!("{USAGE}");
            return;
        }
        Ok(false) => {}
        Err(error) => {
            eprintln!("error: {error}\n\n{USAGE}");
            std::process::exit(2);
        }
    }

    let otel_config = OtelConfig::from_env("nexus-processor");
    let _tracing_guard = match init_tracing(&otel_config) {
        Ok(guard) => guard,
        Err(error) => {
            eprintln!("failed to initialize tracing: {error:#}");
            std::process::exit(1);
        }
    };

    let cfg = match ProcessorConfig::from_env() {
        Ok(cfg) => cfg,
        Err(error) => {
            error!(%error, "invalid configuration");
            eprintln!("configuration error: {error}");
            std::process::exit(2);
        }
    };

    info!(
        nats_url = %cfg.nats_url,
        clickhouse_url = %cfg.clickhouse_url,
        clickhouse_database = %cfg.clickhouse_database,
        batch_size = cfg.batch_size,
        channel_capacity = cfg.channel_capacity,
        dedupe_capacity = cfg.dedupe_capacity,
        anomaly_window = cfg.anomaly.window,
        anomaly_min_baseline = cfg.anomaly.min_baseline,
        anomaly_z_threshold = cfg.anomaly.z_threshold,
        otel = otel_config.enabled(),
        "nexus-processor starting"
    );

    if let Err(error) = run(cfg).await {
        error!(error = %format!("{error:#}"), "nexus-processor stopped with an error");
        eprintln!("nexus-processor error: {error:#}");
        std::process::exit(1);
    }
}
