# NEXUS WebGPU globe renderer

Custom WebGPU + WGSL 3D Earth built from scratch for NEXUS. There is no
three.js / globe.gl / prebuilt globe library in this module. Only pure WebGPU,
handwritten WGSL, `world-atlas` + `topojson-client` (public-domain Natural
Earth 1:50m country polygons) and `h3-js` (H3 cell boundaries) are used.

## Public API (`index.ts`)

```ts
const globe = await createGlobeRenderer(canvas, { onStats, onError, onSelect });
globe.update({ geo, flows, outages });      // real gateway aggregates
globe.setSyntheticBenchmark(false);          // benchmark overlay off by default
const result = await globe.runSyntheticBenchmark(100_000, 5000);
globe.focusCountry('US');                    // optional
globe.resetView();
globe.destroy();
```

- `update(input)` accepts the latest real `GeoDensity[]`, `Flow[]` and
  `Outage[]` arrays from the gateway overview. Invalid rows are skipped; no
  live data is ever invented.
- `createGlobeRenderer` never rejects for a missing GPU. When WebGPU is not
  available (or fails before claiming the canvas), it reports through
  `onError` and returns a Canvas2D fallback that still draws an intentional
  black/phosphor globe with coastlines. If the canvas is already bound to a
  WebGPU context, a no-op `"none"` renderer is returned instead.
- Synthetic benchmark mode is opt-in and **not telemetry**. It is the only
  place this module generates visual primitives without source data.

## Module layout

| File | Responsibility |
| --- | --- |
| `math.ts` | Vec3/Mat4 helpers, WebGPU perspective, look-at, inverse, ray–sphere, lat/lon conversions, slerp |
| `camera.ts` | Handwritten orbit camera (drag, wheel zoom, easing, auto-rotate, focus, reduced-motion) |
| `land.ts` | TopoJSON mesh decode, geodesic densification, coastline + country border + graticule segment builder |
| `hex.ts` | H3 overlay: aggregates `geo` per country, builds H3 fan vertices + outline segments |
| `overlays.ts` | Sanitises geo rows, builds flow arc instances and outage marker instances |
| `renderer.ts` | WebGPU device resources, pipelines, bind groups, uniform packing, passes, picking, stats, benchmark |
| `fallback2d.ts` | Canvas2D fallback globe (and no-op `"none"` renderer) |
| `public-types.ts` | Shared TypeScript contract (re-exported by `index.ts`) |
| `env.d.ts` | WebGPU / `*.wgsl?raw` / world-atlas JSON type declarations |

Shaders live in `web/src/shaders/` and are imported with Vite `?raw`.

## Render passes and WGSL

One render pass per frame, in this order:

1. **`stars.wgsl`** — procedural deep-space dust, 3 400 screen-space billboard
   instances generated from a deterministic hash; no vertex buffer. Additive,
   depth test always, no depth write.
2. **`earth.wgsl`** — full-screen triangle reconstructing a camera ray.
   Ray–sphere intersection against radius 1; stylised single-scattering
   atmosphere integrated along 10 view samples with 3-step secondary sun
   transmittance (Rayleigh/Mie densities, phase functions, planet shadow);
   analytic limb halo; dark teal ocean with procedural fbm detail, cool rim
   ambient, specular glint, amber terminator. Writes `frag_depth` for the
   planet disk (so overlays are occluded on the far side) and depth 1.0 for
   halo-only pixels. Alpha-blended over the stars.
3. **`lines.wgsl`** — thick screen-space line quads expanded in the vertex
   shader from a storage buffer (`a = xyz + kind`, `b = xyz + widthPx`).
   Coastlines (`kind 0`, green), 30° graticule (`kind 1`, dim teal) and H3 rims
   (`kind 2`, amber). Depth-tested `less-equal`, additive, no depth write.
4. **`hex.wgsl`** — real H3 cells at resolution 3 (or r2/r4 if r3 is absent).
   Builds a triangle fan from the cell centre to each `cellToBoundary` vertex;
   vertex layout is `pos vec3f, density f32, edge f32` (stride 20). The
   fragment ramps phosphor green → amber → crimson by density and softens
   toward the rim. Requires a depth test, additive blending.
5. **`flows.wgsl`** — instanced L7 aggregate arcs. Each instance is a lifted
   quadratic Bezier arc between origin and target country label points, drawn
   as 56 thick ribbon segments (336 vertices). The fragment animates packets
   from origin → target; colour and brightness scale with the aggregate share.
   Depth-tested, additive.
6. **`markers.wgsl`** — outage annotation pulses at the Natural Earth label
   point of each listed country (only countries present in the latest `geo`
   rows). The vertex shader culls markers beyond the visible horizon; rings
   pulse amber (ended/other) or crimson (no end date). Depth always, additive.
7. **`synthetic.wgsl`** — only while a synthetic benchmark is active. See
   below.

While synthetic mode is active the real overlay passes (hex, flows, markers)
are skipped so the measurement is isolated; Earth, coastlines and stars remain
as the backdrop.

## Uniform layouts

Frame uniforms (`112` bytes, shared by every pass except Earth):

| Offset | Field |
| --- | --- |
| 0 | `viewProj: mat4x4f` |
| 64 | `cameraPos: vec4f` (`xyz` eye, `w` time seconds) |
| 80 | `sunDir: vec4f` (`xyz` direction to sun, `w` device pixel ratio) |
| 96 | `viewport: vec4f` (`xy` physical pixels, `zw` 1 / pixels) |

Earth uniforms (`176` bytes) repeat `viewProj`, add `invViewProj: mat4x4f`,
`cameraPos`, `sunDir`, `viewport`. Projection is right-handed with WebGPU
depth `[0, 1]`; matrices are column-major. `sunDir` is a fixed stylised light
direction (`normalize(0.52, 0.34, 0.78)`), not live solar ephemeris.

## Geographic mapping and truthfulness

- World coordinates: `x = cos(lat)·sin(lon)`, `y = sin(lat)`,
  `z = cos(lat)·cos(lon)`, Earth radius 1. Unit sphere.
- Coastlines and borders: `world-atlas/countries-50m.json` →
  `topojson-client.mesh()`. Arcs with the same country on both sides are
  coastlines at radius 1.0032 (1.35 px, kind 0); arcs shared by two countries
  are internal borders at radius 1.0024 (0.8 px, kind 3). Each edge is slerped
  into ≤ ~2.5° steps. Graticule lines every 30° use radius 1.0012 (kind 1).
- H3 overlay: `geo` rows are aggregate country shares (%). For each country the
  renderer keeps the **maximum** share across L3/L7 and origin/target, then
  normalises by the snapshot maximum (with a small floor from the absolute
  percentage capped at 25%). This is a visual density index, **not** finer
  geolocation. Cell boundaries come from the H3 index the Rust processor
  computed for the Natural Earth label point. H3 resolution preference is
  `h3_r3`, then `h3_r2`, then `h3_r4`.
- Flow arcs: only the genuine origin→target pairs in the `flows` array are
  drawn, using the label-point coordinates the processor attached. Arc values
  are percentages, not attack counts or packet traces.
- Outage markers: only countries referenced by `outages[].locations` that also
  exist in current `geo` data get a marker. No coordinates means no marker.
- Picking: click rays are intersected with the unit sphere, converted to
  latitude/longitude and tested against the Natural Earth 1:50m country
  polygons in `src/lib/countryGeometry.ts` (`pickCountryAt`). Any country is
  selectable, not only countries with a live `geo` row; tiny islands snap to
  the nearest country centre within 1.6°. Ocean or space calls
  `onSelect(null)`.

## Primitive accounting and stats

`onStats` fires at most every 500 ms with rolling FPS / frame time, adapter
description and backend (`"webgpu"`, `"2d-fallback"` or `"none"`).

- `primitives` in normal mode = **H3 hex cells + flow arcs + outage markers**
  (overlay instances; coastline/graticule segments and background stars are
  not counted).
- `primitives` in synthetic mode = exactly the synthetic instance count that
  is submitted to `draw(6, count)`. A synthetic benchmark of 100 000 submits
  one instanced draw of 100 000 billboard primitives (600 000 vertices).
- Constants: star instances `3400`; flow ribbon `56 × 6 = 336` vertices per
  arc; flow/line segment storage structs are 32 bytes; synthetic instances
  `1..500000`.

## Synthetic benchmark semantics

`runSyntheticBenchmark(primitives = 100000, durationMs = 5000)`:

1. Requires a live WebGPU backend; otherwise it throws
   `WEBGPU_UNAVAILABLE` / `WEBGPU_DEVICE_LOST` and never fabricates numbers.
2. Enables the synthetic particle pass with exactly `primitives` instances
   (clamped to `1..500000`).
3. Warms up for 36 frames.
4. Measures consecutive `requestAnimationFrame` timestamps for at least
   `durationMs`; `durationMs` in the result is the actual elapsed measurement
   window. It computes `frames`, `avgFps = frames / elapsedSeconds`,
   `p95FrameMs` (nearest-rank over frame deltas), `maxFrameMs`, adapter and
   `synthetic: true`.
5. Restores the previous pinned synthetic state in `finally` (if
   `setSyntheticBenchmark(true)` was called separately, it stays pinned).
6. Throws `BENCHMARK_ALREADY_RUNNING` if called concurrently.

The benchmark result is only a measurement of this GPU, browser build and
canvas size at the time of the run. It is not a claim about live telemetry
throughput. Its synthetic visuals are not written to ClickHouse, NATS or any
API; the host UI must show the synthetic banner for the whole duration.

`setSyntheticBenchmark(true, count)` pins the particle storm for visual
inspection/demo. `setSyntheticBenchmark(false)` removes it.

## Fallback behaviour

- `navigator.gpu` absent, `requestAdapter()` null, device/context creation
  failure or shader/pipeline validation failure → error via `onError`, then a
  Canvas2D fallback (black background, phosphor stars, orthographic globe with
  1:50m coastlines + country borders + graticule, drag-rotate, wheel-zoom,
  click picking through the same `pickCountryAt` polygons). It reports backend
  `"2d-fallback"` and 0 overlay primitives. `runSyntheticBenchmark` throws.
- If `getContext('2d')` also returns null (canvas already bound to WebGPU), a
  no-op renderer reports backend `"none"`.
- `device.lost` reports once through `onError`, stops drawing and causes
  benchmark calls to reject. `destroy()` cancels rAF, disconnects observers,
  removes listeners, destroys owned buffers/textures/device and restores canvas
  styles.

## Interaction and accessibility

- Drag: orbit (yaw/pitch, pitch clamped ±70°). Wheel: zoom 2.02–5.6 Earth radii.
- Click (pointer travel ≤ 5 px): country picking via `onSelect` on both the
  WebGPU and Canvas2D backends.
- `focusCountry(cc)` eases camera yaw/pitch/distance toward that country's
  label point when it is in the current `geo` rows, otherwise toward its
  Natural Earth 1:50m polygon centre. `resetView()` returns to the default
  Atlantic-centred view.
- `prefers-reduced-motion: reduce` disables auto-rotation and freezes the
  synthetic benchmark clock cadence in the Canvas2D fallback; explicit pointer
  interaction and explicit benchmark runs remain available.

## Known limits

- Earth's landmass is conveyed by glowing coastlines over a dark ocean, not a
  textured satellite map. This is deliberate for the terminal identity and
  keeps the globe legible under telemetry overlays.
- The Earth shader's scattering colour is art-directed (phosphor teal/green);
  it is not a calibrated radiative-transfer simulation.
- WebGPU visual output and benchmark numbers depend on the browser and GPU.
  This module was authored against the contract; final on-GPU visual/benchmark
  verification is performed by the integration owner on real hardware.
- `@webgpu/types`, `world-atlas`, `topojson-client`, `h3-js` and `vitest` are
  supplied by the Web Shell's package manifest; nothing here installs or
  changes dependencies.
