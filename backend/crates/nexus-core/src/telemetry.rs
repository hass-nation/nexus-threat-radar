//! Tracing + optional OpenTelemetry OTLP/HTTP exporter initialization.
//!
//! When `OTEL_EXPORTER_OTLP_ENDPOINT` is empty the services still emit
//! structured `tracing` spans/logs, but no network exporter is created. When
//! it is set, spans are batched and exported to `{endpoint}/v1/traces`. An
//! unreachable collector never crashes the services; the batch exporter drops
//! failed batches in the background.

use crate::config::OtelConfig;
use anyhow::Context;
use opentelemetry::trace::TracerProvider as _;
use opentelemetry::KeyValue;
use opentelemetry_otlp::WithExportConfig;
use opentelemetry_sdk::{propagation::TraceContextPropagator, trace::SdkTracerProvider, Resource};
use std::time::Duration;
use tracing_subscriber::filter::EnvFilter;
use tracing_subscriber::layer::SubscriberExt;
use tracing_subscriber::util::SubscriberInitExt;

/// Keeps the tracer provider alive for the lifetime of the process and shuts
/// it down on drop.
pub struct TracingGuard {
    provider: Option<SdkTracerProvider>,
}

impl Drop for TracingGuard {
    fn drop(&mut self) {
        if let Some(provider) = self.provider.take() {
            let _ = provider.force_flush();
            let _ = provider.shutdown();
        }
    }
}

fn env_filter() -> EnvFilter {
    EnvFilter::try_from_default_env().unwrap_or_else(|_| EnvFilter::new("info,nexus=debug"))
}

/// Initialize logging/tracing. Returns a guard that must stay alive until the
/// process exits so batched spans are flushed.
pub fn init_tracing(config: &OtelConfig) -> anyhow::Result<TracingGuard> {
    let filter = env_filter();
    let fmt_layer = tracing_subscriber::fmt::layer()
        .with_target(true)
        .with_ansi(false);

    let Some(endpoint) = config.endpoint.as_deref() else {
        tracing_subscriber::registry()
            .with(filter)
            .with(fmt_layer)
            .try_init()
            .context("install tracing subscriber")?;
        return Ok(TracingGuard { provider: None });
    };

    let traces_endpoint = format!("{}/v1/traces", endpoint.trim_end_matches('/'));
    let exporter = opentelemetry_otlp::SpanExporter::builder()
        .with_http()
        .with_endpoint(traces_endpoint)
        .with_timeout(Duration::from_secs(5))
        .build()
        .context("build OTLP span exporter")?;

    let resource = Resource::builder()
        .with_service_name(config.service_name.clone())
        .with_attribute(KeyValue::new(
            "service.namespace",
            config.namespace.clone(),
        ))
        .build();

    let provider = SdkTracerProvider::builder()
        .with_batch_exporter(exporter)
        .with_resource(resource)
        .build();
    opentelemetry::global::set_text_map_propagator(TraceContextPropagator::new());
    let tracer = provider.tracer(config.service_name.clone());
    let telemetry_layer = tracing_opentelemetry::layer().with_tracer(tracer);

    tracing_subscriber::registry()
        .with(filter)
        .with(fmt_layer)
        .with(telemetry_layer)
        .try_init()
        .context("install OpenTelemetry tracing subscriber")?;

    Ok(TracingGuard {
        provider: Some(provider),
    })
}

struct HeaderInjector(Vec<(String, String)>);

impl opentelemetry::propagation::Injector for HeaderInjector {
    fn set(&mut self, key: &str, value: String) {
        self.0.push((key.to_string(), value));
    }
}

/// Best-effort W3C `traceparent` for the currently active span. Returns `None`
/// when no OTel layer/active valid span exists. Used to propagate trace
/// context through NATS headers.
pub fn current_traceparent() -> Option<String> {
    let span = tracing::Span::current();
    let context = tracing_opentelemetry::OpenTelemetrySpanExt::context(&span);
    let mut injector = HeaderInjector(Vec::new());
    opentelemetry::global::get_text_map_propagator(|propagator| {
        propagator.inject_context(&context, &mut injector);
    });
    injector
        .0
        .into_iter()
        .find(|(key, value)| key.eq_ignore_ascii_case("traceparent") && !value.is_empty())
        .map(|(_, value)| value)
}

/// Validate the shape of a W3C traceparent header (version 00). Used by
/// diagnostics and tests; services treat invalid headers as absent.
pub fn is_valid_traceparent(value: &str) -> bool {
    let parts: Vec<&str> = value.trim().split('-').collect();
    if parts.len() != 4 || parts[0] != "00" || parts[1].len() != 32 || parts[2].len() != 16 || parts[3].len() != 2 {
        return false;
    }
    let is_hex = |part: &str| part.bytes().all(|byte| byte.is_ascii_hexdigit());
    if !parts[1..].iter().all(|part| is_hex(part)) {
        return false;
    }
    !parts[1].bytes().all(|byte| byte == b'0') && !parts[2].bytes().all(|byte| byte == b'0')
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn traceparent_validation() {
        assert!(is_valid_traceparent(
            "00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01"
        ));
        assert!(!is_valid_traceparent("00-00000000000000000000000000000000-00f067aa0ba902b7-01"));
        assert!(!is_valid_traceparent("01-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01"));
        assert!(!is_valid_traceparent("garbage"));
    }

    #[test]
    fn traceparent_is_absent_without_otel_context() {
        // No subscriber/active remote span in this unit test process.
        assert_eq!(current_traceparent(), None);
    }
}
