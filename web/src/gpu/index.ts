// Public entry point for the NEXUS WebGPU globe. The SolidJS shell only needs
// `createGlobeRenderer` and the exported types from this module.

import { createFallbackRenderer } from './fallback2d';
import { describeAdapter, WebGpuGlobeRenderer } from './renderer';
import type { GlobeRenderer, GlobeRendererOptions } from './public-types';

export type {
  BenchmarkResult,
  GlobeInput,
  GlobeRenderer,
  GlobeRendererOptions,
  GlobeStats,
} from './public-types';
export { MAX_SYNTHETIC_PRIMITIVES } from './renderer';

function prefersReducedMotion(): boolean {
  try {
    return typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? window.matchMedia('(prefers-reduced-motion: reduce)').matches
      : false;
  } catch {
    return false;
  }
}

function safeError(opts: GlobeRendererOptions, message: string): void {
  try {
    opts.onError?.(message);
  } catch {
    // A host callback must never prevent renderer creation / fallback.
  }
}

/**
 * Create the WebGPU globe on `canvas`.
 *
 * The promise resolves to a working renderer even when WebGPU is missing:
 * missing navigator.gpu / adapter / device / context / shader errors are
 * reported through `opts.onError` and a Canvas2D fallback is returned when the
 * canvas has not already been claimed by WebGPU. If the canvas cannot provide
 * a 2D context either, a no-op renderer with backend "none" is returned.
 */
export async function createGlobeRenderer(
  canvas: HTMLCanvasElement,
  opts: GlobeRendererOptions = {},
): Promise<GlobeRenderer> {
  const reducedMotion = prefersReducedMotion();

  const hasWebGpu =
    typeof navigator !== 'undefined' &&
    'gpu' in navigator &&
    navigator.gpu !== undefined &&
    typeof navigator.gpu.requestAdapter === 'function';
  if (!hasWebGpu) {
    safeError(opts, 'WebGPU is not available in this browser; using the Canvas2D fallback.');
    return createFallbackRenderer(canvas, opts, 'navigator.gpu unavailable', reducedMotion);
  }

  let device: GPUDevice | null = null;
  try {
    const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
    if (!adapter) throw new Error('No WebGPU adapter was returned by requestAdapter()');
    device = await adapter.requestDevice();
    const context = canvas.getContext('webgpu') as GPUCanvasContext | null;
    if (!context) throw new Error('canvas.getContext("webgpu") returned null');
    const format = navigator.gpu.getPreferredCanvasFormat();
    const renderer = new WebGpuGlobeRenderer(
      canvas,
      context,
      device,
      format,
      describeAdapter(adapter),
      opts,
      reducedMotion,
    );
    await renderer.init();
    return renderer;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    safeError(opts, `WebGPU initialisation failed: ${message}`);
    try {
      device?.destroy();
    } catch {
      // ignore teardown errors on a failed init
    }
    // If the canvas was already bound to a WebGPU context, a 2D context cannot
    // be acquired; createFallbackRenderer then returns a safe "none" renderer.
    return createFallbackRenderer(canvas, opts, message, reducedMotion);
  }
}
