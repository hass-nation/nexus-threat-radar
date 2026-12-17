//! Statistical anomaly detection against a trailing historical baseline.
//!
//! The detector uses the modified z-score with median absolute deviation
//! (`0.6745 * (x - median) / MAD`). It deliberately emits nothing when the
//! baseline is too short or MAD is zero; a zero MAD is not treated as
//! infinite confidence.

use crate::model::{Anomaly, SeriesSnapshot};
use sha2::{Digest, Sha256};
use std::cmp::Ordering;

pub const METHOD_MODIFIED_Z_MAD: &str = "modified_z_score_mad";
pub const DEFAULT_Z_THRESHOLD: f64 = 3.5;

/// Configuration for anomaly detection (from NEXUS_ANOMALY_* env vars).
#[derive(Debug, Clone, PartialEq)]
pub struct AnomalyConfig {
    pub z_threshold: f64,
    pub window: usize,
    pub min_baseline: usize,
}

impl Default for AnomalyConfig {
    fn default() -> Self {
        Self {
            z_threshold: DEFAULT_Z_THRESHOLD,
            window: 24,
            min_baseline: 8,
        }
    }
}

/// Median of a non-empty finite slice. Even-length samples use the mean of the
/// two central order statistics.
pub fn median(values: &[f64]) -> Option<f64> {
    let mut sorted: Vec<f64> = values.iter().copied().filter(|v| v.is_finite()).collect();
    if sorted.is_empty() {
        return None;
    }
    sorted.sort_by(|a, b| a.partial_cmp(b).unwrap_or(Ordering::Equal));
    let middle = sorted.len() / 2;
    if sorted.len() % 2 == 1 {
        Some(sorted[middle])
    } else {
        Some((sorted[middle - 1] + sorted[middle]) / 2.0)
    }
}

/// Median absolute deviation from the sample median.
pub fn median_absolute_deviation(values: &[f64]) -> Option<f64> {
    let center = median(values)?;
    let deviations: Vec<f64> = values
        .iter()
        .copied()
        .filter(|v| v.is_finite())
        .map(|value| (value - center).abs())
        .collect();
    median(&deviations)
}

/// Modified z-score for `observed` against `baseline_median` and
/// `baseline_mad`. Returns `None` unless MAD is finite and strictly positive.
pub fn modified_z_score(observed: f64, baseline_median: f64, baseline_mad: f64) -> Option<f64> {
    if !observed.is_finite() || !baseline_median.is_finite() || !baseline_mad.is_finite() {
        return None;
    }
    if baseline_mad <= f64::EPSILON {
        return None;
    }
    Some(0.6745 * (observed - baseline_median) / baseline_mad)
}

/// Severity mapping per docs/architecture.md §4.6. The configured threshold
/// is a floor for every band: with a custom threshold above a fixed band
/// edge (e.g. 10.0), a z of 5.0 is below the floor and must not emit
/// "elevated". Default-threshold behaviour (3.5) is unchanged.
pub fn severity_for(abs_z: f64, threshold: f64) -> Option<&'static str> {
    if !abs_z.is_finite() || !threshold.is_finite() || abs_z < threshold {
        None
    } else if abs_z >= 6.0 {
        Some("critical")
    } else if abs_z >= 4.5 {
        Some("elevated")
    } else {
        Some("watch")
    }
}

fn anomaly_id(
    series_key: &str,
    ts: u64,
    observed: f64,
    baseline_median: f64,
    baseline_mad: f64,
) -> String {
    let mut hasher = Sha256::new();
    hasher.update(series_key.as_bytes());
    hasher.update(b"|");
    hasher.update(ts.to_string().as_bytes());
    hasher.update(b"|");
    hasher.update(format!("{observed:.6}").as_bytes());
    hasher.update(b"|");
    hasher.update(format!("{baseline_median:.6}").as_bytes());
    hasher.update(b"|");
    hasher.update(format!("{baseline_mad:.6}").as_bytes());
    hex::encode(hasher.finalize())
}

/// Detect an anomaly at the most recent point of `series`, comparing it to
/// the trailing `window` points before it.
pub fn detect_anomaly(series: &SeriesSnapshot, cfg: &AnomalyConfig, detected_at_ms: u64) -> Option<Anomaly> {
    if series.points.len() < 2 || cfg.window == 0 || cfg.min_baseline == 0 {
        return None;
    }
    if !cfg.z_threshold.is_finite() || cfg.z_threshold <= 0.0 {
        return None;
    }

    let mut points = series.points.clone();
    points.sort_by_key(|point| point.ts);

    let latest = points.pop()?;
    if !latest.value.is_finite() {
        return None;
    }

    let start = points.len().saturating_sub(cfg.window);
    let baseline: Vec<f64> = points[start..]
        .iter()
        .map(|point| point.value)
        .filter(|value| value.is_finite())
        .collect();
    if baseline.len() < cfg.min_baseline {
        return None;
    }

    let baseline_median = median(&baseline)?;
    let baseline_mad = median_absolute_deviation(&baseline)?;
    let z = modified_z_score(latest.value, baseline_median, baseline_mad)?;
    let abs_z = z.abs();
    let severity = severity_for(abs_z, cfg.z_threshold)?;

    let delta_pct = if baseline_median.abs() > f64::EPSILON {
        ((latest.value - baseline_median) / baseline_median.abs()) * 100.0
    } else {
        0.0
    };

    Some(Anomaly {
        id: anomaly_id(
            &series.series_key,
            latest.ts,
            latest.value,
            baseline_median,
            baseline_mad,
        ),
        series_key: series.series_key.clone(),
        ts: latest.ts,
        observed: latest.value,
        baseline_median,
        baseline_mad,
        modified_z: z,
        delta_pct,
        severity: severity.to_string(),
        direction: if z >= 0.0 { "above" } else { "below" }.to_string(),
        method: METHOD_MODIFIED_Z_MAD.to_string(),
        window_size: baseline.len().min(u16::MAX as usize) as u16,
        detected_at: detected_at_ms,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::TelemetryPoint;

    fn series_with(values: &[f64]) -> SeriesSnapshot {
        SeriesSnapshot {
            series_key: "attacks.layer7.requests.global".to_string(),
            kind: "attack_l7".to_string(),
            label: "test".to_string(),
            layer: "L7".to_string(),
            unit: "requests".to_string(),
            agg_interval: "1h".to_string(),
            normalization: "RAW_VALUES".to_string(),
            points: values
                .iter()
                .enumerate()
                .map(|(index, value)| TelemetryPoint {
                    ts: 1_000 + index as u64 * 3_600_000,
                    value: *value,
                })
                .collect(),
            observed_at: 0,
            fetched_at: 0,
            last_updated: 0,
            source: "cloudflare_radar".to_string(),
            source_url: String::new(),
            confidence: 5,
            date_start: None,
            date_end: None,
            notice: String::new(),
        }
    }

    #[test]
    fn clear_outlier_is_detected_as_critical() {
        let mut values = vec![100.0, 102.0, 98.0, 101.0, 99.0, 100.0, 97.0, 103.0, 100.0, 101.0];
        values.push(400.0);
        let series = series_with(&values);
        let anomaly = detect_anomaly(&series, &AnomalyConfig::default(), 9_999).expect("anomaly");
        assert_eq!(anomaly.series_key, series.series_key);
        assert_eq!(anomaly.observed, 400.0);
        assert_eq!(anomaly.baseline_median, 100.0);
        assert_eq!(anomaly.baseline_mad, 1.0);
        assert!(anomaly.modified_z > 100.0);
        assert_eq!(anomaly.severity, "critical");
        assert_eq!(anomaly.direction, "above");
        assert_eq!(anomaly.window_size, 10);
        assert_eq!(anomaly.detected_at, 9_999);
        assert!(anomaly.delta_pct > 299.0);
        assert_eq!(anomaly.id.len(), 64);
    }

    #[test]
    fn negative_outlier_is_detected_below() {
        let mut values = vec![100.0, 102.0, 98.0, 101.0, 99.0, 100.0, 97.0, 103.0, 100.0];
        values.push(20.0);
        let anomaly = detect_anomaly(&series_with(&values), &AnomalyConfig::default(), 1).expect("anomaly");
        assert_eq!(anomaly.direction, "below");
        assert!(anomaly.modified_z < 0.0);
        assert!(anomaly.delta_pct < -79.0);
    }

    #[test]
    fn normal_variation_is_not_flagged() {
        let series = series_with(&[100.0, 102.0, 98.0, 101.0, 99.0, 100.0, 97.0, 103.0, 100.0, 104.0]);
        assert!(detect_anomaly(&series, &AnomalyConfig::default(), 1).is_none());
    }

    #[test]
    fn insufficient_baseline_is_not_flagged() {
        // 8 baseline points are required by default; fewer must never emit.
        let series = series_with(&[100.0, 101.0, 99.0, 500.0]);
        assert!(detect_anomaly(&series, &AnomalyConfig::default(), 1).is_none());
    }

    #[test]
    fn zero_mad_is_not_treated_as_infinite_confidence() {
        // Perfectly flat baseline produces MAD == 0. The detector must abstain.
        let series = series_with(&[100.0; 12].iter().copied().chain([500.0]).collect::<Vec<_>>());
        assert!(detect_anomaly(&series, &AnomalyConfig::default(), 1).is_none());
        assert_eq!(modified_z_score(500.0, 100.0, 0.0), None);
        assert_eq!(modified_z_score(500.0, 100.0, f64::NAN), None);
    }

    #[test]
    fn window_limits_baseline_and_id_is_stable() {
        let mut values = Vec::new();
        for i in 0..30 {
            values.push(100.0 + if i % 2 == 0 { 1.0 } else { -1.0 });
        }
        values.push(160.0);
        let cfg = AnomalyConfig {
            window: 12,
            ..AnomalyConfig::default()
        };
        let first = detect_anomaly(&series_with(&values), &cfg, 10).expect("anomaly");
        let second = detect_anomaly(&series_with(&values), &cfg, 99).expect("anomaly again");
        assert_eq!(first.window_size, 12);
        assert_eq!(first.id, second.id, "id excludes detected_at and is stable");
        assert_ne!(first.detected_at, second.detected_at);
        assert!(first.modified_z > 0.0);
        assert_eq!(first.severity, "critical");
    }

    #[test]
    fn severity_thresholds_match_contract() {
        assert_eq!(severity_for(6.0, 3.5), Some("critical"));
        assert_eq!(severity_for(4.5, 3.5), Some("elevated"));
        assert_eq!(severity_for(3.5, 3.5), Some("watch"));
        assert_eq!(severity_for(3.49, 3.5), None);
        assert_eq!(severity_for(f64::NAN, 3.5), None);
        // A custom threshold is a floor for all bands, not just "watch".
        assert_eq!(severity_for(5.0, 10.0), None);
        assert_eq!(severity_for(10.0, 10.0), Some("critical"));
    }

    #[test]
    fn median_and_mad_handle_even_samples() {
        assert_eq!(median(&[1.0, 2.0, 3.0, 4.0]), Some(2.5));
        assert_eq!(median(&[]), None);
        assert_eq!(median_absolute_deviation(&[1.0, 2.0, 3.0, 4.0]), Some(1.0));
    }
}
