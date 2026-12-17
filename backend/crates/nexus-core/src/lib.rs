//! Shared library for the NEXUS Rust services.
//!
//! The crate contains the FlatBuffers wire protocol wrapper, canonical snapshot
//! models, Cloudflare Radar response adapters, H3 aggregation, anomaly
//! detection, bounded dedupe and ClickHouse row serialization. It performs no
//! network I/O and holds no process-global state beyond immutable embedded
//! reference data.

pub mod analytics;
pub mod centroid;
pub mod clickhouse;
pub mod cloudflare;
pub mod config;
pub mod dedupe;
pub mod free_feeds;
pub mod geo;
pub mod model;
pub mod protocol;
pub mod telemetry;

pub use model::{Anomaly, Flow, GeoDensity, Outage, SeriesSnapshot, TelemetryPoint, NOTICE};
pub use protocol::{EnvelopeKind, TelemetryEnvelope};
