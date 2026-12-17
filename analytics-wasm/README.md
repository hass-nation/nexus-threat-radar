# analytics-wasm — NEXUS browser analytics engine

A dependency-free Rust `cdylib` compiled to `wasm32-unknown-unknown` and loaded
with `WebAssembly.instantiate` in the SolidJS client. It computes statistics
locally in the browser over rows already returned by the NEXUS gateway. It
performs no I/O, has no clock/randomness, and does not generate or fabricate
telemetry.

Artifact: `pkg/nexus_analytics.wasm` (built from `src/lib.rs`).
Crate: `nexus_analytics` · ABI version: `1` · License: Apache-2.0.

## Build and test

From the repository root on this machine:

```bash
source .tools/nexus-env.sh          # Zig/Rust/flatc/NATS + wasm32 target on PATH
cargo test --manifest-path analytics-wasm/Cargo.toml
bash analytics-wasm/build.sh        # writes analytics-wasm/pkg/nexus_analytics.wasm
node analytics-wasm/verify.mjs      # instantiates the wasm and checks the raw ABI
```

`cargo build --release --target wasm32-unknown-unknown` alone is sufficient;
the build script just copies the artifact to `pkg/`. Release profile uses
`opt-level = "s"`, LTO, one codegen unit, `panic = "abort"` and symbol
stripping.

## Raw C ABI (WebAssembly exports)

`usize` maps to `i32` in wasm32. All buffers are caller-allocated in wasm
linear memory through `nexus_alloc` and released with `nexus_free`. `len` is a
**byte count** for `nexus_alloc`/`nexus_free` and an **element count** for the
analysis functions.

| Export | Signature (Rust) | Returns |
| --- | --- | --- |
| `nexus_abi_version` | `() -> u32` | `1` |
| `nexus_alloc` | `(len_bytes: usize) -> *mut u8` | 8-byte aligned pointer, or `0` on invalid layout/allocation failure |
| `nexus_free` | `(ptr: *mut u8, len_bytes: usize)` | nothing; must use the same byte length as `nexus_alloc` |
| `nexus_modified_zscore` | `(ptr: *const f64, len: usize) -> f64` | modified z-score of `values[len-1]` vs `values[..len-1]`; `NaN` if invalid |
| `nexus_baseline_delta_pct` | `(ptr: *const f64, len: usize, split: usize) -> f64` | percent change between median of `[split..len)` and median of `[..split)`; `NaN` if invalid |
| `nexus_anomaly_count` | `(ptr: *const f64, len: usize, window: usize, threshold: f64) -> u32` | number of points with trailing-baseline `|z| >= threshold` |
| `nexus_shannon_entropy` | `(ptr: *const u32, len: usize) -> f64` | Shannon entropy in bits of counts; `NaN` if empty/all-zero |

Pointer functions validate null pointers, element alignment and length
overflow before reading; they return `NaN` (or `0` for the count) on invalid
input. They cannot validate a non-null pointer that was never allocated, so
the JS caller must only pass buffers obtained from `nexus_alloc` (or a
properly aligned `Float64Array`/`Uint32Array` view into wasm memory).

## Definitions

- **Median**: middle value of the sorted values, or the arithmetic mean of the
  two middle values for an even count. Deterministic sort via `total_cmp`.
- **MAD**: `median(|x_i - median(baseline)|)`.
- **Modified z-score**: `0.6745 * (x - median(baseline)) / MAD(baseline)`.
  - `nexus_modified_zscore`: baseline = all preceding values, candidate =
    final value. Returns `NaN` when `len < 4` (baseline needs at least 3
    values), any input is non-finite, `MAD <= 0`, or the result is non-finite.
    There is deliberately **no mean/MAD fallback** for zero MAD.
  - `nexus_anomaly_count`: for each index `i` from 8 to `len - 1`, baseline =
    `values[max(0, i - window)..i]` (the immediately preceding `window` points,
    clipped at the start of the array). Requires at least 8 baseline points,
    finite values and `MAD > 0`; otherwise that point is skipped. Counts a
    point when `|z| >= threshold` (and `z` is finite). `window < 8` or
    `len <= 8` returns `0`.
- **Baseline delta percent**: `(median(recent) - median(baseline)) /
  median(baseline) * 100`, with baseline = `values[..split]`, recent =
  `values[split..]`. Returns `NaN` for `split == 0`, `split >= len`, empty
  input, non-finite values, a zero baseline median, or a non-finite result.
- **Shannon entropy**: `-Σ p_i * log2(p_i)` in bits with `p_i = count_i /
  Σ counts`; zero bins are ignored. Returns `NaN` for an empty array or a zero
  total. A single non-zero bin returns `0.0`.

Example: `values = [10, 11, 12, 13, 14, 20]` has baseline median `12`, MAD
`1`, modified z-score `0.6745 * 8 = 5.396`.

## Calling from JavaScript / WebAssembly

```js
const { instance } = await WebAssembly.instantiateStreaming(
  fetch('/wasm/nexus_analytics.wasm'),
  {},
);
const wasm = instance.exports;

function modifiedZ(values) {
  const bytes = values.length * 8;
  const ptr = wasm.nexus_alloc(bytes) >>> 0;
  if (ptr === 0) throw new Error('wasm allocation failed');
  try {
    // Always create the view AFTER nexus_alloc; memory growth detaches views.
    new Float64Array(wasm.memory.buffer, ptr, values.length).set(values);
    return wasm.nexus_modified_zscore(ptr, values.length);
  } finally {
    wasm.nexus_free(ptr, bytes);
  }
}
```

Memory notes:

- Wasm memory is not shared with JavaScript. Copy inputs into `wasm.memory.buffer`
  via a `Float64Array`/`Uint32Array` view at the offset returned by
  `nexus_alloc`. Read scalar results directly as JS numbers.
- Any exported analysis function may allocate internal scratch buffers
  (`Vec` for median sorting), which can grow wasm memory and **detach existing
  typed-array views**. Allocate/write inputs immediately before the call, and
  re-create any view of `wasm.memory.buffer` after a call. Do not cache a view
  across calls.
- `nexus_alloc` always requests at least one byte and aligns to 8 bytes, so a
  zero-element buffer can still be allocated and freed safely.
- The module imports nothing (`WebAssembly.instantiate(bytes, {})` works) and
  exports `memory` plus the functions above.
- `panic = "abort"`: invalid calls should not panic (all inputs are validated);
  an out-of-memory trap is not recoverable inside wasm.

## Layout

```
analytics-wasm/
  Cargo.toml
  Cargo.lock
  src/lib.rs          implementations, raw ABI exports, unit tests
  build.sh            release wasm build + copy to pkg/
  verify.mjs          Node ABI smoke test
  pkg/nexus_analytics.wasm
```
