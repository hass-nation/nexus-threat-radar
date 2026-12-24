//! NEXUS browser-side analytics engine.
//!
//! This crate is a dependency-free statistical kernel compiled to
//! `wasm32-unknown-unknown`. It exposes a small raw C ABI (no wasm-bindgen) so
//! the SolidJS client can call it directly through `WebAssembly.instantiate`.
//!
//! The engine is pure computation: it performs no network, clock, randomness
//! or storage access. All functions return `NaN` for invalid inputs instead of
//! throwing, and the exported pointer functions validate null/length/alignment
//! before reading memory.
//!
//! Anomaly method mirrors `nexus-core` (`backend/`): modified z-score against
//! a trailing baseline, using the median absolute deviation (MAD):
//!
//! ```text
//! z = 0.6745 * (x - median(baseline)) / MAD(baseline)
//! ```
//!
//! The single-point `nexus_modified_zscore` uses all preceding values as the
//! baseline (minimum 3 baseline values, so `len >= 4`). The rolling
//! `nexus_anomaly_count` uses the immediately preceding `window` values at
//! each index, requires at least 8 baseline values and `MAD > 0`. Both
//! reject a zero MAD rather than dividing by zero or inventing a fallback.

use std::alloc::{alloc, dealloc, Layout};
use std::ptr;
use std::slice;

/// ABI version exported by `nexus_abi_version`.
pub const ABI_VERSION: u32 = 1;
/// Minimum number of baseline observations for a single modified z-score.
pub const MIN_BASELINE: usize = 3;
/// Minimum trailing baseline length for rolling anomaly counting.
pub const MIN_ROLLING_BASELINE: usize = 8;
/// Standard Iglewicz-Hoaglin modified z-score scale factor.
const Z_SCALE: f64 = 0.6745;
/// Alignment used by the allocator; both f64 and u32 buffers fit this.
const ALLOC_ALIGN: usize = 8;

#[inline]
fn allocation_layout(len_bytes: usize) -> Option<Layout> {
    Layout::from_size_align(len_bytes.max(1), ALLOC_ALIGN).ok()
}

/// Allocate `len` bytes in wasm linear memory for the caller.
///
/// Returns a null pointer if the layout is invalid or the allocator fails.
/// `len` is a byte count, not an element count. Free with `nexus_free(ptr, len)`
/// using the same value of `len`. The returned pointer is 8-byte aligned.
#[no_mangle]
pub extern "C" fn nexus_alloc(len: usize) -> *mut u8 {
    match allocation_layout(len) {
        Some(layout) => unsafe { alloc(layout) },
        None => ptr::null_mut(),
    }
}

/// Free a buffer previously returned by [`nexus_alloc`].
///
/// `len` MUST be the same byte count passed to `nexus_alloc`. Null pointers
/// and invalid lengths are ignored.
///
/// # Safety
/// `ptr` must be null or a pointer returned by `nexus_alloc(len)` that has not
/// already been freed.
#[no_mangle]
pub unsafe extern "C" fn nexus_free(ptr: *mut u8, len: usize) {
    if ptr.is_null() {
        return;
    }
    if let Some(layout) = allocation_layout(len) {
        unsafe { dealloc(ptr, layout) };
    }
}

/// Return the analytics ABI version (currently `1`).
#[no_mangle]
pub extern "C" fn nexus_abi_version() -> u32 {
    ABI_VERSION
}

/// Borrow a caller-provided `f64` buffer safely.
///
/// # Safety
/// The caller must guarantee that `ptr` points to `len` readable, initialized
/// `f64` values in wasm memory for the duration of the call. The null,
/// alignment and size checks here reject obviously invalid inputs, but cannot
/// validate a non-null pointer that was never allocated.
unsafe fn f64_slice<'a>(ptr: *const f64, len: usize) -> Option<&'a [f64]> {
    if len == 0 {
        return Some(&[]);
    }
    if ptr.is_null()
        || !(ptr as usize).is_multiple_of(std::mem::align_of::<f64>())
        || len > (isize::MAX as usize) / std::mem::size_of::<f64>()
    {
        return None;
    }
    Some(unsafe { slice::from_raw_parts(ptr, len) })
}

/// Borrow a caller-provided `u32` buffer safely.
///
/// # Safety
/// The caller must guarantee that `ptr` points to `len` readable, initialized
/// `u32` values in wasm memory for the duration of the call.
unsafe fn u32_slice<'a>(ptr: *const u32, len: usize) -> Option<&'a [u32]> {
    if len == 0 {
        return Some(&[]);
    }
    if ptr.is_null()
        || !(ptr as usize).is_multiple_of(std::mem::align_of::<u32>())
        || len > (isize::MAX as usize) / std::mem::size_of::<u32>()
    {
        return None;
    }
    Some(unsafe { slice::from_raw_parts(ptr, len) })
}

/// Median of a non-empty slice. Returns `NaN` for an empty slice.
///
/// Uses `total_cmp` so the result is deterministic even if non-finite values
/// reach the helper; public functions validate finiteness before calling it.
pub(crate) fn median(values: &[f64]) -> f64 {
    if values.is_empty() {
        return f64::NAN;
    }
    let mut sorted = values.to_vec();
    sorted.sort_by(|a, b| a.total_cmp(b));
    let mid = sorted.len() / 2;
    if sorted.len().is_multiple_of(2) {
        // a + (b - a) / 2 avoids overflow for very large finite values.
        sorted[mid - 1] + (sorted[mid] - sorted[mid - 1]) / 2.0
    } else {
        sorted[mid]
    }
}

/// Median absolute deviation around a supplied median.
fn median_absolute_deviation(values: &[f64], center: f64) -> f64 {
    let deviations: Vec<f64> = values.iter().map(|value| (value - center).abs()).collect();
    median(&deviations)
}

/// Modified z-score of the final value against all preceding values.
///
/// Baseline = `values[..len - 1]`, candidate = `values[len - 1]`.
/// Returns `NaN` when `len < 4`, fewer than 3 baseline values exist, any input
/// is non-finite, `MAD <= 0`, or the result is non-finite.
pub fn modified_zscore(values: &[f64]) -> f64 {
    if values.len() < MIN_BASELINE + 1 || values.iter().any(|v| !v.is_finite()) {
        return f64::NAN;
    }
    let Some((&candidate, baseline)) = values.split_last() else {
        return f64::NAN;
    };
    if baseline.len() < MIN_BASELINE {
        return f64::NAN;
    }
    let center = median(baseline);
    let mad = median_absolute_deviation(baseline, center);
    if !mad.is_finite() || mad <= 0.0 {
        return f64::NAN;
    }
    let z = Z_SCALE * (candidate - center) / mad;
    if z.is_finite() {
        z
    } else {
        f64::NAN
    }
}

/// Percent change between the median of `values[split..]` and the median of
/// `values[..split]`.
///
/// Formula: `(recent_median - baseline_median) / baseline_median * 100`.
/// Returns `NaN` for an invalid split, empty side, non-finite input, a zero
/// baseline median, or a non-finite result.
pub fn baseline_delta_pct(values: &[f64], split: usize) -> f64 {
    if values.is_empty() || split == 0 || split >= values.len() {
        return f64::NAN;
    }
    if values.iter().any(|v| !v.is_finite()) {
        return f64::NAN;
    }
    let baseline_median = median(&values[..split]);
    let recent_median = median(&values[split..]);
    if baseline_median == 0.0 {
        return f64::NAN;
    }
    let delta = (recent_median - baseline_median) / baseline_median * 100.0;
    if delta.is_finite() {
        delta
    } else {
        f64::NAN
    }
}

/// Count points whose trailing-baseline modified z-score has `|z| >= threshold`.
///
/// At index `i`, the baseline is `values[i.saturating_sub(window)..i]` (the
/// immediately preceding at most `window` points). At least 8 baseline points
/// are required. Points with a non-finite candidate or non-finite baseline are
/// skipped, as are zero-MAD baselines. `window < 8` therefore returns 0.
/// The count is independent of the candidate being excluded from its baseline.
pub fn anomaly_count(values: &[f64], window: usize, threshold: f64) -> u32 {
    if window < MIN_ROLLING_BASELINE || values.len() <= MIN_ROLLING_BASELINE {
        return 0;
    }
    let mut count: u32 = 0;
    for index in MIN_ROLLING_BASELINE..values.len() {
        let start = index.saturating_sub(window);
        let baseline = &values[start..index];
        if baseline.len() < MIN_ROLLING_BASELINE {
            continue;
        }
        let candidate = values[index];
        if !candidate.is_finite() || baseline.iter().any(|v| !v.is_finite()) {
            continue;
        }
        let center = median(baseline);
        let mad = median_absolute_deviation(baseline, center);
        if !mad.is_finite() || mad <= 0.0 {
            continue;
        }
        let z = Z_SCALE * (candidate - center) / mad;
        if z.is_finite() && z.abs() >= threshold {
            count = count.saturating_add(1);
        }
    }
    count
}

/// Shannon entropy of a count vector, in bits.
///
/// Zero-count bins are ignored. Returns `NaN` for an empty slice or when the
/// total count is zero.
pub fn shannon_entropy(counts: &[u32]) -> f64 {
    if counts.is_empty() {
        return f64::NAN;
    }
    let total: f64 = counts.iter().map(|&count| count as f64).sum();
    if total == 0.0 || !total.is_finite() {
        return f64::NAN;
    }
    let mut entropy = 0.0_f64;
    for &count in counts {
        if count == 0 {
            continue;
        }
        let probability = count as f64 / total;
        entropy -= probability * probability.log2();
    }
    if entropy.is_finite() {
        entropy.max(0.0)
    } else {
        f64::NAN
    }
}

/// Exported C ABI: modified z-score of the final element of an `f64` array.
///
/// Returns `NaN` for invalid pointers, insufficient length, non-finite values
/// or a zero MAD.
///
/// # Safety
/// `ptr` must be null or point to `len` readable, initialized values in wasm
/// memory for the duration of the call.
#[no_mangle]
pub unsafe extern "C" fn nexus_modified_zscore(ptr: *const f64, len: usize) -> f64 {
    match unsafe { f64_slice(ptr, len) } {
        Some(values) => modified_zscore(values),
        None => f64::NAN,
    }
}

/// Exported C ABI: percent change between the two halves at `split`.
///
/// # Safety
/// `ptr` must be null or point to `len` readable, initialized values in wasm
/// memory for the duration of the call.
#[no_mangle]
pub unsafe extern "C" fn nexus_baseline_delta_pct(
    ptr: *const f64,
    len: usize,
    split: usize,
) -> f64 {
    match unsafe { f64_slice(ptr, len) } {
        Some(values) => baseline_delta_pct(values, split),
        None => f64::NAN,
    }
}

/// Exported C ABI: count of rolling trailing-baseline modified-z anomalies.
///
/// # Safety
/// `ptr` must be null or point to `len` readable, initialized values in wasm
/// memory for the duration of the call.
#[no_mangle]
pub unsafe extern "C" fn nexus_anomaly_count(
    ptr: *const f64,
    len: usize,
    window: usize,
    threshold: f64,
) -> u32 {
    match unsafe { f64_slice(ptr, len) } {
        Some(values) => anomaly_count(values, window, threshold),
        None => 0,
    }
}

/// Exported C ABI: Shannon entropy in bits of a `u32` count array.
///
/// # Safety
/// `ptr` must be null or point to `len` readable, initialized values in wasm
/// memory for the duration of the call.
#[no_mangle]
pub unsafe extern "C" fn nexus_shannon_entropy(ptr: *const u32, len: usize) -> f64 {
    match unsafe { u32_slice(ptr, len) } {
        Some(counts) => shannon_entropy(counts),
        None => f64::NAN,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn assert_close(actual: f64, expected: f64, tolerance: f64) {
        assert!(
            (actual - expected).abs() <= tolerance,
            "expected {expected} ± {tolerance}, got {actual}"
        );
    }

    #[test]
    fn allocator_roundtrip_is_aligned_and_reusable() {
        let len = 8 * 16;
        let p = nexus_alloc(len);
        assert!(!p.is_null());
        assert_eq!(p as usize % ALLOC_ALIGN, 0);
        unsafe {
            ptr::write_bytes(p, 0xAB, len);
            assert_eq!(*p.add(len - 1), 0xAB);
            nexus_free(p, len);
            nexus_free(ptr::null_mut(), len);
        }

        // Zero-length requests must still return an allocation safe to free.
        let zero = nexus_alloc(0);
        assert!(!zero.is_null());
        unsafe { nexus_free(zero, 0) };
    }

    #[test]
    fn baseline_delta_handles_even_splits() {
        // Baseline sorted: [10, 20] -> 15; recent sorted: [15, 25] -> 20.
        let values = [10.0, 20.0, 25.0, 15.0];
        assert_close(baseline_delta_pct(&values, 2), 33.333_333_333, 1e-6);
    }

    #[test]
    fn median_handles_odd_and_even_lengths() {
        assert_eq!(median(&[5.0]), 5.0);
        assert_eq!(median(&[3.0, 1.0, 2.0]), 2.0);
        assert_eq!(median(&[4.0, 1.0, 3.0, 2.0]), 2.5);
        assert!(median(&[]).is_nan());
    }

    #[test]
    fn modified_zscore_matches_hand_calculation() {
        // Baseline [10, 11, 12, 13, 14]: median 12, deviations [2,1,0,1,2],
        // MAD 1. Candidate 20 -> 0.6745 * 8.
        let values = [10.0, 11.0, 12.0, 13.0, 14.0, 20.0];
        assert_close(modified_zscore(&values), 0.6745 * 8.0, 1e-12);

        // Candidate below baseline: symmetric magnitude with negative sign.
        let values = [10.0, 11.0, 12.0, 13.0, 14.0, 4.0];
        assert_close(modified_zscore(&values), -0.6745 * 8.0, 1e-12);
    }

    #[test]
    fn modified_zscore_with_minimum_length_uses_three_point_baseline() {
        // Baseline [1, 2, 3]: median 2, deviations [1,0,1], MAD 1.
        let values = [1.0, 2.0, 3.0, 10.0];
        assert_close(modified_zscore(&values), 0.6745 * 8.0, 1e-12);
    }

    #[test]
    fn modified_zscore_even_baseline_uses_mad() {
        // Baseline [1, 2, 3, 4]: median 2.5, deviations [1.5,0.5,0.5,1.5], MAD 1.
        let values = [1.0, 2.0, 3.0, 4.0, 10.0];
        assert_close(modified_zscore(&values), 0.6745 * 7.5, 1e-12);
    }

    #[test]
    fn modified_zscore_rejects_short_baselines() {
        assert!(modified_zscore(&[]).is_nan());
        assert!(modified_zscore(&[1.0, 2.0, 3.0]).is_nan());
        assert!(modified_zscore(&[1.0, 2.0, 3.0, 4.0, 5.0]).is_finite());
    }

    #[test]
    fn modified_zscore_rejects_zero_mad_and_non_finite_inputs() {
        assert!(modified_zscore(&[5.0, 5.0, 5.0, 5.0, 9.0]).is_nan());
        assert!(modified_zscore(&[1.0, 2.0, 3.0, f64::NAN]).is_nan());
        assert!(modified_zscore(&[1.0, 2.0, 3.0, f64::INFINITY]).is_nan());
        assert!(modified_zscore(&[f64::NEG_INFINITY, 2.0, 3.0, 4.0]).is_nan());
    }

    #[test]
    fn baseline_delta_pct_computes_change_and_rejects_invalid_inputs() {
        assert_close(
            baseline_delta_pct(&[10.0, 10.0, 12.0, 14.0], 2),
            30.0,
            1e-12,
        );
        assert_close(
            baseline_delta_pct(&[100.0, 100.0, 50.0, 50.0], 2),
            -50.0,
            1e-12,
        );
        assert!(baseline_delta_pct(&[1.0, 2.0, 3.0], 0).is_nan());
        assert!(baseline_delta_pct(&[1.0, 2.0, 3.0], 3).is_nan());
        assert!(baseline_delta_pct(&[1.0, 2.0, 3.0], 9).is_nan());
        assert!(baseline_delta_pct(&[], 1).is_nan());
        assert!(baseline_delta_pct(&[0.0, 0.0, 5.0, 5.0], 2).is_nan());
        assert!(baseline_delta_pct(&[1.0, f64::NAN, 3.0, 4.0], 2).is_nan());
    }

    #[test]
    fn anomaly_count_counts_only_outliers_against_trailing_window() {
        let mut values = Vec::new();
        for _ in 0..12 {
            values.push(100.0);
            values.push(102.0);
        }
        values.push(500.0); // index 24: baseline 24 alternating values, MAD 1
        assert_eq!(anomaly_count(&values, 24, 3.5), 1);
        assert_eq!(anomaly_count(&values, 8, 3.5), 1);
        assert_eq!(anomaly_count(&values, 24, 1000.0), 0);
    }

    #[test]
    fn anomaly_count_respects_minimum_window_and_constant_baselines() {
        let values = [
            100.0, 102.0, 100.0, 102.0, 100.0, 102.0, 100.0, 102.0, 500.0,
        ];
        assert_eq!(anomaly_count(&values, 8, 3.5), 1);
        assert_eq!(anomaly_count(&values, 7, 3.5), 0);
        assert_eq!(anomaly_count(&values, 0, 3.5), 0);

        let constant = [5.0; 32];
        assert_eq!(anomaly_count(&constant, 24, 3.5), 0);

        // Null/short inputs and non-finite points are ignored, never counted.
        assert_eq!(anomaly_count(&[], 24, 3.5), 0);
        let mut with_nan = Vec::new();
        for _ in 0..12 {
            with_nan.push(100.0);
            with_nan.push(102.0);
        }
        with_nan.push(f64::NAN); // index 24: non-finite candidate is skipped
        assert_eq!(anomaly_count(&with_nan, 24, 3.5), 0);
    }

    #[test]
    fn anomaly_count_uses_only_the_trailing_window() {
        let mut values = vec![
            1_000_000.0,
            1.0,
            2.0,
            3.0,
            4.0,
            5.0,
            6.0,
            7.0,
            8.0,
            9.0,
            10.0,
            100.0,
        ];
        // At index 11, the trailing window of 8 is indices 3..11
        // ([4,5,6,7,8,9,10]). Only the final candidate is a large outlier.
        // The extreme value at index 0 lies outside every trailing window.
        assert_eq!(anomaly_count(&values, 8, 3.5), 1);
        // A huge value far outside the window must not influence the candidate's baseline.
        values[0] = 1_000_000.0;
        assert_eq!(anomaly_count(&values, 8, 3.5), 1);
    }

    #[test]
    fn shannon_entropy_known_cases() {
        assert_close(shannon_entropy(&[1, 1, 1, 1]), 2.0, 1e-12);
        assert_eq!(shannon_entropy(&[1, 0, 0, 0]), 0.0);
        assert_eq!(shannon_entropy(&[1]), 0.0);
        assert_close(
            shannon_entropy(&[3, 1]),
            -(0.75 * 0.75_f64.log2() + 0.25 * 0.25_f64.log2()),
            1e-12,
        );
        assert!(shannon_entropy(&[]).is_nan());
        assert!(shannon_entropy(&[0, 0, 0]).is_nan());
    }

    #[test]
    fn exported_pointer_functions_validate_inputs() {
        assert_eq!(nexus_abi_version(), 1);
        // SAFETY: each pointer is null or borrows a live local array of `len` values.
        unsafe {
            assert!(nexus_modified_zscore(ptr::null(), 5).is_nan());
            assert_eq!(nexus_anomaly_count(ptr::null(), 5, 24, 3.5), 0);
            assert!(nexus_modified_zscore(ptr::null(), 0).is_nan());
            assert!(nexus_baseline_delta_pct(ptr::null(), 0, 1).is_nan());
            assert!(nexus_shannon_entropy(ptr::null(), 0).is_nan());

            let values = [10.0_f64, 11.0, 12.0, 13.0, 14.0, 20.0];
            let expected = nexus_modified_zscore(values.as_ptr(), values.len());
            assert_close(expected, 0.6745 * 8.0, 1e-12);

            let counts = [1_u32, 1, 1, 1];
            assert_close(
                nexus_shannon_entropy(counts.as_ptr(), counts.len()),
                2.0,
                1e-12,
            );
        }
    }
}
