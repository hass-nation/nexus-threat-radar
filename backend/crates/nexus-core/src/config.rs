//! Environment configuration shared by the Rust services.
//!
//! Defaults mirror `.env.example`. Invalid numeric values fail fast with a
//! clear error instead of silently falling back.

use crate::analytics::{AnomalyConfig, DEFAULT_Z_THRESHOLD};
use std::fmt::Display;
use std::str::FromStr;
use thiserror::Error;

#[derive(Debug, Error)]
pub enum ConfigError {
    #[error("invalid value for {key}: {value:?} ({reason})")]
    Invalid {
        key: &'static str,
        value: String,
        reason: String,
    },
}

fn env_trimmed(key: &str) -> Option<String> {
    std::env::var(key)
        .ok()
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty())
}

/// Non-empty environment string or the supplied default.
pub fn env_string(key: &str, default: &str) -> String {
    env_trimmed(key).unwrap_or_else(|| default.to_string())
}

/// Optional non-empty environment string.
pub fn env_opt(key: &str) -> Option<String> {
    env_trimmed(key)
}

/// Parse an environment variable with a default and a clear error message.
pub fn env_parse<T>(key: &'static str, default: T) -> Result<T, ConfigError>
where
    T: FromStr,
    T::Err: Display,
{
    match env_trimmed(key) {
        None => Ok(default),
        Some(raw) => raw.parse::<T>().map_err(|error| ConfigError::Invalid {
            key,
            value: raw,
            reason: error.to_string(),
        }),
    }
}

/// Configuration for `nexus-ingest`. The Cloudflare token is intentionally not
/// part of this struct and is read separately by the binary so `--help` works
/// without secrets.
#[derive(Debug, Clone, PartialEq)]
pub struct IngestConfig {
    pub radar_base_url: String,
    pub nats_url: String,
    pub poll_seconds: u64,
    pub channel_capacity: usize,
    pub fetch_concurrency: usize,
    pub http_timeout_seconds: u64,
    pub max_response_bytes: usize,
    pub feed_date_range: String,
    pub agg_interval: String,
    pub geo_limit: usize,
    pub outage_date_range: String,
    pub outage_limit: u32,
    pub bgp_event_limit: u32,
}

impl IngestConfig {
    pub fn from_env() -> Result<Self, ConfigError> {
        let poll_seconds: u64 = env_parse("NEXUS_INGEST_POLL_SECONDS", 60)?;
        if poll_seconds == 0 {
            return Err(ConfigError::Invalid {
                key: "NEXUS_INGEST_POLL_SECONDS",
                value: "0".into(),
                reason: "must be at least 1 second".into(),
            });
        }
        let channel_capacity: usize = env_parse("NEXUS_CHANNEL_CAPACITY", 512)?;
        let fetch_concurrency: usize = env_parse("NEXUS_FETCH_CONCURRENCY", 6)?;
        if fetch_concurrency == 0 || fetch_concurrency > 32 {
            return Err(ConfigError::Invalid {
                key: "NEXUS_FETCH_CONCURRENCY",
                value: fetch_concurrency.to_string(),
                reason: "must be between 1 and 32".into(),
            });
        }
        let http_timeout_seconds: u64 = env_parse("NEXUS_HTTP_TIMEOUT_SECONDS", 20)?;
        if http_timeout_seconds == 0 {
            return Err(ConfigError::Invalid {
                key: "NEXUS_HTTP_TIMEOUT_SECONDS",
                value: "0".into(),
                reason: "must be at least 1 second".into(),
            });
        }
        let max_response_bytes: usize = env_parse("NEXUS_MAX_RESPONSE_BYTES", 4_194_304)?;
        if max_response_bytes < 1024 {
            return Err(ConfigError::Invalid {
                key: "NEXUS_MAX_RESPONSE_BYTES",
                value: max_response_bytes.to_string(),
                reason: "must be at least 1024 bytes".into(),
            });
        }
        let geo_limit: usize = env_parse("NEXUS_GEO_LIMIT", 12)?;
        if geo_limit == 0 || geo_limit > 100 {
            return Err(ConfigError::Invalid {
                key: "NEXUS_GEO_LIMIT",
                value: geo_limit.to_string(),
                reason: "must be between 1 and 100".into(),
            });
        }
        let outage_limit: u32 = env_parse("NEXUS_OUTAGE_LIMIT", 50)?;
        let bgp_event_limit: u32 = env_parse("NEXUS_BGP_EVENT_LIMIT", 20)?;
        if outage_limit > 500 || bgp_event_limit > 200 {
            return Err(ConfigError::Invalid {
                key: if outage_limit > 500 { "NEXUS_OUTAGE_LIMIT" } else { "NEXUS_BGP_EVENT_LIMIT" },
                value: format!("{outage_limit}/{bgp_event_limit}"),
                reason: "above the supported request bound (500 outages / 200 BGP events)".into(),
            });
        }

        Ok(Self {
            radar_base_url: env_string(
                "NEXUS_RADAR_BASE_URL",
                "https://api.cloudflare.com/client/v4/radar",
            )
            .trim_end_matches('/')
            .to_string(),
            nats_url: env_string("NEXUS_NATS_URL", "nats://127.0.0.1:4222"),
            poll_seconds,
            channel_capacity: channel_capacity.max(1),
            fetch_concurrency,
            http_timeout_seconds,
            max_response_bytes,
            feed_date_range: env_string("NEXUS_FEED_DATE_RANGE", "1d"),
            agg_interval: env_string("NEXUS_FEED_AGG_INTERVAL", "1h"),
            geo_limit,
            outage_date_range: env_string("NEXUS_OUTAGE_DATE_RANGE", "7d"),
            outage_limit,
            bgp_event_limit,
        })
    }
}

/// Configuration for `nexus-processor`.
#[derive(Debug, Clone, PartialEq)]
pub struct ProcessorConfig {
    pub nats_url: String,
    pub clickhouse_url: String,
    pub clickhouse_database: String,
    pub clickhouse_user: String,
    pub clickhouse_password: String,
    pub channel_capacity: usize,
    pub batch_size: usize,
    pub dedupe_capacity: usize,
    pub anomaly: AnomalyConfig,
    pub retry_base_ms: u64,
    pub retry_max_ms: u64,
    pub ack_wait_seconds: u64,
    pub max_deliver: i64,
}

impl ProcessorConfig {
    pub fn from_env() -> Result<Self, ConfigError> {
        let channel_capacity: usize = env_parse("NEXUS_CHANNEL_CAPACITY", 512)?;
        let batch_size: usize = env_parse("NEXUS_BATCH_SIZE", 64)?;
        if batch_size == 0 || batch_size > 5000 {
            return Err(ConfigError::Invalid {
                key: "NEXUS_BATCH_SIZE",
                value: batch_size.to_string(),
                reason: "must be between 1 and 5000".into(),
            });
        }
        let dedupe_capacity: usize = env_parse("NEXUS_DEDUPE_CAPACITY", 100_000)?;
        if dedupe_capacity == 0 {
            return Err(ConfigError::Invalid {
                key: "NEXUS_DEDUPE_CAPACITY",
                value: "0".into(),
                reason: "must be at least 1".into(),
            });
        }
        let z_threshold: f64 = env_parse("NEXUS_ANOMALY_Z_THRESHOLD", DEFAULT_Z_THRESHOLD)?;
        let window: usize = env_parse("NEXUS_ANOMALY_WINDOW", 24)?;
        let min_baseline: usize = env_parse("NEXUS_ANOMALY_MIN_BASELINE", 8)?;
        if !z_threshold.is_finite() || z_threshold <= 0.0 {
            return Err(ConfigError::Invalid {
                key: "NEXUS_ANOMALY_Z_THRESHOLD",
                value: z_threshold.to_string(),
                reason: "must be a finite number greater than 0".into(),
            });
        }
        if window < 2 {
            return Err(ConfigError::Invalid {
                key: "NEXUS_ANOMALY_WINDOW",
                value: window.to_string(),
                reason: "must be at least 2 points".into(),
            });
        }
        if min_baseline < 2 || min_baseline > window {
            return Err(ConfigError::Invalid {
                key: "NEXUS_ANOMALY_MIN_BASELINE",
                value: min_baseline.to_string(),
                reason: "must be between 2 and NEXUS_ANOMALY_WINDOW".into(),
            });
        }
        let retry_base_ms: u64 = env_parse("NEXUS_RETRY_BASE_MS", 250)?;
        let retry_max_ms: u64 = env_parse("NEXUS_RETRY_MAX_MS", 30_000)?;
        if retry_base_ms == 0 || retry_max_ms < retry_base_ms {
            return Err(ConfigError::Invalid {
                key: "NEXUS_RETRY_MAX_MS",
                value: format!("{retry_base_ms}/{retry_max_ms}"),
                reason: "retry max must be >= retry base and base must be > 0".into(),
            });
        }

        Ok(Self {
            nats_url: env_string("NEXUS_NATS_URL", "nats://127.0.0.1:4222"),
            clickhouse_url: env_string("NEXUS_CLICKHOUSE_URL", "http://127.0.0.1:8123")
                .trim_end_matches('/')
                .to_string(),
            clickhouse_database: env_string("NEXUS_CLICKHOUSE_DATABASE", "nexus"),
            clickhouse_user: env_string("NEXUS_CLICKHOUSE_USER", "default"),
            clickhouse_password: env_string("NEXUS_CLICKHOUSE_PASSWORD", ""),
            channel_capacity: channel_capacity.max(1),
            batch_size,
            dedupe_capacity,
            anomaly: AnomalyConfig {
                z_threshold,
                window,
                min_baseline,
            },
            retry_base_ms,
            retry_max_ms,
            ack_wait_seconds: 30,
            max_deliver: 20,
        })
    }
}

/// OTLP settings (shared by both services).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct OtelConfig {
    pub endpoint: Option<String>,
    pub namespace: String,
    pub service_name: String,
}

impl OtelConfig {
    pub fn from_env(service_name: &str) -> Self {
        Self {
            endpoint: env_opt("OTEL_EXPORTER_OTLP_ENDPOINT").map(|value| value.trim_end_matches('/').to_string()),
            namespace: env_string("OTEL_SERVICE_NAMESPACE", "nexus"),
            service_name: service_name.to_string(),
        }
    }

    pub fn enabled(&self) -> bool {
        self.endpoint.is_some()
    }
}

pub fn cloudflare_token_from_env() -> Option<String> {
    env_opt("CLOUDFLARE_API_TOKEN")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parse_helpers_handle_default_and_invalid_values() {
        std::env::remove_var("NEXUS_TEST_ONLY_NUMBER");
        assert_eq!(env_parse::<u64>("NEXUS_TEST_ONLY_NUMBER", 7).unwrap(), 7);
        std::env::set_var("NEXUS_TEST_ONLY_NUMBER", "not-a-number");
        let error = env_parse::<u64>("NEXUS_TEST_ONLY_NUMBER", 7).unwrap_err();
        assert!(error.to_string().contains("NEXUS_TEST_ONLY_NUMBER"));
        std::env::set_var("NEXUS_TEST_ONLY_NUMBER", "9");
        assert_eq!(env_parse::<u64>("NEXUS_TEST_ONLY_NUMBER", 7).unwrap(), 9);
        std::env::remove_var("NEXUS_TEST_ONLY_NUMBER");
    }

    #[test]
    fn otel_endpoint_empty_means_disabled() {
        let config = OtelConfig {
            endpoint: None,
            namespace: "nexus".into(),
            service_name: "test".into(),
        };
        assert!(!config.enabled());
        let config = OtelConfig {
            endpoint: Some("http://127.0.0.1:4318".into()),
            ..config
        };
        assert!(config.enabled());
    }
}
