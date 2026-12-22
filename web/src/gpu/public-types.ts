import type { Flow, GeoDensity, Outage } from '../lib/types';

export interface GlobeInput {
  geo: GeoDensity[];
  flows: Flow[];
  outages: Outage[];
}

export interface GlobeStats {
  fps: number;
  frameMs: number;
  primitives: number;
  adapter: string;
  backend: 'webgpu' | '2d-fallback' | 'none';
}

export interface BenchmarkResult {
  primitives: number;
  frames: number;
  durationMs: number;
  avgFps: number;
  p95FrameMs: number;
  maxFrameMs: number;
  adapter: string;
  synthetic: true;
  backend: string;
}

export interface GlobeRendererOptions {
  onStats?: (stats: GlobeStats) => void;
  onError?: (message: string) => void;
  onSelect?: (cc: string | null) => void;
}

export interface GlobeCameraView {
  yaw: number;
  pitch: number;
  distance: number;
}

export interface GlobeRenderer {
  update(input: GlobeInput): void;
  setSyntheticBenchmark(active: boolean, primitives?: number): void;
  runSyntheticBenchmark(primitives?: number, durationMs?: number): Promise<BenchmarkResult>;
  resetView(): void;
  focusCountry(cc: string | null): void;
  /** Orbit camera read/write for shareable view state (WebGPU only). */
  getCamera?(): GlobeCameraView | null;
  setCamera?(view: GlobeCameraView): void;
  /** Keyboard orbit / zoom helpers. */
  orbitBy?(dxPixels: number, dyPixels: number): void;
  zoomBy?(deltaY: number): void;
  destroy(): void;
}
