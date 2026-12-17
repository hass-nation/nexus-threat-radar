// Loader and typed wrapper for analytics-wasm/pkg/nexus_analytics.wasm.
// ABI v1, as documented in analytics-wasm/README.md. len is a byte count for
// nexus_alloc/nexus_free and an element count for the analysis functions.

export const ANALYTICS_WASM_URL = `${import.meta.env.BASE_URL}wasm/nexus_analytics.wasm`;
export const ANALYTICS_ABI_VERSION = 1;

interface AnalyticsExports {
  memory: WebAssembly.Memory;
  nexus_abi_version: () => number;
  nexus_alloc: (lenBytes: number) => number;
  nexus_free: (ptr: number, lenBytes: number) => void;
  nexus_modified_zscore: (ptr: number, len: number) => number;
  nexus_baseline_delta_pct: (ptr: number, len: number, split: number) => number;
  nexus_anomaly_count: (ptr: number, len: number, windowSize: number, threshold: number) => number;
  nexus_shannon_entropy: (ptr: number, len: number) => number;
}

function validateExports(raw: WebAssembly.Exports): AnalyticsExports {
  const ex = raw as unknown as Partial<AnalyticsExports> & Record<string, unknown>;
  const requiredFns = [
    'nexus_abi_version',
    'nexus_alloc',
    'nexus_free',
    'nexus_modified_zscore',
    'nexus_baseline_delta_pct',
    'nexus_anomaly_count',
    'nexus_shannon_entropy',
  ] as const;
  for (const name of requiredFns) {
    if (typeof ex[name] !== 'function') {
      throw new Error(`analytics wasm missing export ${name}`);
    }
  }
  if (!(ex.memory instanceof WebAssembly.Memory)) {
    throw new Error('analytics wasm does not export its linear memory');
  }
  const exports = ex as AnalyticsExports;
  const version = Number(exports.nexus_abi_version());
  if (version !== ANALYTICS_ABI_VERSION) {
    throw new Error(`unsupported analytics wasm ABI version ${version} (expected ${ANALYTICS_ABI_VERSION})`);
  }
  return exports;
}

/**
 * Thin, allocation-safe wrapper. Every call allocates a fresh buffer, creates
 * the typed-array view after allocation (memory growth detaches old views),
 * calls the scalar export and frees with the original byte length.
 */
export class WasmAnalytics {
  private readonly ex: AnalyticsExports;

  constructor(exports: AnalyticsExports) {
    this.ex = exports;
  }

  get abiVersion(): number {
    return ANALYTICS_ABI_VERSION;
  }

  private withF64<T>(values: number[], fn: (ptr: number, len: number) => T, fallback: T): T {
    if (!Array.isArray(values) || values.length === 0) return fallback;
    const bytes = values.length * 8;
    const ptr = this.ex.nexus_alloc(bytes) >>> 0;
    if (ptr === 0) throw new Error('analytics wasm allocation failed');
    try {
      new Float64Array(this.ex.memory.buffer, ptr, values.length).set(values);
      return fn(ptr, values.length);
    } finally {
      this.ex.nexus_free(ptr, bytes);
    }
  }

  private withU32<T>(values: number[], fn: (ptr: number, len: number) => T, fallback: T): T {
    if (!Array.isArray(values) || values.length === 0) return fallback;
    const bytes = values.length * 4;
    const ptr = this.ex.nexus_alloc(bytes) >>> 0;
    if (ptr === 0) throw new Error('analytics wasm allocation failed');
    try {
      new Uint32Array(this.ex.memory.buffer, ptr, values.length).set(values);
      return fn(ptr, values.length);
    } finally {
      this.ex.nexus_free(ptr, bytes);
    }
  }

  /** Modified z-score of the final value against all preceding values; NaN if insufficient/MAD 0. */
  modifiedZScore(values: number[]): number {
    return this.withF64(values, (ptr, len) => this.ex.nexus_modified_zscore(ptr, len), NaN);
  }

  /** Percent change between medians of [split..len) and [..split); NaN if invalid. */
  baselineDeltaPct(values: number[], split: number): number {
    const safeSplit = Math.trunc(split);
    if (!Number.isFinite(safeSplit) || safeSplit <= 0) return NaN;
    return this.withF64(
      values,
      (ptr, len) => this.ex.nexus_baseline_delta_pct(ptr, len, safeSplit),
      NaN,
    );
  }

  /** Count points with trailing-baseline |z| >= threshold. */
  anomalyCount(values: number[], windowSize: number, threshold: number): number {
    const w = Math.trunc(windowSize);
    if (!Number.isFinite(w) || w < 1) return 0;
    const result = this.withF64(
      values,
      (ptr, len) => this.ex.nexus_anomaly_count(ptr, len, w, threshold),
      0,
    );
    return Number.isFinite(result) ? Math.trunc(result) : 0;
  }

  /** Shannon entropy in bits for non-negative counts. */
  shannonEntropy(counts: number[]): number {
    return this.withU32(counts, (ptr, len) => this.ex.nexus_shannon_entropy(ptr, len), NaN);
  }
}

/**
 * Fetch and instantiate the WASM engine. The module imports nothing, so an
 * empty import object is correct. instantiateStreaming is preferred, with an
 * ArrayBuffer fallback for servers that do not send application/wasm.
 */
export async function loadAnalyticsWasm(url = ANALYTICS_WASM_URL): Promise<WasmAnalytics> {
  let response: Response;
  try {
    response = await fetch(url, { cache: 'no-store' });
  } catch (error) {
    throw new Error(`analytics wasm fetch failed: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (!response.ok) {
    throw new Error(`analytics wasm HTTP ${response.status}`);
  }

  let instance: WebAssembly.Instance | null = null;
  if (typeof WebAssembly.instantiateStreaming === 'function') {
    try {
      const cloned = response.clone();
      const result = await WebAssembly.instantiateStreaming(cloned, {});
      instance = result.instance;
    } catch {
      instance = null;
    }
  }
  if (!instance) {
    let bytes: ArrayBuffer;
    try {
      bytes = await response.arrayBuffer();
    } catch {
      bytes = await (await fetch(url, { cache: 'no-store' })).arrayBuffer();
    }
    const result = await WebAssembly.instantiate(bytes, {});
    instance = result.instance;
  }
  return new WasmAnalytics(validateExports(instance.exports));
}
