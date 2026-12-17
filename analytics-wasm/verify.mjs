#!/usr/bin/env node
// Smoke-tests analytics-wasm/pkg/nexus_analytics.wasm through the same raw
// WebAssembly ABI the browser uses. Run from the repository root (or anywhere):
//   node analytics-wasm/verify.mjs
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const wasmPath = resolve(here, 'pkg', 'nexus_analytics.wasm');
const bytes = readFileSync(wasmPath);
const { instance } = await WebAssembly.instantiate(bytes, {});
const e = instance.exports;

const required = [
  'memory',
  'nexus_abi_version',
  'nexus_alloc',
  'nexus_free',
  'nexus_modified_zscore',
  'nexus_baseline_delta_pct',
  'nexus_anomaly_count',
  'nexus_shannon_entropy',
];
for (const name of required) {
  if (!(name in e)) throw new Error(`missing wasm export: ${name}`);
}
const assert = (condition, message) => {
  if (!condition) throw new Error(`ASSERTION FAILED: ${message}`);
};
const close = (actual, expected, tolerance, label) => {
  assert(
    Number.isFinite(actual) && Math.abs(actual - expected) <= tolerance,
    `${label}: expected ${expected} +/- ${tolerance}, got ${actual}`,
  );
};

// Memory is allocated inside wasm, then written through a view of its buffer.
// Recreate views after every allocation: wasm memory growth detaches old views.
function writeF64(values) {
  const lengthBytes = values.length * 8;
  const ptr = e.nexus_alloc(lengthBytes) >>> 0;
  assert(ptr !== 0, 'nexus_alloc returned null for f64 buffer');
  new Float64Array(e.memory.buffer, ptr, values.length).set(values);
  return { ptr, lengthBytes };
}
function writeU32(values) {
  const lengthBytes = values.length * 4;
  const ptr = e.nexus_alloc(lengthBytes) >>> 0;
  assert(ptr !== 0, 'nexus_alloc returned null for u32 buffer');
  new Uint32Array(e.memory.buffer, ptr, values.length).set(values);
  return { ptr, lengthBytes };
}

assert(e.nexus_abi_version() === 1, `ABI version should be 1, got ${e.nexus_abi_version()}`);

// modified z-score: baseline [10,11,12,13,14] -> median 12, MAD 1; candidate 20.
{
  const buf = writeF64([10, 11, 12, 13, 14, 20]);
  const z = e.nexus_modified_zscore(buf.ptr, 6);
  close(z, 0.6745 * 8, 1e-9, 'modified z-score');
  e.nexus_free(buf.ptr, buf.lengthBytes);
}
// Insufficient baseline -> NaN.
{
  const buf = writeF64([1, 2, 3]);
  assert(Number.isNaN(e.nexus_modified_zscore(buf.ptr, 3)), 'len 3 should return NaN');
  e.nexus_free(buf.ptr, buf.lengthBytes);
}
// Zero MAD -> NaN (constant baseline).
{
  const buf = writeF64([5, 5, 5, 5, 9]);
  assert(Number.isNaN(e.nexus_modified_zscore(buf.ptr, 5)), 'zero MAD should return NaN');
  e.nexus_free(buf.ptr, buf.lengthBytes);
}
// Baseline delta: median([12,14]) = 13 vs median([10,10]) = 10 -> +30%.
{
  const buf = writeF64([10, 10, 12, 14]);
  close(e.nexus_baseline_delta_pct(buf.ptr, 4, 2), 30, 1e-9, 'baseline delta pct');
  assert(Number.isNaN(e.nexus_baseline_delta_pct(buf.ptr, 4, 0)), 'split 0 should be NaN');
  e.nexus_free(buf.ptr, buf.lengthBytes);
}
// Rolling anomaly count: 24 alternating baseline points, then one 500 outlier.
{
  const values = [];
  for (let i = 0; i < 12; i += 1) values.push(100, 102);
  values.push(500);
  const buf = writeF64(values);
  const count = e.nexus_anomaly_count(buf.ptr, values.length, 24, 3.5);
  assert(count === 1, `rolling anomaly count should be 1, got ${count}`);
  assert(e.nexus_anomaly_count(buf.ptr, values.length, 7, 3.5) === 0, 'window < 8 must return 0');
  e.nexus_free(buf.ptr, buf.lengthBytes);
}
// Shannon entropy in bits.
{
  const buf = writeU32([1, 1, 1, 1]);
  close(e.nexus_shannon_entropy(buf.ptr, 4), 2, 1e-9, 'uniform entropy');
  e.nexus_free(buf.ptr, buf.lengthBytes);
  const skewed = writeU32([3, 1]);
  const expected = -(0.75 * Math.log2(0.75) + 0.25 * Math.log2(0.25));
  close(e.nexus_shannon_entropy(skewed.ptr, 2), expected, 1e-9, 'skewed entropy');
  e.nexus_free(skewed.ptr, skewed.lengthBytes);
  const zero = writeU32([0, 0, 0]);
  assert(Number.isNaN(e.nexus_shannon_entropy(zero.ptr, 3)), 'all-zero counts should be NaN');
  e.nexus_free(zero.ptr, zero.lengthBytes);
}
// Null/empty pointer validation.
assert(Number.isNaN(e.nexus_modified_zscore(0, 0)), 'empty input should be NaN');
assert(Number.isNaN(e.nexus_modified_zscore(0, 5)), 'null pointer should be NaN');
assert(e.nexus_anomaly_count(0, 5, 24, 3.5) === 0, 'null pointer anomaly count should be 0');

console.log(
  JSON.stringify(
    {
      ok: true,
      wasmBytes: bytes.length,
      abiVersion: e.nexus_abi_version(),
      exports: required,
      checks: [
        'modified_zscore',
        'insufficient_baseline_nan',
        'zero_mad_nan',
        'baseline_delta_pct',
        'anomaly_count',
        'anomaly_count_min_window',
        'shannon_entropy',
        'null_pointer_guards',
      ],
    },
    null,
    2,
  ),
);
