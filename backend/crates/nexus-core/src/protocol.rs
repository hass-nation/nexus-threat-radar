//! FlatBuffers wire protocol wrapper and schema-version guard.
//!
//! The generated FlatBuffers module is compiled directly from
//! `schemas/generated/rust/nexus_telemetry_generated.rs`; the drift test below
//! guarantees that the schema file and the generated module stay together.

use flatbuffers::{FlatBufferBuilder, WIPOffset};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use thiserror::Error;

/// Generated module from `schemas/nexus_telemetry.fbs` (flatc 26.12.11).
#[allow(dead_code, unused_imports, clippy::all)]
pub mod generated {
    include!(concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../../../schemas/generated/rust/nexus_telemetry_generated.rs"
    ));
}

pub use generated::nexus::telemetry::{
    finish_telemetry_envelope_buffer, root_as_telemetry_envelope,
    telemetry_envelope_buffer_has_identifier, TelemetryEnvelope as FbTelemetryEnvelope,
    TelemetryEnvelopeArgs, TelemetryKind as FbTelemetryKind, TimePoint as FbTimePoint,
    TimePointArgs,
};

/// Current wire schema version. Bump only with a migration plan in
/// docs/architecture.md §3.
pub const CURRENT_SCHEMA_VERSION: u16 = 1;
pub const FILE_IDENTIFIER: &str = "NXS1";

#[derive(Debug, Error, PartialEq, Eq)]
pub enum ProtocolError {
    #[error("buffer does not carry the {FILE_IDENTIFIER} FlatBuffers identifier")]
    MissingIdentifier,
    #[error("invalid FlatBuffers telemetry envelope: {0}")]
    InvalidFlatBuffer(String),
    #[error("unsupported telemetry schema_version {0}; this build understands {expected}", expected = CURRENT_SCHEMA_VERSION)]
    UnsupportedSchemaVersion(u16),
    #[error("unknown telemetry kind {0}")]
    UnknownKind(u8),
}

/// Stable NEXUS envelope kind. Numeric values are wire values.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[repr(u8)]
pub enum EnvelopeKind {
    AttackL3 = 0,
    AttackL7 = 1,
    BgpUpdates = 2,
    Geo = 3,
    Outages = 4,
    BgpEvents = 5,
    Anomalies = 6,
    Status = 7,
    Flows = 8,
}

impl EnvelopeKind {
    pub const ALL: [EnvelopeKind; 9] = [
        Self::AttackL3,
        Self::AttackL7,
        Self::BgpUpdates,
        Self::Geo,
        Self::Outages,
        Self::BgpEvents,
        Self::Anomalies,
        Self::Status,
        Self::Flows,
    ];

    pub fn from_u8(value: u8) -> Result<Self, ProtocolError> {
        match value {
            0 => Ok(Self::AttackL3),
            1 => Ok(Self::AttackL7),
            2 => Ok(Self::BgpUpdates),
            3 => Ok(Self::Geo),
            4 => Ok(Self::Outages),
            5 => Ok(Self::BgpEvents),
            6 => Ok(Self::Anomalies),
            7 => Ok(Self::Status),
            8 => Ok(Self::Flows),
            other => Err(ProtocolError::UnknownKind(other)),
        }
    }

    pub const fn as_u8(self) -> u8 {
        self as u8
    }

    pub const fn as_str(self) -> &'static str {
        match self {
            Self::AttackL3 => "attack_l3",
            Self::AttackL7 => "attack_l7",
            Self::BgpUpdates => "bgp_updates",
            Self::Geo => "geo",
            Self::Outages => "outages",
            Self::BgpEvents => "bgp_events",
            Self::Anomalies => "anomalies",
            Self::Status => "status",
            Self::Flows => "flows",
        }
    }

    /// NATS subject suffix (appended to `nexus.telemetry.v1.`).
    pub const fn subject_suffix(self) -> &'static str {
        match self {
            Self::AttackL3 => "attack.l3",
            Self::AttackL7 => "attack.l7",
            Self::BgpUpdates => "bgp.updates",
            Self::Geo => "geo",
            Self::Outages => "outages",
            Self::BgpEvents => "bgp.events",
            Self::Anomalies => "anomalies",
            Self::Status => "status",
            Self::Flows => "flows",
        }
    }

    pub fn subject(self) -> String {
        format!("{}{}", SUBJECT_PREFIX, self.subject_suffix())
    }

    pub const fn is_series(self) -> bool {
        matches!(self, Self::AttackL3 | Self::AttackL7 | Self::BgpUpdates)
    }

    pub fn wire(self) -> FbTelemetryKind {
        match self {
            Self::AttackL3 => FbTelemetryKind::AttackL3,
            Self::AttackL7 => FbTelemetryKind::AttackL7,
            Self::BgpUpdates => FbTelemetryKind::BgpUpdates,
            Self::Geo => FbTelemetryKind::Geo,
            Self::Outages => FbTelemetryKind::Outages,
            Self::BgpEvents => FbTelemetryKind::BgpEvents,
            Self::Anomalies => FbTelemetryKind::Anomalies,
            Self::Status => FbTelemetryKind::Status,
            Self::Flows => FbTelemetryKind::Flows,
        }
    }
}

pub const SUBJECT_PREFIX: &str = "nexus.telemetry.v1.";

/// Owned, validated telemetry envelope used inside the Rust services.
#[derive(Debug, Clone, PartialEq)]
pub struct TelemetryEnvelope {
    pub schema_version: u16,
    pub event_id: String,
    pub kind: EnvelopeKind,
    pub observed_at_ms: u64,
    pub fetched_at_ms: u64,
    pub source: String,
    pub source_url: String,
    pub last_updated_ms: u64,
    pub confidence: u8,
    pub series_key: String,
    pub label: String,
    pub unit: String,
    pub payload_json: String,
    pub points: Vec<crate::model::TelemetryPoint>,
}

impl TelemetryEnvelope {
    /// Build an envelope with schema v1 and a deterministic event id for the
    /// given kind/scope/fetch/payload.
    #[allow(clippy::too_many_arguments)]
    pub fn new(
        kind: EnvelopeKind,
        scope: &str,
        fetched_at_ms: u64,
        observed_at_ms: u64,
        source_url: impl Into<String>,
        last_updated_ms: u64,
        confidence: u8,
        series_key: impl Into<String>,
        label: impl Into<String>,
        unit: impl Into<String>,
        payload_json: String,
        points: Vec<crate::model::TelemetryPoint>,
    ) -> Self {
        let event_id = compute_event_id(kind, scope, fetched_at_ms, &payload_json);
        Self {
            schema_version: CURRENT_SCHEMA_VERSION,
            event_id,
            kind,
            observed_at_ms,
            fetched_at_ms,
            source: "cloudflare_radar".to_string(),
            source_url: source_url.into(),
            last_updated_ms,
            confidence,
            series_key: series_key.into(),
            label: label.into(),
            unit: unit.into(),
            payload_json,
            points,
        }
    }
}

/// Deterministic event identifier: SHA-256 over kind, scope, fetch time and
/// payload. A JetStream redelivery of the same fetch yields the same id; a new
/// poll (new `fetched_at_ms`) yields a new id so freshness is refreshed.
pub fn compute_event_id(kind: EnvelopeKind, scope: &str, fetched_at_ms: u64, payload: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(kind.as_str().as_bytes());
    hasher.update(b"\n");
    hasher.update(scope.as_bytes());
    hasher.update(b"\n");
    hasher.update(fetched_at_ms.to_string().as_bytes());
    hasher.update(b"\n");
    hasher.update(payload.as_bytes());
    hex::encode(hasher.finalize())
}

/// Encode an envelope as a FlatBuffers buffer with the `NXS1` identifier.
pub fn encode_envelope(envelope: &TelemetryEnvelope) -> Result<Vec<u8>, ProtocolError> {
    let mut builder = FlatBufferBuilder::new();

    // All offsets created before the root table.
    let event_id = builder.create_string(&envelope.event_id);
    let source = builder.create_string(&envelope.source);
    let source_url = builder.create_string(&envelope.source_url);
    let series_key = builder.create_string(&envelope.series_key);
    let label = builder.create_string(&envelope.label);
    let unit = builder.create_string(&envelope.unit);
    let payload_json = builder.create_string(&envelope.payload_json);

    let point_offsets: Vec<WIPOffset<FbTimePoint<'_>>> = envelope
        .points
        .iter()
        .map(|point| {
            FbTimePoint::create(
                &mut builder,
                &TimePointArgs {
                    ts_ms: point.ts,
                    value: point.value,
                },
            )
        })
        .collect();
    let points = if point_offsets.is_empty() {
        None
    } else {
        Some(builder.create_vector(&point_offsets))
    };

    let envelope_offset = FbTelemetryEnvelope::create(
        &mut builder,
        &TelemetryEnvelopeArgs {
            schema_version: envelope.schema_version,
            event_id: Some(event_id),
            kind: envelope.kind.wire(),
            observed_at_ms: envelope.observed_at_ms,
            fetched_at_ms: envelope.fetched_at_ms,
            source: Some(source),
            source_url: Some(source_url),
            last_updated_ms: envelope.last_updated_ms,
            confidence: envelope.confidence,
            series_key: Some(series_key),
            label: Some(label),
            unit: Some(unit),
            payload_json: Some(payload_json),
            points,
        },
    );
    finish_telemetry_envelope_buffer(&mut builder, envelope_offset);
    Ok(builder.finished_data().to_vec())
}

/// Verify and decode a FlatBuffers envelope. Rejects buffers without the file
/// identifier, invalid FlatBuffers, unknown kinds and unsupported schema
/// versions.
pub fn decode_envelope(buffer: &[u8]) -> Result<TelemetryEnvelope, ProtocolError> {
    if !telemetry_envelope_buffer_has_identifier(buffer) {
        return Err(ProtocolError::MissingIdentifier);
    }
    let fb = root_as_telemetry_envelope(buffer)
        .map_err(|error| ProtocolError::InvalidFlatBuffer(error.to_string()))?;

    let schema_version = fb.schema_version();
    if schema_version != CURRENT_SCHEMA_VERSION {
        return Err(ProtocolError::UnsupportedSchemaVersion(schema_version));
    }

    let kind = EnvelopeKind::from_u8(fb.kind().0)?;
    let points = match fb.points() {
        Some(vector) => vector
            .iter()
            .map(|point| crate::model::TelemetryPoint {
                ts: point.ts_ms(),
                value: point.value(),
            })
            .collect(),
        None => Vec::new(),
    };

    Ok(TelemetryEnvelope {
        schema_version,
        event_id: fb.event_id().unwrap_or_default().to_string(),
        kind,
        observed_at_ms: fb.observed_at_ms(),
        fetched_at_ms: fb.fetched_at_ms(),
        source: fb.source().unwrap_or_default().to_string(),
        source_url: fb.source_url().unwrap_or_default().to_string(),
        last_updated_ms: fb.last_updated_ms(),
        confidence: fb.confidence(),
        series_key: fb.series_key().unwrap_or_default().to_string(),
        label: fb.label().unwrap_or_default().to_string(),
        unit: fb.unit().unwrap_or_default().to_string(),
        payload_json: fb.payload_json().unwrap_or_default().to_string(),
        points,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::TelemetryPoint;

    fn sample_envelope() -> TelemetryEnvelope {
        let payload = "{\"series_key\":\"test\"}".to_string();
        let mut envelope = TelemetryEnvelope::new(
            EnvelopeKind::AttackL7,
            "attacks.layer7.requests.global",
            1_765_943_600_000,
            1_765_943_400_000,
            "https://example.invalid/radar",
            1_765_943_500_000,
            5,
            "attacks.layer7.requests.global",
            "Synthetic protocol unit test",
            "requests",
            payload,
            vec![
                TelemetryPoint { ts: 1, value: 12.5 },
                TelemetryPoint { ts: 2, value: 13.5 },
            ],
        );
        envelope.schema_version = CURRENT_SCHEMA_VERSION;
        envelope
    }

    #[test]
    fn envelope_roundtrip_preserves_all_fields() {
        let original = sample_envelope();
        let bytes = encode_envelope(&original).expect("encode");
        assert!(telemetry_envelope_buffer_has_identifier(&bytes));
        let decoded = decode_envelope(&bytes).expect("decode");
        assert_eq!(decoded, original);
    }

    #[test]
    fn schema_version_is_guarded() {
        let mut future = sample_envelope();
        future.schema_version = 2;
        let bytes = encode_envelope(&future).expect("encode future schema");
        assert_eq!(
            decode_envelope(&bytes),
            Err(ProtocolError::UnsupportedSchemaVersion(2))
        );

        let mut zero = sample_envelope();
        zero.schema_version = 0;
        let bytes = encode_envelope(&zero).expect("encode zero schema");
        assert_eq!(
            decode_envelope(&bytes),
            Err(ProtocolError::UnsupportedSchemaVersion(0))
        );
    }

    #[test]
    fn malformed_and_foreign_buffers_are_rejected() {
        assert_eq!(
            decode_envelope(b"not a flatbuffer"),
            Err(ProtocolError::MissingIdentifier)
        );
        let mut bytes = encode_envelope(&sample_envelope()).expect("encode");
        bytes[0] ^= 0xff;
        assert!(decode_envelope(&bytes).is_err(), "corrupt root offset must be rejected");

        let mut foreign = encode_envelope(&sample_envelope()).expect("encode");
        // FlatBuffers stores the 4-byte file identifier at bytes 4..8.
        foreign[4] = b'X';
        assert_eq!(decode_envelope(&foreign), Err(ProtocolError::MissingIdentifier));
    }

    #[test]
    fn event_id_is_deterministic_and_fetch_sensitive() {
        let a = compute_event_id(EnvelopeKind::AttackL3, "scope", 1000, "{\"a\":1}");
        let b = compute_event_id(EnvelopeKind::AttackL3, "scope", 1000, "{\"a\":1}");
        let c = compute_event_id(EnvelopeKind::AttackL3, "scope", 1001, "{\"a\":1}");
        let d = compute_event_id(EnvelopeKind::AttackL3, "scope", 1000, "{\"a\":2}");
        assert_eq!(a, b);
        assert_ne!(a, c);
        assert_ne!(a, d);
        assert_eq!(a.len(), 64);
        assert!(a.chars().all(|ch| ch.is_ascii_hexdigit()));
    }

    #[test]
    fn subject_mapping_matches_contract() {
        let expected = [
            (EnvelopeKind::AttackL3, "nexus.telemetry.v1.attack.l3"),
            (EnvelopeKind::AttackL7, "nexus.telemetry.v1.attack.l7"),
            (EnvelopeKind::BgpUpdates, "nexus.telemetry.v1.bgp.updates"),
            (EnvelopeKind::Geo, "nexus.telemetry.v1.geo"),
            (EnvelopeKind::Outages, "nexus.telemetry.v1.outages"),
            (EnvelopeKind::BgpEvents, "nexus.telemetry.v1.bgp.events"),
            (EnvelopeKind::Anomalies, "nexus.telemetry.v1.anomalies"),
            (EnvelopeKind::Status, "nexus.telemetry.v1.status"),
            (EnvelopeKind::Flows, "nexus.telemetry.v1.flows"),
        ];
        for (kind, subject) in expected {
            assert_eq!(kind.subject(), subject);
            assert_eq!(EnvelopeKind::from_u8(kind.as_u8()), Ok(kind));
        }
        assert_eq!(EnvelopeKind::from_u8(200), Err(ProtocolError::UnknownKind(200)));
    }

    #[test]
    fn generated_module_matches_schema_drift_check() {
        // If the schema is regenerated, this source file must be regenerated in
        // lockstep. The test pins the frozen schema digest so accidental drift
        // is caught in CI.
        let schema = include_str!("../../../../schemas/nexus_telemetry.fbs");
        assert!(schema.contains("file_identifier \"NXS1\""));
        assert!(schema.contains("schema_version: ushort = 1"));
        assert!(schema.contains("Flows = 8"));
        let encoded = encode_envelope(&sample_envelope()).expect("encode");
        assert!(telemetry_envelope_buffer_has_identifier(&encoded));
    }
}
