// Deterministic statistics used by the JS fallback and alert evaluation.
// These mirror the definitions in analytics-wasm/README.md so the WASM engine
// and the fallback agree.

export function median(values: number[]): number {
  if (values.length === 0) return NaN;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

export function medianAbsoluteDeviation(values: number[], center = median(values)): number {
  if (!Number.isFinite(center) || values.length === 0) return NaN;
  return median(values.map((v) => Math.abs(v - center)));
}

export interface BaselineStats {
  baseline_median: number;
  baseline_mad: number;
  baseline_count: number;
}

/** Baseline statistics for the trailing values (everything before the last). */
export function trailingBaseline(values: number[]): BaselineStats {
  const baseline = values.length > 1 ? values.slice(0, -1) : [];
  const finite = baseline.every(Number.isFinite) && values.every(Number.isFinite);
  const center = finite ? median(baseline) : NaN;
  const mad = finite ? medianAbsoluteDeviation(baseline, center) : NaN;
  return { baseline_median: center, baseline_mad: mad, baseline_count: baseline.length };
}

/**
 * Modified z-score of the final value against all preceding values.
 * Returns NaN with fewer than 3 baseline points, non-finite input, MAD <= 0.
 * Mirrors WASM `nexus_modified_zscore`.
 */
export function modifiedZScore(values: number[]): number {
  if (values.length < 4) return NaN;
  if (!values.every(Number.isFinite)) return NaN;
  const { baseline_median, baseline_mad } = trailingBaseline(values);
  if (!Number.isFinite(baseline_median) || !(baseline_mad > 0)) return NaN;
  const z = (0.6745 * (values[values.length - 1] - baseline_median)) / baseline_mad;
  return Number.isFinite(z) ? z : NaN;
}

/**
 * Percent change between the median of the recent window and the median of
 * the baseline slice. Mirrors WASM `nexus_baseline_delta_pct`.
 */
export function baselineDeltaPct(values: number[], split: number): number {
  if (!values.length || split <= 0 || split >= values.length) return NaN;
  if (!values.every(Number.isFinite)) return NaN;
  const base = median(values.slice(0, split));
  const recent = median(values.slice(split));
  if (!Number.isFinite(base) || base === 0) return NaN;
  const pct = ((recent - base) / base) * 100;
  return Number.isFinite(pct) ? pct : NaN;
}

/** Shannon entropy in bits of non-negative counts. Mirrors WASM. */
export function shannonEntropy(counts: number[]): number {
  if (!counts.length) return NaN;
  if (counts.some((c) => !Number.isFinite(c) || c < 0)) return NaN;
  const total = counts.reduce((acc, c) => acc + c, 0);
  if (total <= 0) return NaN;
  let entropy = 0;
  for (const count of counts) {
    if (count === 0) continue;
    const p = count / total;
    entropy -= p * Math.log2(p);
  }
  return entropy;
}

/** Maximum drawdown percent of a series (0..100). Useful for local summaries. */
export function maxDrawdownPct(values: number[]): number {
  let peak = -Infinity;
  let worst = 0;
  for (const v of values) {
    if (!Number.isFinite(v)) continue;
    if (v > peak) peak = v;
    if (peak > 0) {
      const dd = ((peak - v) / peak) * 100;
      if (dd > worst) worst = dd;
    }
  }
  return worst;
}

/**
 * Local rolling anomaly counter: for each index at least 8 points in, take the
 * preceding `window` points as baseline and count |z| >= threshold. Mirrors
 * WASM `nexus_anomaly_count`.
 */
export function countRollingAnomalies(values: number[], window: number, threshold: number): number {
  if (window < 8 || values.length <= 8 || !Number.isFinite(threshold)) return 0;
  let count = 0;
  for (let i = 8; i < values.length; i += 1) {
    const start = Math.max(0, i - window);
    const sample = values.slice(start, i + 1);
    const z = modifiedZScore(sample);
    if (Number.isFinite(z) && Math.abs(z) >= threshold) count += 1;
  }
  return count;
}
