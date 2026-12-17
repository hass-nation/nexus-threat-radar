//! NEXUS reproducible synthetic benchmarks.
//!
//! Subcommands:
//!   protocol  JSON envelope vs FlatBuffers size and encode/decode throughput
//!   pipeline  bounded-channel producer/worker with dedupe and ClickHouse row
//!             serialization (no network, no database writes)
//!
//! Every payload produced here is synthetic and labelled as such. These
//! benchmarks never publish to NATS or write to ClickHouse.

use anyhow::{bail, Context, Result};
use nexus_core::clickhouse::{json_lines, make_series_point_rows, make_snapshot_row};
use nexus_core::model::{SeriesSnapshot, TelemetryPoint};
use nexus_core::protocol::{decode_envelope, encode_envelope, EnvelopeKind, TelemetryEnvelope};
use nexus_core::dedupe::BoundedDedupe;
use serde::Serialize;
use std::hint::black_box;
use std::time::{Instant, SystemTime, UNIX_EPOCH};
use tokio::sync::mpsc;

const SYNTHETIC_NOTICE: &str = "SYNTHETIC BENCHMARK PAYLOAD - NOT CLOUDFLARE RADAR TELEMETRY";
const SERIES_KEY: &str = "benchmark.synthetic.series";
const BASE_TS_MS: u64 = 1_767_225_600_000; // 2026-01-01T00:00:00Z, arbitrary fixed timestamp

const USAGE: &str = "\
nexus-bench — reproducible synthetic benchmarks for NEXUS

USAGE:
    nexus-bench protocol [--points N] [--iterations N]
    nexus-bench pipeline [--messages N] [--capacity N]
    nexus-bench --help

COMMANDS:
    protocol   Compare JSON envelope size with FlatBuffers (NXS1) and measure
               encode/decode throughput over a synthetic series snapshot.
               Defaults: --points 96 --iterations 5000.
    pipeline   Push synthetic 24-point envelopes through a bounded tokio mpsc
               channel, bounded dedupe LRU and ClickHouse row serialization.
               Defaults: --messages 20000 --capacity 512.

All data is synthetic. Nothing is sent to NATS or ClickHouse. Build with
`cargo build --release -p nexus-bench` for meaningful measurements.
";

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_millis() as u64)
        .unwrap_or(0)
}

#[derive(Debug)]
enum Command {
    Help,
    Protocol { points: usize, iterations: usize },
    Pipeline { messages: usize, capacity: usize },
}

fn parse_usize_flag(flag: &str, value: Option<&String>, default: usize, min: usize, max: usize) -> Result<usize> {
    let Some(value) = value else {
        bail!("missing value for {flag}");
    };
    let parsed = value
        .parse::<usize>()
        .with_context(|| format!("invalid integer for {flag}: {value:?}"))?;
    if parsed < min || parsed > max {
        bail!("{flag} must be between {min} and {max}");
    }
    let _ = default;
    Ok(parsed)
}

fn parse_cli(args: &[String]) -> Result<Command> {
    let Some(command) = args.first() else {
        bail!("missing command\n\n{USAGE}");
    };
    if command == "--help" || command == "-h" {
        return Ok(Command::Help);
    }
    let mut points = 96usize;
    let mut iterations = 5_000usize;
    let mut messages = 20_000usize;
    let mut capacity = 512usize;
    let mut index = 1;
    while index < args.len() {
        let flag = args[index].as_str();
        let value = args.get(index + 1);
        match command.as_str() {
            "protocol" => match flag {
                "--points" => points = parse_usize_flag(flag, value, points, 1, 100_000)?,
                "--iterations" => iterations = parse_usize_flag(flag, value, iterations, 1, 10_000_000)?,
                other => bail!("unknown protocol flag: {other}"),
            },
            "pipeline" => match flag {
                "--messages" => messages = parse_usize_flag(flag, value, messages, 1, 5_000_000)?,
                "--capacity" => capacity = parse_usize_flag(flag, value, capacity, 1, 1_000_000)?,
                other => bail!("unknown pipeline flag: {other}"),
            },
            other => bail!("unknown command: {other}"),
        }
        index += 2;
    }
    match command.as_str() {
        "protocol" => Ok(Command::Protocol { points, iterations }),
        "pipeline" => Ok(Command::Pipeline { messages, capacity }),
        other => bail!("unknown command: {other}"),
    }
}

#[derive(Debug, Serialize)]
struct Hardware {
    os: &'static str,
    arch: &'static str,
    logical_cpus: usize,
}

fn hardware() -> Hardware {
    Hardware {
        os: std::env::consts::OS,
        arch: std::env::consts::ARCH,
        logical_cpus: std::thread::available_parallelism()
            .map(|count| count.get())
            .unwrap_or(0),
    }
}

fn synthetic_snapshot(points: usize, fetched_at_ms: u64) -> SeriesSnapshot {
    let points: Vec<TelemetryPoint> = (0..points)
        .map(|index| TelemetryPoint {
            ts: BASE_TS_MS + index as u64 * 3_600_000,
            value: 1_000.0 + ((index as u64 * 7_919) % 1_000) as f64,
        })
        .collect();
    let observed_at = points.last().map(|point| point.ts).unwrap_or(fetched_at_ms);
    SeriesSnapshot {
        series_key: SERIES_KEY.to_string(),
        kind: "attack_l7".to_string(),
        label: "Synthetic benchmark series".to_string(),
        layer: "BENCH".to_string(),
        unit: "synthetic_units".to_string(),
        agg_interval: "1h".to_string(),
        normalization: "SYNTHETIC".to_string(),
        points,
        observed_at,
        fetched_at: fetched_at_ms,
        last_updated: fetched_at_ms,
        source: "benchmark_synthetic".to_string(),
        source_url: "benchmark://synthetic/protocol".to_string(),
        confidence: 0,
        date_start: None,
        date_end: None,
        notice: SYNTHETIC_NOTICE.to_string(),
    }
}

fn synthetic_envelope(snapshot: &SeriesSnapshot, fetched_at_ms: u64) -> Result<TelemetryEnvelope> {
    let payload = serde_json::to_string(snapshot).context("serialize synthetic snapshot")?;
    Ok(TelemetryEnvelope::new(
        EnvelopeKind::AttackL7,
        &snapshot.series_key,
        fetched_at_ms,
        snapshot.observed_at,
        snapshot.source_url.clone(),
        snapshot.last_updated,
        0,
        snapshot.series_key.clone(),
        snapshot.label.clone(),
        snapshot.unit.clone(),
        payload,
        snapshot.points.clone(),
    ))
}

#[derive(Serialize)]
struct JsonEnvelopeView<'a> {
    schema_version: u16,
    event_id: &'a str,
    kind: &'a str,
    observed_at_ms: u64,
    fetched_at_ms: u64,
    source: &'a str,
    source_url: &'a str,
    last_updated_ms: u64,
    confidence: u8,
    series_key: &'a str,
    label: &'a str,
    unit: &'a str,
    payload_json: &'a str,
    points: &'a [TelemetryPoint],
}

#[derive(Debug, Serialize)]
struct ProtocolReport {
    benchmark: &'static str,
    synthetic: bool,
    notice: &'static str,
    points: usize,
    iterations: usize,
    json_envelope_bytes: usize,
    flatbuffer_bytes: usize,
    flatbuffer_to_json_ratio: f64,
    size_reduction_pct: f64,
    flatbuffer_encode_ops_per_sec: f64,
    flatbuffer_encode_us_per_op: f64,
    flatbuffer_decode_ops_per_sec: f64,
    flatbuffer_decode_us_per_op: f64,
    roundtrip_ok: bool,
    hardware: Hardware,
}

fn run_protocol(points: usize, iterations: usize) -> Result<ProtocolReport> {
    let fetched_at = now_ms();
    let snapshot = synthetic_snapshot(points, fetched_at);
    let envelope = synthetic_envelope(&snapshot, fetched_at)?;
    let flatbuffer = encode_envelope(&envelope).context("encode synthetic envelope")?;
    let view = JsonEnvelopeView {
        schema_version: envelope.schema_version,
        event_id: &envelope.event_id,
        kind: envelope.kind.as_str(),
        observed_at_ms: envelope.observed_at_ms,
        fetched_at_ms: envelope.fetched_at_ms,
        source: &envelope.source,
        source_url: &envelope.source_url,
        last_updated_ms: envelope.last_updated_ms,
        confidence: envelope.confidence,
        series_key: &envelope.series_key,
        label: &envelope.label,
        unit: &envelope.unit,
        payload_json: &envelope.payload_json,
        points: &envelope.points,
    };
    let json_bytes = serde_json::to_vec(&view).context("serialize JSON envelope view")?.len();

    let decoded_once = decode_envelope(&flatbuffer).context("verify synthetic FlatBuffers decode")?;
    let roundtrip_ok = decoded_once == envelope;

    let mut checksum: usize = 0;
    let encode_start = Instant::now();
    for _ in 0..iterations {
        let encoded = encode_envelope(&envelope).context("encode synthetic envelope")?;
        checksum = checksum.wrapping_add(black_box(encoded.len()));
    }
    let encode_elapsed = encode_start.elapsed();

    let decode_start = Instant::now();
    for _ in 0..iterations {
        let decoded = decode_envelope(black_box(&flatbuffer)).context("decode synthetic envelope")?;
        checksum = checksum.wrapping_add(black_box(decoded.points.len()));
    }
    let decode_elapsed = decode_start.elapsed();
    black_box(checksum);

    let iterations_f = iterations as f64;
    let encode_secs = encode_elapsed.as_secs_f64().max(f64::EPSILON);
    let decode_secs = decode_elapsed.as_secs_f64().max(f64::EPSILON);
    let ratio = flatbuffer.len() as f64 / json_bytes.max(1) as f64;

    Ok(ProtocolReport {
        benchmark: "protocol",
        synthetic: true,
        notice: SYNTHETIC_NOTICE,
        points,
        iterations,
        json_envelope_bytes: json_bytes,
        flatbuffer_bytes: flatbuffer.len(),
        flatbuffer_to_json_ratio: ratio,
        size_reduction_pct: (1.0 - ratio) * 100.0,
        flatbuffer_encode_ops_per_sec: iterations_f / encode_secs,
        flatbuffer_encode_us_per_op: encode_secs * 1e6 / iterations_f,
        flatbuffer_decode_ops_per_sec: iterations_f / decode_secs,
        flatbuffer_decode_us_per_op: decode_secs * 1e6 / iterations_f,
        roundtrip_ok,
        hardware: hardware(),
    })
}

#[derive(Debug)]
struct PipelineJob {
    envelope: TelemetryEnvelope,
    snapshot: SeriesSnapshot,
}

#[derive(Debug, Serialize)]
struct PipelineReport {
    benchmark: &'static str,
    synthetic: bool,
    notice: &'static str,
    methodology: &'static str,
    messages: usize,
    points_per_message: usize,
    channel_capacity: usize,
    elapsed_ms: f64,
    messages_per_sec: f64,
    serialized_bytes: u64,
    serialized_megabytes_per_sec: f64,
    dedupe_inserted: u64,
    dedupe_evicted: u64,
    peak_working_set_mb: Option<f64>,
    hardware: Hardware,
}

#[cfg(windows)]
fn peak_working_set_bytes() -> Option<u64> {
    use std::ffi::c_void;

    #[repr(C)]
    struct ProcessMemoryCounters {
        cb: u32,
        page_fault_count: u32,
        peak_working_set_size: usize,
        working_set_size: usize,
        quota_peak_paged_pool_usage: usize,
        quota_paged_pool_usage: usize,
        quota_peak_nonpaged_pool_usage: usize,
        quota_nonpaged_pool_usage: usize,
        pagefile_usage: usize,
        peak_pagefile_usage: usize,
    }

    #[link(name = "kernel32")]
    extern "system" {
        fn GetCurrentProcess() -> *mut c_void;
    }
    #[link(name = "psapi")]
    extern "system" {
        fn GetProcessMemoryInfo(
            process: *mut c_void,
            counters: *mut ProcessMemoryCounters,
            cb: u32,
        ) -> i32;
    }

    // Safety: the counters struct is plain old data, initialized with zeroes,
    // and `cb` is set to its exact size. GetCurrentProcess returns a pseudo
    // handle that must not be closed.
    unsafe {
        let mut counters: ProcessMemoryCounters = std::mem::zeroed();
        counters.cb = std::mem::size_of::<ProcessMemoryCounters>() as u32;
        let success = GetProcessMemoryInfo(GetCurrentProcess(), &mut counters, counters.cb);
        if success != 0 {
            Some(counters.peak_working_set_size as u64)
        } else {
            None
        }
    }
}

#[cfg(target_os = "linux")]
fn peak_working_set_bytes() -> Option<u64> {
    let status = std::fs::read_to_string("/proc/self/status").ok()?;
    for line in status.lines() {
        if let Some(rest) = line.strip_prefix("VmHWM:") {
            let kilobytes: u64 = rest.split_whitespace().next()?.parse().ok()?;
            return Some(kilobytes * 1024);
        }
    }
    None
}

#[cfg(not(any(windows, target_os = "linux")))]
fn peak_working_set_bytes() -> Option<u64> {
    None
}

fn pipeline_peak_working_set_mb() -> Option<f64> {
    peak_working_set_bytes().map(|bytes| bytes as f64 / (1024.0 * 1024.0))
}

async fn run_pipeline(messages: usize, capacity: usize) -> Result<PipelineReport> {
    const POINTS_PER_MESSAGE: usize = 24;
    let (tx, mut rx) = mpsc::channel::<PipelineJob>(capacity);
    let base_fetched_at = now_ms();
    let start = Instant::now();

    let producer = tokio::spawn(async move {
        for sequence in 0..messages {
            let fetched_at = base_fetched_at + sequence as u64;
            let snapshot = synthetic_snapshot(POINTS_PER_MESSAGE, fetched_at);
            let envelope = synthetic_envelope(&snapshot, fetched_at)
                .with_context(|| format!("build synthetic pipeline envelope {sequence}"))?;
            if tx
                .send(PipelineJob { envelope, snapshot })
                .await
                .is_err()
            {
                bail!("pipeline consumer closed channel at message {sequence}");
            }
        }
        Ok::<(), anyhow::Error>(())
    });

    let consumer = tokio::spawn(async move {
        let mut dedupe = BoundedDedupe::new((messages / 2).max(16));
        let mut serialized_bytes: u64 = 0;
        let mut processed: usize = 0;
        while let Some(job) = rx.recv().await {
            let PipelineJob { envelope, snapshot } = job;
            if !dedupe.check_and_insert(&envelope.event_id) {
                continue;
            }
            let ingested_at = now_ms();
            let snapshot_row = make_snapshot_row(&envelope, ingested_at)
                .context("synthetic envelope has no snapshot row")?;
            let point_rows = make_series_point_rows(&envelope, &snapshot, ingested_at);
            let snapshot_lines = json_lines(std::slice::from_ref(&snapshot_row))?;
            let point_lines = json_lines(&point_rows)?;
            serialized_bytes = serialized_bytes
                .saturating_add(snapshot_lines.len() as u64)
                .saturating_add(point_lines.len() as u64);
            processed += 1;
        }
        Ok::<(BoundedDedupe, u64, usize), anyhow::Error>((dedupe, serialized_bytes, processed))
    });

    producer.await.context("join synthetic pipeline producer")??;
    let (dedupe, serialized_bytes, processed) = consumer
        .await
        .context("join synthetic pipeline consumer")??;
    let elapsed = start.elapsed();
    let elapsed_secs = elapsed.as_secs_f64().max(f64::EPSILON);
    let stats = dedupe.stats();

    if processed != messages {
        bail!(
            "pipeline processed {processed} unique messages but expected {messages}; synthetic event ids must be unique"
        );
    }

    Ok(PipelineReport {
        benchmark: "pipeline",
        synthetic: true,
        notice: SYNTHETIC_NOTICE,
        methodology: "Producer builds synthetic 24-point envelopes; bounded tokio mpsc channel applies backpressure; consumer deduplicates with a bounded LRU and serializes ClickHouse snapshot + point rows in memory. No NATS publish and no ClickHouse write occurs.",
        messages,
        points_per_message: POINTS_PER_MESSAGE,
        channel_capacity: capacity,
        elapsed_ms: elapsed_secs * 1_000.0,
        messages_per_sec: processed as f64 / elapsed_secs,
        serialized_bytes,
        serialized_megabytes_per_sec: serialized_bytes as f64 / (1024.0 * 1024.0) / elapsed_secs,
        dedupe_inserted: stats.inserted,
        dedupe_evicted: stats.evicted,
        peak_working_set_mb: pipeline_peak_working_set_mb(),
        hardware: hardware(),
    })
}

#[tokio::main]
async fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let command = match parse_cli(&args) {
        Ok(command) => command,
        Err(error) => {
            eprintln!("error: {error}");
            std::process::exit(2);
        }
    };

    fn print_report<T: Serialize>(result: Result<T>) {
        match result {
            Ok(report) => match serde_json::to_string_pretty(&report) {
                Ok(json) => println!("{json}"),
                Err(error) => {
                    eprintln!("failed to serialize benchmark report: {error}");
                    std::process::exit(1);
                }
            },
            Err(error) => {
                eprintln!("benchmark failed: {error:#}");
                std::process::exit(1);
            }
        }
    }

    match command {
        Command::Help => print!("{USAGE}"),
        Command::Protocol { points, iterations } => print_report(run_protocol(points, iterations)),
        Command::Pipeline { messages, capacity } => {
            print_report(run_pipeline(messages, capacity).await)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cli_defaults_and_validation() {
        let command = parse_cli(&["protocol".to_string()]).expect("defaults");
        match command {
            Command::Protocol { points, iterations } => {
                assert_eq!(points, 96);
                assert_eq!(iterations, 5_000);
            }
            other => panic!("unexpected command: {other:?}"),
        }
        assert!(parse_cli(&["protocol".to_string(), "--points".to_string(), "0".to_string()]).is_err());
        assert!(parse_cli(&["pipeline".to_string(), "--capacity".to_string(), "abc".to_string()]).is_err());
        assert!(parse_cli(&["unknown".to_string()]).is_err());
        assert!(matches!(parse_cli(&["--help".to_string()]), Ok(Command::Help)));
    }

    #[test]
    fn synthetic_payload_is_explicitly_labelled() {
        let snapshot = synthetic_snapshot(8, 123);
        assert_eq!(snapshot.notice, SYNTHETIC_NOTICE);
        assert_eq!(snapshot.source, "benchmark_synthetic");
        let envelope = synthetic_envelope(&snapshot, 123).expect("envelope");
        let bytes = encode_envelope(&envelope).expect("encode");
        let decoded = decode_envelope(&bytes).expect("decode");
        assert_eq!(decoded, envelope);
        assert_eq!(decoded.points.len(), 8);
    }
}
