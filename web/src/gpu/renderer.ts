/// <reference types="@webgpu/types" />
// WebGPU globe renderer. Every visual primitive is generated in this project
// with custom WGSL shaders; there is no globe/3D library dependency.

import earthWgsl from '../shaders/earth.wgsl?raw';
import flowsWgsl from '../shaders/flows.wgsl?raw';
import hexWgsl from '../shaders/hex.wgsl?raw';
import linesWgsl from '../shaders/lines.wgsl?raw';
import markersWgsl from '../shaders/markers.wgsl?raw';
import starsWgsl from '../shaders/stars.wgsl?raw';
import syntheticWgsl from '../shaders/synthetic.wgsl?raw';
import { OrbitCamera, SUN_DIRECTION, type CameraFrame } from './camera';
import { buildHexOverlay, type HexOverlay } from './hex';
import { getStaticLineSegments, type LineSegmentData } from './land';
import {
  clamp,
  normalize3,
  raySphereIntersect,
  sub3,
  unprojectPoint,
  vec3ToLatLon,
  type Mat4,
  type Vec3,
} from './math';
import { buildFlowInstances, buildMarkerInstances, sanitizeGeo, type SanitizedGeo } from './overlays';
import { getCountryCenter, pickCountryAt } from '../lib/countryGeometry';
import type {
  BenchmarkResult,
  GlobeInput,
  GlobeRenderer,
  GlobeRendererOptions,
  GlobeStats,
} from './public-types';

const FRAME_FLOATS = 28; // 112 bytes
const EARTH_FLOATS = 44; // 176 bytes
const STAR_COUNT = 3400;
export const FLOW_VERTS_PER_ARC = 56 * 6;
const DEFAULT_SYNTHETIC_PRIMITIVES = 100_000;
export const MAX_SYNTHETIC_PRIMITIVES = 500_000;

const ADDITIVE_BLEND: GPUBlendState = {
  color: { srcFactor: 'src-alpha', dstFactor: 'one', operation: 'add' },
  alpha: { srcFactor: 'one', dstFactor: 'one', operation: 'add' },
};

const ALPHA_BLEND: GPUBlendState = {
  color: { srcFactor: 'src-alpha', dstFactor: 'one-minus-src-alpha', operation: 'add' },
  alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' },
};

const HEX_VERTEX_LAYOUT: GPUVertexBufferLayout = {
  arrayStride: 20,
  stepMode: 'vertex',
  attributes: [
    { shaderLocation: 0, offset: 0, format: 'float32x3' },
    { shaderLocation: 1, offset: 12, format: 'float32' },
    { shaderLocation: 2, offset: 16, format: 'float32' },
  ],
};

interface Pipelines {
  earth: GPURenderPipeline;
  stars: GPURenderPipeline;
  lines: GPURenderPipeline;
  hex: GPURenderPipeline;
  flows: GPURenderPipeline;
  markers: GPURenderPipeline;
  synthetic: GPURenderPipeline;
}

interface PipelineSpec {
  label: string;
  module: GPUShaderModule;
  layouts: GPUBindGroupLayout[];
  vertexBuffers?: GPUVertexBufferLayout[];
  blend: GPUBlendState;
  depthWrite: boolean;
  depthCompare: GPUCompareFunction;
}

async function createShaderChecked(device: GPUDevice, label: string, code: string): Promise<GPUShaderModule> {
  const module = device.createShaderModule({ label, code });
  const info = await module.getCompilationInfo();
  const errors = info.messages.filter((m) => m.type === 'error');
  if (errors.length > 0) {
    const text = errors.map((m) => `line ${m.lineNum}:${m.linePos} ${m.message}`).join(' | ');
    throw new Error(`${label} WGSL compilation failed: ${text}`);
  }
  const warnings = info.messages.filter((m) => m.type === 'warning');
  if (warnings.length > 0) {
    console.warn(
      `[nexus/gpu] ${label} WGSL warnings:`,
      warnings.map((m) => `line ${m.lineNum}:${m.linePos} ${m.message}`).join(' | '),
    );
  }
  return module;
}

async function createPipelineChecked(
  device: GPUDevice,
  format: GPUTextureFormat,
  spec: PipelineSpec,
): Promise<GPURenderPipeline> {
  const layout = device.createPipelineLayout({ label: `${spec.label}/layout`, bindGroupLayouts: spec.layouts });
  device.pushErrorScope('validation');
  let pipeline: GPURenderPipeline;
  try {
    pipeline = device.createRenderPipeline({
      label: spec.label,
      layout,
      vertex: {
        module: spec.module,
        entryPoint: 'vs',
        buffers: spec.vertexBuffers ?? [],
      },
      fragment: {
        module: spec.module,
        entryPoint: 'fs',
        targets: [{ format, blend: spec.blend }],
      },
      primitive: { topology: 'triangle-list', cullMode: 'none', frontFace: 'ccw' },
      depthStencil: {
        format: 'depth24plus',
        depthWriteEnabled: spec.depthWrite,
        depthCompare: spec.depthCompare,
      },
    });
  } catch (err) {
    // pop the error scope before rethrowing so it does not leak into later checks.
    await device.popErrorScope().catch(() => null);
    throw err;
  }
  const validationError = await device.popErrorScope();
  if (validationError) throw new Error(`${spec.label} pipeline creation failed: ${validationError.message}`);
  return pipeline;
}

function primitiveCount(value: number, fallback: number): number {
  const n = Math.floor(Number(value));
  if (!Number.isFinite(n)) return fallback;
  return Math.max(1, Math.min(n, MAX_SYNTHETIC_PRIMITIVES));
}

export class WebGpuGlobeRenderer implements GlobeRenderer {
  private readonly canvas: HTMLCanvasElement;
  private readonly context: GPUCanvasContext;
  private readonly device: GPUDevice;
  private readonly format: GPUTextureFormat;
  private readonly adapterLabel: string;
  private readonly opts: GlobeRendererOptions;
  private readonly camera = new OrbitCamera();
  private readonly staticLines: LineSegmentData;
  private readonly frameUniformData = new Float32Array(FRAME_FLOATS);
  private readonly earthUniformData = new Float32Array(EARTH_FLOATS);
  private readonly reducedMotion: boolean;
  private readonly previousTouchAction: string;
  private readonly previousCursor: string;

  private resizeObserver: ResizeObserver | null = null;
  private raf = 0;
  private destroyed = false;
  private ready = false;
  private lost = false;
  private runtimeErrorReported = false;
  private benchmarking = false;
  private lastTs = 0;
  private time = 0;
  private pixelRatio = 1;
  private needResize = true;
  private lastStatAt = 0;
  private readonly frameDeltas: number[] = [];
  private lastInvViewProj: Mat4 | null = null;

  private syntheticPinned = false;
  private syntheticPinnedCount = 0;
  private syntheticCount = 0;

  private frameUniformBuffer!: GPUBuffer;
  private earthUniformBuffer!: GPUBuffer;
  private depthTexture: GPUTexture | null = null;

  private uniformLayout!: GPUBindGroupLayout;
  private storageLayout!: GPUBindGroupLayout;
  private pipelines!: Pipelines;
  private uniformBindGroup!: GPUBindGroup;
  private earthBindGroup!: GPUBindGroup;

  private lineBuffer: GPUBuffer | null = null;
  private lineBindGroup: GPUBindGroup | null = null;
  private lineCount = 0;
  private flowBuffer: GPUBuffer | null = null;
  private flowBindGroup: GPUBindGroup | null = null;
  private flowCount = 0;
  private markerBuffer: GPUBuffer | null = null;
  private markerBindGroup: GPUBindGroup | null = null;
  private markerCount = 0;
  private hexBuffer: GPUBuffer | null = null;
  private hexVertexCount = 0;
  private hexCount = 0;
  private geo: SanitizedGeo[] = [];

  // Pointer state for orbit + click picking.
  private dragging = false;
  private lastPointerX = 0;
  private lastPointerY = 0;
  private downPointerX = 0;
  private downPointerY = 0;
  private downPointerAt = 0;
  private pointerTravel = 0;

  constructor(
    canvas: HTMLCanvasElement,
    context: GPUCanvasContext,
    device: GPUDevice,
    format: GPUTextureFormat,
    adapterLabel: string,
    opts: GlobeRendererOptions,
    reducedMotion: boolean,
  ) {
    this.canvas = canvas;
    this.context = context;
    this.device = device;
    this.format = format;
    this.adapterLabel = adapterLabel;
    this.opts = opts;
    this.reducedMotion = reducedMotion;
    this.camera.reducedMotion = reducedMotion;
    this.previousTouchAction = canvas.style.touchAction;
    this.previousCursor = canvas.style.cursor;
    this.staticLines = getStaticLineSegments();
  }

  async init(): Promise<void> {
    const device = this.device;

    // Compile all WGSL modules and await diagnostics before creating pipelines.
    const [earthMod, starsMod, linesMod, hexMod, flowsMod, markersMod, syntheticMod] = await Promise.all([
      createShaderChecked(device, 'earth.wgsl', earthWgsl),
      createShaderChecked(device, 'stars.wgsl', starsWgsl),
      createShaderChecked(device, 'lines.wgsl', linesWgsl),
      createShaderChecked(device, 'hex.wgsl', hexWgsl),
      createShaderChecked(device, 'flows.wgsl', flowsWgsl),
      createShaderChecked(device, 'markers.wgsl', markersWgsl),
      createShaderChecked(device, 'synthetic.wgsl', syntheticWgsl),
    ]);

    this.uniformLayout = device.createBindGroupLayout({
      label: 'nexus/uniform-layout',
      entries: [
        {
          binding: 0,
          visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT,
          buffer: { type: 'uniform' },
        },
      ],
    });
    this.storageLayout = device.createBindGroupLayout({
      label: 'nexus/storage-layout',
      entries: [
        {
          binding: 0,
          visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT,
          buffer: { type: 'uniform' },
        },
        {
          binding: 1,
          visibility: GPUShaderStage.VERTEX,
          buffer: { type: 'read-only-storage' },
        },
      ],
    });

    const common = { blend: ADDITIVE_BLEND, depthWrite: false } as const;
    const [earth, stars, lines, hex, flows, markers, synthetic] = await Promise.all([
      createPipelineChecked(device, this.format, {
        label: 'nexus/earth',
        module: earthMod,
        layouts: [this.uniformLayout],
        blend: ALPHA_BLEND,
        depthWrite: true,
        depthCompare: 'always',
      }),
      createPipelineChecked(device, this.format, {
        label: 'nexus/stars',
        module: starsMod,
        layouts: [this.uniformLayout],
        ...common,
        depthCompare: 'always',
      }),
      createPipelineChecked(device, this.format, {
        label: 'nexus/lines',
        module: linesMod,
        layouts: [this.storageLayout],
        ...common,
        depthCompare: 'less-equal',
      }),
      createPipelineChecked(device, this.format, {
        label: 'nexus/hex',
        module: hexMod,
        layouts: [this.uniformLayout],
        vertexBuffers: [HEX_VERTEX_LAYOUT],
        ...common,
        depthCompare: 'less-equal',
      }),
      createPipelineChecked(device, this.format, {
        label: 'nexus/flows',
        module: flowsMod,
        layouts: [this.storageLayout],
        ...common,
        depthCompare: 'less-equal',
      }),
      createPipelineChecked(device, this.format, {
        label: 'nexus/markers',
        module: markersMod,
        layouts: [this.storageLayout],
        ...common,
        depthCompare: 'always',
      }),
      createPipelineChecked(device, this.format, {
        label: 'nexus/synthetic',
        module: syntheticMod,
        layouts: [this.uniformLayout],
        ...common,
        depthCompare: 'less-equal',
      }),
    ]);
    this.pipelines = { earth, stars, lines, hex, flows, markers, synthetic };

    this.frameUniformBuffer = device.createBuffer({
      label: 'nexus/frame-uniform',
      size: FRAME_FLOATS * 4,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    this.earthUniformBuffer = device.createBuffer({
      label: 'nexus/earth-uniform',
      size: EARTH_FLOATS * 4,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    this.uniformBindGroup = device.createBindGroup({
      label: 'nexus/frame-bind-group',
      layout: this.uniformLayout,
      entries: [{ binding: 0, resource: { buffer: this.frameUniformBuffer } }],
    });
    this.earthBindGroup = device.createBindGroup({
      label: 'nexus/earth-bind-group',
      layout: this.uniformLayout,
      entries: [{ binding: 0, resource: { buffer: this.earthUniformBuffer } }],
    });

    // Initial line buffer contains coastlines + graticule. Empty storage
    // buffers for flows and markers keep bind groups valid before first update.
    this.setLineData(this.staticLines.data);
    this.setFlowData(new Float32Array(0), 0);
    this.setMarkerData(new Float32Array(0), 0);

    this.attachInput();
    this.canvas.style.touchAction = 'none';
    this.canvas.style.cursor = 'grab';
    if (typeof ResizeObserver !== 'undefined') {
      this.resizeObserver = new ResizeObserver(() => {
        this.needResize = true;
      });
      this.resizeObserver.observe(this.canvas);
    }
    window.addEventListener('resize', this.onWindowResize);
    this.resize();

    device.lost
      .then((info) => {
        if (this.destroyed) return;
        this.lost = true;
        this.opts.onError?.(`WebGPU device lost (${info.reason}): ${info.message || 'no message'}`);
      })
      .catch(() => {
        // device.lost should not reject; ignore defensive rejection.
      });

    this.ready = true;
    this.lastTs = performance.now();
    this.lastStatAt = this.lastTs;
    this.raf = requestAnimationFrame(this.frame);
  }

  update(input: GlobeInput): void {
    if (this.destroyed || !this.ready) return;
    const geoInput = Array.isArray(input?.geo) ? input.geo : [];
    const flowInput = Array.isArray(input?.flows) ? input.flows : [];
    const outageInput = Array.isArray(input?.outages) ? input.outages : [];

    const geo = sanitizeGeo(geoInput);
    const flowBuf = buildFlowInstances(flowInput);
    const markerBuf = buildMarkerInstances(outageInput, geo);
    const hex = buildHexOverlay(geoInput);

    this.geo = geo;

    // Rebuild the line storage buffer: static coastlines + graticule + H3 rims.
    const combined = new Float32Array(this.staticLines.data.length + hex.outlineData.length);
    combined.set(this.staticLines.data, 0);
    combined.set(hex.outlineData, this.staticLines.data.length);
    this.setLineData(combined);
    this.setFlowData(flowBuf.data, flowBuf.count);
    this.setMarkerData(markerBuf.data, markerBuf.count);
    this.setHexData(hex);
  }

  setSyntheticBenchmark(active: boolean, primitives = DEFAULT_SYNTHETIC_PRIMITIVES): void {
    if (this.destroyed) return;
    this.syntheticPinned = Boolean(active);
    this.syntheticPinnedCount = active ? primitiveCount(primitives, DEFAULT_SYNTHETIC_PRIMITIVES) : 0;
    if (!this.benchmarking) this.syntheticCount = this.syntheticPinnedCount;
  }

  async runSyntheticBenchmark(
    primitives = DEFAULT_SYNTHETIC_PRIMITIVES,
    durationMs = 5000,
  ): Promise<BenchmarkResult> {
    if (this.destroyed) throw new Error('RENDERER_DESTROYED: cannot benchmark a destroyed renderer');
    if (this.lost) throw new Error('WEBGPU_DEVICE_LOST: synthetic benchmark cannot run after device loss');
    if (this.benchmarking) throw new Error('BENCHMARK_ALREADY_RUNNING: wait for the current benchmark to finish');
    if (!this.ready || !this.depthTexture) this.resize();

    const count = primitiveCount(primitives, DEFAULT_SYNTHETIC_PRIMITIVES);
    const requestedDuration = clamp(Number.isFinite(Number(durationMs)) ? Number(durationMs) : 5000, 250, 120_000);
    const previousPinned = this.syntheticPinned;
    const previousPinnedCount = this.syntheticPinnedCount;

    this.benchmarking = true;
    this.syntheticCount = count;
    try {
      // Warm up pipelines / clocks without measuring.
      for (let i = 0; i < 36; i++) {
        await this.nextFrame();
        if (this.destroyed) throw new Error('RENDERER_DESTROYED: renderer destroyed during benchmark');
        if (this.lost) throw new Error('WEBGPU_DEVICE_LOST: device lost during benchmark');
      }

      const stamps: number[] = [];
      const first = await this.nextFrame();
      stamps.push(first);
      const start = first;
      while (stamps[stamps.length - 1] - start < requestedDuration) {
        const ts = await this.nextFrame();
        if (this.destroyed) throw new Error('RENDERER_DESTROYED: renderer destroyed during benchmark');
        if (this.lost) throw new Error('WEBGPU_DEVICE_LOST: device lost during benchmark');
        stamps.push(ts);
        // Safety valve for unexpectedly high refresh rates or foreground hangs.
        if (stamps.length > 300_000) break;
      }

      const frames = stamps.length - 1;
      const elapsedMs = stamps[stamps.length - 1] - stamps[0];
      if (frames < 1 || !(elapsedMs > 0)) throw new Error('BENCHMARK_NO_FRAMES: no frames were measured');

      const deltas: number[] = [];
      for (let i = 1; i < stamps.length; i++) deltas.push(stamps[i] - stamps[i - 1]);
      const sorted = [...deltas].sort((a, b) => a - b);
      const p95Index = Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95));
      const p95FrameMs = sorted[p95Index];
      const maxFrameMs = sorted[sorted.length - 1];
      const avgFps = frames / (elapsedMs / 1000);

      return {
        primitives: count,
        frames,
        durationMs: elapsedMs,
        avgFps,
        p95FrameMs,
        maxFrameMs,
        adapter: this.adapterLabel,
        synthetic: true,
        backend: 'webgpu',
      };
    } finally {
      this.benchmarking = false;
      if (!this.destroyed) {
        this.syntheticCount = previousPinned ? previousPinnedCount : 0;
      }
    }
  }

  resetView(): void {
    this.camera.reset();
  }

  focusCountry(cc: string | null): void {
    if (!cc) return;
    const code = cc.toUpperCase();
    const match = this.geo.find((g) => g.cc === code);
    if (match) {
      this.camera.focusLatLon(match.lat, match.lon);
      return;
    }
    // Geo rows only cover countries with live telemetry; focus any other
    // country using the shared Natural Earth 1:50m polygon centre.
    const center = getCountryCenter(code);
    if (center) this.camera.focusLatLon(center.lat, center.lon);
  }

  /** Orbit camera target for shareable view state. */
  getCamera(): { yaw: number; pitch: number; distance: number } {
    return this.camera.getView();
  }

  setCamera(view: { yaw: number; pitch: number; distance: number }): void {
    this.camera.setView(view);
  }

  /** Keyboard orbit (degrees are converted to pixel-equivalent deltas by callers). */
  orbitBy(dxPixels: number, dyPixels: number): void {
    this.camera.orbit(dxPixels, dyPixels);
  }

  zoomBy(deltaY: number): void {
    this.camera.zoom(deltaY);
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.ready = false;
    if (this.raf) cancelAnimationFrame(this.raf);
    this.raf = 0;
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
    this.detachInput();
    window.removeEventListener('resize', this.onWindowResize);
    this.canvas.style.touchAction = this.previousTouchAction;
    this.canvas.style.cursor = this.previousCursor;

    const buffers: Array<GPUBuffer | null> = [
      this.lineBuffer,
      this.flowBuffer,
      this.markerBuffer,
      this.hexBuffer,
      this.frameUniformBuffer,
      this.earthUniformBuffer,
    ];
    for (const b of buffers) {
      try {
        b?.destroy();
      } catch {
        // Ignore double-destroy / lost-device errors during teardown.
      }
    }
    this.lineBuffer = null;
    this.flowBuffer = null;
    this.markerBuffer = null;
    this.hexBuffer = null;
    this.lineBindGroup = null;
    this.flowBindGroup = null;
    this.markerBindGroup = null;
    try {
      this.depthTexture?.destroy();
    } catch {
      // ignore
    }
    this.depthTexture = null;
    try {
      (this.context as GPUCanvasContext & { unconfigure?: () => void }).unconfigure?.();
    } catch {
      // ignore
    }
    try {
      this.device.destroy();
    } catch {
      // ignore
    }
  }

  // ---------------------------------------------------------------------
  // Input handling
  // ---------------------------------------------------------------------

  private attachInput(): void {
    this.canvas.addEventListener('pointerdown', this.onPointerDown);
    this.canvas.addEventListener('pointermove', this.onPointerMove);
    this.canvas.addEventListener('pointerup', this.onPointerUp);
    this.canvas.addEventListener('pointercancel', this.onPointerCancel);
    this.canvas.addEventListener('wheel', this.onWheel, { passive: false });
  }

  private detachInput(): void {
    this.canvas.removeEventListener('pointerdown', this.onPointerDown);
    this.canvas.removeEventListener('pointermove', this.onPointerMove);
    this.canvas.removeEventListener('pointerup', this.onPointerUp);
    this.canvas.removeEventListener('pointercancel', this.onPointerCancel);
    this.canvas.removeEventListener('wheel', this.onWheel);
  }

  private readonly onWindowResize = (): void => {
    this.needResize = true;
  };

  private readonly onPointerDown = (ev: PointerEvent): void => {
    if (ev.button !== 0 && ev.pointerType === 'mouse') return;
    this.dragging = true;
    this.camera.autoRotate = false;
    this.camera.dragging = true;
    this.lastPointerX = ev.clientX;
    this.lastPointerY = ev.clientY;
    this.downPointerX = ev.clientX;
    this.downPointerY = ev.clientY;
    this.downPointerAt = performance.now();
    this.pointerTravel = 0;
    this.canvas.style.cursor = 'grabbing';
    try {
      this.canvas.setPointerCapture(ev.pointerId);
    } catch {
      // Pointer capture is best-effort.
    }
  };

  private readonly onPointerMove = (ev: PointerEvent): void => {
    if (!this.dragging) return;
    const dx = ev.clientX - this.lastPointerX;
    const dy = ev.clientY - this.lastPointerY;
    this.lastPointerX = ev.clientX;
    this.lastPointerY = ev.clientY;
    this.pointerTravel += Math.hypot(dx, dy);
    this.camera.orbit(dx, dy);
  };

  private readonly onPointerUp = (ev: PointerEvent): void => {
    if (!this.dragging) return;
    this.dragging = false;
    this.camera.dragging = false;
    this.canvas.style.cursor = 'grab';
    try {
      this.canvas.releasePointerCapture(ev.pointerId);
    } catch {
      // ignore
    }
    const isClick = this.pointerTravel <= 5 && performance.now() - this.downPointerAt < 700;
    if (isClick) {
      const selected = this.pickCountry(ev.clientX, ev.clientY);
      this.opts.onSelect?.(selected);
    }
  };

  private readonly onPointerCancel = (ev: PointerEvent): void => {
    this.dragging = false;
    this.camera.dragging = false;
    this.canvas.style.cursor = 'grab';
    try {
      this.canvas.releasePointerCapture(ev.pointerId);
    } catch {
      // ignore
    }
  };

  private readonly onWheel = (ev: WheelEvent): void => {
    ev.preventDefault();
    this.camera.zoom(ev.deltaY);
  };

  /**
   * Ray-pick the country under the pointer using the shared Natural Earth
   * 1:50m polygons, so any country is selectable even when no live geo row
   * exists for it. Ocean clicks return null to clear the selection.
   */
  private pickCountry(clientX: number, clientY: number): string | null {
    if (!this.lastInvViewProj) return null;
    const rect = this.canvas.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    const ndcX = ((clientX - rect.left) / rect.width) * 2 - 1;
    const ndcY = 1 - ((clientY - rect.top) / rect.height) * 2;

    const eye = this.camera.eye();
    const far = unprojectPoint(this.lastInvViewProj, ndcX, ndcY, 1);
    const dir = normalize3(sub3(far, eye));
    const t = raySphereIntersect(eye, dir, 1);
    if (t === null) return null;
    const hit: Vec3 = [eye[0] + dir[0] * t, eye[1] + dir[1] * t, eye[2] + dir[2] * t];
    const { lat, lon } = vec3ToLatLon(hit);
    return pickCountryAt(lat, lon);
  }

  // ---------------------------------------------------------------------
  // GPU resources
  // ---------------------------------------------------------------------

  private makeStorageBuffer(data: Float32Array, label: string): GPUBuffer {
    const size = Math.max(32, Math.ceil(Math.max(data.byteLength, 1) / 16) * 16);
    const buffer = this.device.createBuffer({
      label,
      size,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
    });
    if (data.byteLength > 0) {
      this.device.queue.writeBuffer(buffer, 0, data.buffer as ArrayBuffer, data.byteOffset, data.byteLength);
    }
    return buffer;
  }

  private makeStorageBindGroup(buffer: GPUBuffer): GPUBindGroup {
    return this.device.createBindGroup({
      layout: this.storageLayout,
      entries: [
        { binding: 0, resource: { buffer: this.frameUniformBuffer } },
        { binding: 1, resource: { buffer } },
      ],
    });
  }

  private setLineData(data: Float32Array): void {
    const old = this.lineBuffer;
    this.lineBuffer = this.makeStorageBuffer(data, 'nexus/lines');
    this.lineBindGroup = this.makeStorageBindGroup(this.lineBuffer);
    this.lineCount = Math.floor(data.length / 8);
    old?.destroy();
  }

  private setFlowData(data: Float32Array, count: number): void {
    const old = this.flowBuffer;
    this.flowBuffer = this.makeStorageBuffer(data, 'nexus/flows');
    this.flowBindGroup = this.makeStorageBindGroup(this.flowBuffer);
    this.flowCount = count;
    old?.destroy();
  }

  private setMarkerData(data: Float32Array, count: number): void {
    const old = this.markerBuffer;
    this.markerBuffer = this.makeStorageBuffer(data, 'nexus/markers');
    this.markerBindGroup = this.makeStorageBindGroup(this.markerBuffer);
    this.markerCount = count;
    old?.destroy();
  }

  private setHexData(hex: HexOverlay): void {
    const old = this.hexBuffer;
    if (hex.vertexCount === 0 || hex.vertices.byteLength === 0) {
      this.hexBuffer = null;
      this.hexVertexCount = 0;
      this.hexCount = 0;
      old?.destroy();
      return;
    }
    const buffer = this.device.createBuffer({
      label: 'nexus/hex-vertices',
      size: Math.ceil(hex.vertices.byteLength / 4) * 4,
      usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
    });
    this.device.queue.writeBuffer(
      buffer,
      0,
      hex.vertices.buffer as ArrayBuffer,
      hex.vertices.byteOffset,
      hex.vertices.byteLength,
    );
    this.hexBuffer = buffer;
    this.hexVertexCount = hex.vertexCount;
    this.hexCount = hex.hexCount;
    old?.destroy();
  }

  private resize(): void {
    if (this.destroyed) return;
    const parent = this.canvas.parentElement;
    const cssW = this.canvas.clientWidth || parent?.clientWidth || 640;
    const cssH = this.canvas.clientHeight || parent?.clientHeight || 360;
    const dpr = Math.min(typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1, 2);
    const maxDim = this.device.limits.maxTextureDimension2D || 8192;
    const width = Math.max(1, Math.min(Math.round(cssW * dpr), maxDim));
    const height = Math.max(1, Math.min(Math.round(cssH * dpr), maxDim));

    if (this.depthTexture && this.canvas.width === width && this.canvas.height === height) {
      this.camera.aspect = width / height;
      return;
    }
    this.canvas.width = width;
    this.canvas.height = height;
    try {
      this.context.configure({ device: this.device, format: this.format, alphaMode: 'opaque' });
    } catch (err) {
      this.reportRuntimeError(err, 'context.configure');
      return;
    }
    this.depthTexture?.destroy();
    this.depthTexture = this.device.createTexture({
      label: 'nexus/depth',
      size: [width, height, 1],
      format: 'depth24plus',
      usage: GPUTextureUsage.RENDER_ATTACHMENT,
    });
    this.camera.aspect = width / height;
    this.pixelRatio = width / Math.max(cssW, 1);
  }

  private writeUniforms(frame: CameraFrame): void {
    const w = this.canvas.width;
    const h = this.canvas.height;
    const invW = 1 / Math.max(w, 1);
    const invH = 1 / Math.max(h, 1);

    const f = this.frameUniformData;
    f.set(frame.viewProj, 0);
    f[16] = frame.eye[0];
    f[17] = frame.eye[1];
    f[18] = frame.eye[2];
    f[19] = this.time;
    f[20] = SUN_DIRECTION[0];
    f[21] = SUN_DIRECTION[1];
    f[22] = SUN_DIRECTION[2];
    f[23] = this.pixelRatio;
    f[24] = w;
    f[25] = h;
    f[26] = invW;
    f[27] = invH;
    this.device.queue.writeBuffer(this.frameUniformBuffer, 0, f.buffer as ArrayBuffer, f.byteOffset, f.byteLength);

    const e = this.earthUniformData;
    e.set(frame.viewProj, 0);
    e.set(frame.invViewProj, 16);
    e[32] = frame.eye[0];
    e[33] = frame.eye[1];
    e[34] = frame.eye[2];
    e[35] = this.time;
    e[36] = SUN_DIRECTION[0];
    e[37] = SUN_DIRECTION[1];
    e[38] = SUN_DIRECTION[2];
    e[39] = this.pixelRatio;
    e[40] = w;
    e[41] = h;
    e[42] = invW;
    e[43] = invH;
    this.device.queue.writeBuffer(this.earthUniformBuffer, 0, e.buffer as ArrayBuffer, e.byteOffset, e.byteLength);
  }

  // ---------------------------------------------------------------------
  // Frame loop
  // ---------------------------------------------------------------------

  private currentPrimitiveCount(): number {
    if (this.syntheticCount > 0) return this.syntheticCount;
    return this.hexCount + this.flowCount + this.markerCount;
  }

  private emitStats(now: number): void {
    let avgFrameMs = 16.6667;
    if (this.frameDeltas.length > 0) {
      let sum = 0;
      for (const d of this.frameDeltas) sum += d;
      avgFrameMs = sum / this.frameDeltas.length;
    }
    const stats: GlobeStats = {
      fps: 1000 / Math.max(avgFrameMs, 0.001),
      frameMs: avgFrameMs,
      primitives: this.currentPrimitiveCount(),
      adapter: this.adapterLabel,
      backend: 'webgpu',
    };
    this.opts.onStats?.(stats);
    this.lastStatAt = now;
  }

  private reportRuntimeError(err: unknown, where: string): void {
    if (this.runtimeErrorReported) return;
    this.runtimeErrorReported = true;
    const message = err instanceof Error ? err.message : String(err);
    this.opts.onError?.(`WebGPU ${where} failed: ${message}`);
  }

  private readonly frame = (now: number): void => {
    if (this.destroyed) return;
    this.raf = requestAnimationFrame(this.frame);
    if (!this.ready) return;
    if (this.needResize) {
      this.needResize = false;
      this.resize();
    }
    if (this.lost || !this.depthTexture) return;

    const rawDelta = now - this.lastTs;
    this.lastTs = now;
    const dt = clamp(rawDelta / 1000, 0, 0.1);
    this.time += dt;

    this.camera.update(dt);
    const frame = this.camera.frame();
    this.lastInvViewProj = frame.invViewProj;
    this.writeUniforms(frame);

    try {
      this.renderFrame();
    } catch (err) {
      this.reportRuntimeError(err, 'frame encode');
      return;
    }

    if (rawDelta > 0.1 && rawDelta < 1000) {
      this.frameDeltas.push(rawDelta);
      if (this.frameDeltas.length > 45) this.frameDeltas.shift();
    }
    if (now - this.lastStatAt >= 500) this.emitStats(now);
  };

  private renderFrame(): void {
    if (!this.depthTexture) return;
    const colorView = this.context.getCurrentTexture().createView();
    const depthView = this.depthTexture.createView();
    const encoder = this.device.createCommandEncoder({ label: 'nexus/frame' });
    const pass = encoder.beginRenderPass({
      label: 'nexus/main-pass',
      colorAttachments: [
        {
          view: colorView,
          clearValue: { r: 0, g: 0, b: 0, a: 1 },
          loadOp: 'clear',
          storeOp: 'store',
        },
      ],
      depthStencilAttachment: {
        view: depthView,
        depthClearValue: 1,
        depthLoadOp: 'clear',
        depthStoreOp: 'store',
      },
    });

    const syntheticActive = this.syntheticCount > 0;

    // 1. Deep-space stars (no depth writes).
    pass.setPipeline(this.pipelines.stars);
    pass.setBindGroup(0, this.uniformBindGroup);
    pass.draw(6, STAR_COUNT);

    // 2. Earth + atmosphere, writing depth for occluding overlays.
    pass.setPipeline(this.pipelines.earth);
    pass.setBindGroup(0, this.earthBindGroup);
    pass.draw(3);

    // 3. Coastlines + graticule + H3 rims. Storage passes use one bind group
    // at group 0 containing both the frame uniform (binding 0) and the
    // instance storage buffer (binding 1), matching the WGSL declarations.
    if (this.lineCount > 0 && this.lineBindGroup) {
      pass.setPipeline(this.pipelines.lines);
      pass.setBindGroup(0, this.lineBindGroup);
      pass.draw(6, this.lineCount);
    }

    if (!syntheticActive) {
      // 4. H3 density fills.
      if (this.hexBuffer && this.hexVertexCount > 0) {
        pass.setPipeline(this.pipelines.hex);
        pass.setBindGroup(0, this.uniformBindGroup);
        pass.setVertexBuffer(0, this.hexBuffer);
        pass.draw(this.hexVertexCount);
      }
      // 5. Aggregate L7 arcs.
      if (this.flowCount > 0 && this.flowBindGroup) {
        pass.setPipeline(this.pipelines.flows);
        pass.setBindGroup(0, this.flowBindGroup);
        pass.draw(FLOW_VERTS_PER_ARC, this.flowCount);
      }
      // 6. Outage pulse markers (horizon-culled in the vertex shader).
      if (this.markerCount > 0 && this.markerBindGroup) {
        pass.setPipeline(this.pipelines.markers);
        pass.setBindGroup(0, this.markerBindGroup);
        pass.draw(6, this.markerCount);
      }
    } else {
      // Benchmark-only synthetic particle storm; strictly not telemetry.
      pass.setPipeline(this.pipelines.synthetic);
      pass.setBindGroup(0, this.uniformBindGroup);
      pass.draw(6, this.syntheticCount);
    }

    pass.end();
    this.device.queue.submit([encoder.finish()]);
  }

  private nextFrame(): Promise<number> {
    return new Promise((resolve) => {
      if (this.destroyed) {
        resolve(performance.now());
        return;
      }
      requestAnimationFrame((ts) => resolve(ts));
    });
  }
}

export function describeAdapter(adapter: GPUAdapter): string {
  const info = (adapter as GPUAdapter & { info?: GPUAdapterInfo }).info;
  if (info) {
    const parts = [info.vendor, info.architecture, info.device, info.description].filter(
      (v): v is string => typeof v === 'string' && v.length > 0,
    );
    if (parts.length > 0) return parts.join(' ');
  }
  return 'WebGPU adapter';
}
