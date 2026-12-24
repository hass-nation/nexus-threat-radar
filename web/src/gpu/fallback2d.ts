// Intentional Canvas2D fallback used when WebGPU is unavailable or a GPU
// pipeline cannot be created. It still renders a black, phosphor-green globe
// with Natural Earth 1:50m coastlines, country borders and graticule, picks
// countries on click with the same polygons as the flat map, and reports
// accurate stats for the fallback backend. It never claims WebGPU and never
// fabricates synthetic benchmark numbers.

import { getBorderRings, getLandRings } from './land';
import { clamp, hash01, RAD2DEG } from './math';
import { pickCountryAt, type LonLat } from '../lib/countryGeometry';
import type {
  BenchmarkResult,
  GlobeCameraView,
  GlobeInput,
  GlobeRenderer,
  GlobeRendererOptions,
  GlobeStats,
} from './public-types';

const TAU = Math.PI * 2;
const DEG2RAD = Math.PI / 180;

interface Star2D {
  x: number;
  y: number;
  size: number;
  phase: number;
  brightness: number;
}

function project(latDeg: number, lonDeg: number, rotation: number, pitch = 0): [number, number, number] {
  const lat = latDeg * DEG2RAD;
  const lon = lonDeg * DEG2RAD + rotation;
  const c = Math.cos(lat);
  const x = c * Math.sin(lon);
  const y = Math.sin(lat);
  const z = c * Math.cos(lon);
  const cp = Math.cos(pitch);
  const sp = Math.sin(pitch);
  return [x, y * cp - z * sp, y * sp + z * cp];
}

function normalizeAngle(rad: number): number {
  let a = (rad + Math.PI) % TAU;
  if (a < 0) a += TAU;
  return a - Math.PI;
}

/**
 * Drop redundant sub-pixel points before Canvas2D stroking. The fallback globe
 * is small, so 0.35–0.45 degree spacing is below one screen pixel while the
 * full 1:50m geometry stays available to the WebGPU renderer.
 */
function decimateRings(rings: LonLat[][], minStepDeg: number): LonLat[][] {
  const out: LonLat[][] = [];
  for (const ring of rings) {
    if (ring.length <= 16) {
      out.push(ring);
      continue;
    }
    const kept: LonLat[] = [ring[0]];
    for (let i = 1; i < ring.length - 1; i++) {
      const [lon, lat] = ring[i];
      const [prevLon, prevLat] = kept[kept.length - 1];
      const dLon = (lon - prevLon) * Math.cos((lat * Math.PI) / 180);
      if (Math.hypot(dLon, lat - prevLat) >= minStepDeg) kept.push(ring[i]);
    }
    kept.push(ring[ring.length - 1]);
    if (kept.length >= 2) out.push(kept);
  }
  return out;
}

/**
 * Invert the fallback orthographic projection. `nx`/`ny` are normalised
 * screen offsets from the globe centre in units of the globe radius, with +y
 * pointing up. Returns geographic degrees or null when the click misses the
 * visible sphere.
 */
export function orthographicToLatLon(
  nx: number,
  ny: number,
  rotationRad: number,
  pitchRad = 0,
): { lat: number; lon: number } | null {
  const r2 = nx * nx + ny * ny;
  if (!Number.isFinite(r2) || r2 > 1) return null;
  const nz = Math.sqrt(1 - r2);
  // Undo the pitch tilt about the x axis, then the yaw rotation.
  const cp = Math.cos(pitchRad);
  const sp = Math.sin(pitchRad);
  const y = ny * cp + nz * sp;
  const z = -ny * sp + nz * cp;
  const lat = Math.asin(clamp(y, -1, 1)) * RAD2DEG;
  let lon = (Math.atan2(nx, z) - rotationRad) * RAD2DEG;
  while (lon > 180) lon -= 360;
  while (lon < -180) lon += 360;
  return { lat, lon };
}

export class FallbackGlobeRenderer implements GlobeRenderer {
  private readonly canvas: HTMLCanvasElement;
  private readonly opts: GlobeRendererOptions;
  private readonly ctx: CanvasRenderingContext2D | null;
  private readonly backend: '2d-fallback' | 'none';
  private readonly reducedMotion: boolean;
  private readonly stars: Star2D[] = [];
  private readonly rings: LonLat[][] = [];
  private readonly borderRings: LonLat[][] = [];
  private readonly previousTouchAction: string;
  private readonly resizeObserver: ResizeObserver | null = null;

  private width = 1;
  private height = 1;
  private dpr = 1;
  private rotation = 0.18;
  private pitch = 0.27;
  private distance = 2.72;
  private autoRotate = true;
  private dragging = false;
  private dragX = 0;
  private dragY = 0;
  private downAt = 0;
  private pointerTravel = 0;
  private lastTs = 0;
  private destroyed = false;
  private raf = 0;
  private statFrameCount = 0;
  private statStart = 0;
  private elapsed = 0;

  constructor(
    canvas: HTMLCanvasElement,
    opts: GlobeRendererOptions,
    backend: '2d-fallback' | 'none',
    reducedMotion: boolean,
  ) {
    this.canvas = canvas;
    this.opts = opts;
    this.reducedMotion = reducedMotion;
    this.previousTouchAction = canvas.style.touchAction;
    let ctx: CanvasRenderingContext2D | null = null;
    if (backend === '2d-fallback') {
      try {
        ctx = canvas.getContext('2d');
      } catch {
        ctx = null;
      }
    }
    this.ctx = ctx;
    this.backend = ctx ? '2d-fallback' : 'none';

    for (let i = 0; i < 260; i++) {
      this.stars.push({
        x: hash01(i * 3 + 1),
        y: hash01(i * 3 + 2),
        size: 0.45 + hash01(i * 3 + 3) * 1.35,
        phase: hash01(i * 7 + 11) * TAU,
        brightness: 0.3 + hash01(i * 5 + 23) * 0.65,
      });
    }
    try {
      this.rings = decimateRings(getLandRings(), 0.35);
      this.borderRings = decimateRings(getBorderRings(), 0.45);
    } catch {
      // Geometry failures are non-fatal for the fallback.
    }

    if (this.ctx) {
      canvas.style.touchAction = 'none';
      canvas.style.cursor = 'grab';
      canvas.addEventListener('pointerdown', this.onPointerDown);
      canvas.addEventListener('pointermove', this.onPointerMove);
      canvas.addEventListener('pointerup', this.onPointerUp);
      canvas.addEventListener('pointercancel', this.onPointerCancel);
      canvas.addEventListener('wheel', this.onWheel, { passive: false });
      if (typeof ResizeObserver !== 'undefined') {
        this.resizeObserver = new ResizeObserver(() => this.resize());
        this.resizeObserver.observe(canvas);
      }
      window.addEventListener('resize', this.onWindowResize);
      this.resize();
      this.lastTs = typeof performance !== 'undefined' ? performance.now() : 0;
      this.statStart = this.lastTs;
      this.raf = requestAnimationFrame(this.frame);
    } else if (this.backend === 'none') {
      opts.onStats?.({
        fps: 0,
        frameMs: 0,
        primitives: 0,
        adapter: 'unavailable',
        backend: 'none',
      });
    }
  }

  get isFallback(): boolean {
    return true;
  }

  update(_input: GlobeInput): void {
    // The lightweight fallback draws only the reference globe, not overlays.
  }

  setSyntheticBenchmark(_active: boolean, _primitives?: number): void {
    // Synthetic visuals are a WebGPU benchmark; the fallback does nothing.
  }

  async runSyntheticBenchmark(_primitives?: number, _durationMs?: number): Promise<BenchmarkResult> {
    throw new Error(`WEBGPU_UNAVAILABLE: synthetic benchmark requires WebGPU (active backend: ${this.backend})`);
  }

  private get zoom(): number {
    // Same visual mapping as the WebGPU orbit camera: closer = larger globe.
    return clamp(2.72 / this.distance, 0.5, 1.4);
  }

  resetView(): void {
    this.rotation = 0.18;
    this.pitch = 0.27;
    this.distance = 2.72;
    this.autoRotate = true;
  }

  focusCountry(_cc: string | null): void {
    // No camera focus in the lightweight fallback.
  }

  /** Same shared camera contract as the WebGPU renderer (radians, distance). */
  getCamera(): GlobeCameraView {
    return { yaw: normalizeAngle(this.rotation), pitch: this.pitch, distance: this.distance };
  }

  /** Restore a shared camera and stop auto-rotation, like the WebGPU camera. */
  setCamera(view: GlobeCameraView): void {
    if (!Number.isFinite(view.yaw) || !Number.isFinite(view.pitch) || !Number.isFinite(view.distance)) return;
    this.autoRotate = false;
    this.rotation = normalizeAngle(view.yaw);
    this.pitch = clamp(view.pitch, -1.22, 1.22);
    this.distance = clamp(view.distance, 2.02, 5.6);
  }

  orbitBy(dxPixels: number, dyPixels: number): void {
    this.autoRotate = false;
    this.rotation = normalizeAngle(this.rotation - dxPixels * 0.006);
    this.pitch = clamp(this.pitch + dyPixels * 0.0046, -1.22, 1.22);
  }

  zoomBy(deltaY: number): void {
    this.distance = clamp(this.distance * Math.exp(deltaY * 0.0011), 2.02, 5.6);
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    if (this.raf) cancelAnimationFrame(this.raf);
    this.resizeObserver?.disconnect();
    const c = this.canvas;
    c.removeEventListener('pointerdown', this.onPointerDown);
    c.removeEventListener('pointermove', this.onPointerMove);
    c.removeEventListener('pointerup', this.onPointerUp);
    c.removeEventListener('pointercancel', this.onPointerCancel);
    c.removeEventListener('wheel', this.onWheel);
    if (typeof window !== 'undefined') window.removeEventListener('resize', this.onWindowResize);
    if (this.ctx) {
      c.style.touchAction = this.previousTouchAction;
      c.style.cursor = '';
    }
  }

  private readonly onWindowResize = (): void => {
    this.resize();
  };

  private readonly onPointerDown = (ev: PointerEvent): void => {
    if (!this.ctx) return;
    if (ev.pointerType === 'mouse' && ev.button !== 0) return;
    this.dragging = true;
    this.autoRotate = false;
    this.dragX = ev.clientX;
    this.dragY = ev.clientY;
    this.downAt = performance.now();
    this.pointerTravel = 0;
    try {
      this.canvas.setPointerCapture(ev.pointerId);
    } catch {
      // Pointer capture can fail if the pointer is already released.
    }
    this.canvas.style.cursor = 'grabbing';
  };

  private readonly onPointerMove = (ev: PointerEvent): void => {
    if (!this.dragging || !this.ctx) return;
    const dx = ev.clientX - this.dragX;
    const dy = ev.clientY - this.dragY;
    this.dragX = ev.clientX;
    this.dragY = ev.clientY;
    this.pointerTravel += Math.hypot(dx, dy);
    if (this.pointerTravel > 3) {
      this.rotation = normalizeAngle(this.rotation - dx * 0.006);
      this.pitch = clamp(this.pitch + dy * 0.0046, -1.22, 1.22);
    }
  };

  /** Geographic point under the pointer, or null when it misses the globe. */
  private pickLatLon(clientX: number, clientY: number): { lat: number; lon: number } | null {
    const rect = this.canvas.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    const radius = Math.min(rect.width, rect.height) * 0.295 * this.zoom;
    if (!(radius > 0)) return null;
    const nx = (clientX - rect.left - rect.width * 0.5) / radius;
    const ny = (rect.height * 0.5 - (clientY - rect.top)) / radius;
    return orthographicToLatLon(nx, ny, this.rotation, this.pitch);
  }

  private readonly onPointerUp = (ev: PointerEvent): void => {
    if (!this.dragging || !this.ctx) return;
    this.dragging = false;
    try {
      this.canvas.releasePointerCapture(ev.pointerId);
    } catch {
      // Ignore release failures.
    }
    this.canvas.style.cursor = 'grab';
    const isClick = this.pointerTravel <= 5 && performance.now() - this.downAt < 700;
    if (!isClick) return;
    const point = this.pickLatLon(ev.clientX, ev.clientY);
    if (!point) {
      this.opts.onSelect?.(null);
      return;
    }
    this.opts.onSelect?.(pickCountryAt(point.lat, point.lon));
  };

  private readonly onPointerCancel = (ev: PointerEvent): void => {
    if (!this.dragging) return;
    this.dragging = false;
    try {
      this.canvas.releasePointerCapture(ev.pointerId);
    } catch {
      // Ignore release failures.
    }
    if (this.ctx) this.canvas.style.cursor = 'grab';
  };

  private readonly onWheel = (ev: WheelEvent): void => {
    if (!this.ctx) return;
    ev.preventDefault();
    this.zoomBy(ev.deltaY);
  };

  private resize(): void {
    if (!this.ctx || this.destroyed) return;
    const parent = this.canvas.parentElement;
    const cssW = this.canvas.clientWidth || parent?.clientWidth || 640;
    const cssH = this.canvas.clientHeight || parent?.clientHeight || 360;
    const dpr = Math.min(typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1, 2);
    const w = Math.max(1, Math.round(cssW * dpr));
    const h = Math.max(1, Math.round(cssH * dpr));
    if (w === this.canvas.width && h === this.canvas.height && this.width > 0) return;
    this.canvas.width = w;
    this.canvas.height = h;
    this.dpr = dpr;
    this.width = cssW;
    this.height = cssH;
  }

  private readonly frame = (now: number): void => {
    if (this.destroyed) return;
    this.raf = requestAnimationFrame(this.frame);
    if (!this.ctx) return;
    if (this.canvas.clientWidth !== this.width || this.canvas.clientHeight !== this.height) {
      this.resize();
    }
    const dt = clamp((now - this.lastTs) / 1000, 0, 0.1);
    this.lastTs = now;
    if (!this.reducedMotion && !this.dragging && this.autoRotate) {
      this.rotation = normalizeAngle(this.rotation + dt * 0.045);
      this.elapsed += dt;
    } else if (this.reducedMotion) {
      this.elapsed += dt;
    }
    this.draw(now);

    this.statFrameCount++;
    const elapsedStats = now - this.statStart;
    if (elapsedStats >= 500) {
      const fps = (this.statFrameCount * 1000) / Math.max(elapsedStats, 1);
      const stats: GlobeStats = {
        fps,
        frameMs: elapsedStats / Math.max(this.statFrameCount, 1),
        primitives: 0,
        adapter: this.backend === '2d-fallback' ? 'Canvas2D fallback' : 'unavailable',
        backend: this.backend,
      };
      this.opts.onStats?.(stats);
      this.statFrameCount = 0;
      this.statStart = now;
    }
  };

  private draw(now: number): void {
    const ctx = this.ctx;
    if (!ctx) return;
    const w = this.width;
    const h = this.height;
    if (w < 2 || h < 2) return;
    const dpr = Math.max(this.canvas.width / Math.max(w, 1), 1);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const cx = w * 0.5;
    const cy = h * 0.5;
    const R = Math.min(w, h) * 0.295 * this.zoom;

    // Deep black background.
    ctx.fillStyle = '#040608';
    ctx.fillRect(0, 0, w, h);
    const bg = ctx.createRadialGradient(cx, cy, R * 0.7, cx, cy, Math.max(w, h) * 0.72);
    bg.addColorStop(0, 'rgba(26, 34, 47, 0.42)');
    bg.addColorStop(0.55, 'rgba(11, 15, 20, 0.25)');
    bg.addColorStop(1, 'rgba(2, 3, 4, 0)');
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, w, h);

    // Stars.
    for (const s of this.stars) {
      const twinkle = 0.72 + 0.28 * Math.sin(now * 0.0008 + s.phase);
      ctx.globalAlpha = clamp(s.brightness * twinkle, 0, 1);
      ctx.fillStyle = s.phase > 5.3 ? '#ffd08a' : '#c2c9d3';
      ctx.beginPath();
      ctx.arc(s.x * w, s.y * h, s.size, 0, TAU);
      ctx.fill();
    }
    ctx.globalAlpha = 1;

    // Atmospheric halo.
    const halo = ctx.createRadialGradient(cx, cy, R * 0.9, cx, cy, R * 1.5);
    halo.addColorStop(0, 'rgba(81, 194, 246, 0.22)');
    halo.addColorStop(0.35, 'rgba(34, 120, 160, 0.10)');
    halo.addColorStop(1, 'rgba(2, 3, 4, 0)');
    ctx.fillStyle = halo;
    ctx.beginPath();
    ctx.arc(cx, cy, R * 1.55, 0, TAU);
    ctx.fill();

    // Globe body.
    const ocean = ctx.createRadialGradient(cx - R * 0.36, cy - R * 0.4, R * 0.08, cx, cy, R);
    ocean.addColorStop(0, '#212b3a');
    ocean.addColorStop(0.45, '#11161e');
    ocean.addColorStop(1, '#050709');
    ctx.fillStyle = ocean;
    ctx.beginPath();
    ctx.arc(cx, cy, R, 0, TAU);
    ctx.fill();

    ctx.save();
    ctx.beginPath();
    ctx.arc(cx, cy, R, 0, TAU);
    ctx.clip();

    const rot = this.rotation;
    const tilt = this.pitch;
    // project() already applies the tilt; y' is the screen-up component.
    const plot = (xrel: number, yUp: number): [number, number] => [cx + xrel * R, cy - yUp * R];

    // Graticule.
    ctx.lineWidth = 0.8;
    ctx.strokeStyle = 'rgba(70, 172, 220, 0.20)';
    for (let lat = -60; lat <= 60; lat += 30) {
      ctx.beginPath();
      let pen = false;
      for (let lon = -180; lon <= 180; lon += 4) {
        const p = project(lat, lon, rot, tilt);
        if (p[2] <= 0.01) {
          pen = false;
          continue;
        }
        const [x, y] = plot(p[0], p[1]);
        if (!pen) {
          ctx.moveTo(x, y);
          pen = true;
        } else {
          ctx.lineTo(x, y);
        }
      }
      ctx.stroke();
    }
    for (let lon = -180; lon < 180; lon += 30) {
      ctx.beginPath();
      let pen = false;
      for (let lat = -86; lat <= 86; lat += 4) {
        const p = project(lat, lon, rot, tilt);
        if (p[2] <= 0.01) {
          pen = false;
          continue;
        }
        const [x, y] = plot(p[0], p[1]);
        if (!pen) {
          ctx.moveTo(x, y);
          pen = true;
        } else {
          ctx.lineTo(x, y);
        }
      }
      ctx.stroke();
    }

    // Natural Earth 1:50m country borders, then coastlines on top.
    ctx.lineWidth = 0.7;
    ctx.strokeStyle = 'rgba(86, 180, 224, 0.42)';
    this.strokeRings(ctx, this.borderRings, rot, cx, cy, R, tilt);
    ctx.lineWidth = 1.25;
    ctx.strokeStyle = 'rgba(138, 214, 249, 0.92)';
    this.strokeRings(ctx, this.rings, rot, cx, cy, R, tilt);

    // Night-side shading overlay (toward lower right).
    const night = ctx.createLinearGradient(cx - R, cy - R, cx + R, cy + R);
    night.addColorStop(0, 'rgba(23, 30, 41, 0.0)');
    night.addColorStop(0.55, 'rgba(0, 8, 8, 0.22)');
    night.addColorStop(1, 'rgba(0, 3, 4, 0.62)');
    ctx.fillStyle = night;
    ctx.fillRect(cx - R, cy - R, R * 2, R * 2);
    ctx.restore();

    // Rim.
    const rim = ctx.createLinearGradient(cx - R, cy - R, cx + R, cy + R);
    rim.addColorStop(0, 'rgba(127, 210, 248, 0.72)');
    rim.addColorStop(0.55, 'rgba(52, 146, 190, 0.30)');
    rim.addColorStop(1, 'rgba(255, 150, 60, 0.34)');
    ctx.strokeStyle = rim;
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.arc(cx, cy, R, 0, TAU);
    ctx.stroke();

    // Subtle sweep line for the terminal feel.
    const sweepY = (this.elapsed * 36) % (h + 80) - 40;
    const sweep = ctx.createLinearGradient(0, sweepY - 24, 0, sweepY + 24);
    sweep.addColorStop(0, 'rgba(127, 210, 248, 0)');
    sweep.addColorStop(0.5, 'rgba(127, 210, 248, 0.045)');
    sweep.addColorStop(1, 'rgba(127, 210, 248, 0)');
    ctx.fillStyle = sweep;
    ctx.fillRect(0, sweepY - 24, w, 48);
  }

  private strokeRings(
    ctx: CanvasRenderingContext2D,
    rings: LonLat[][],
    rot: number,
    cx: number,
    cy: number,
    radius: number,
    tilt = 0,
  ): void {
    for (const ring of rings) {
      ctx.beginPath();
      let pen = false;
      for (const [lon, lat] of ring) {
        const p = project(lat, lon, rot, tilt);
        if (p[2] <= 0.02) {
          pen = false;
          continue;
        }
        const x = cx + p[0] * radius;
        const y = cy - p[1] * radius;
        if (!pen) {
          ctx.moveTo(x, y);
          pen = true;
        } else {
          ctx.lineTo(x, y);
        }
      }
      ctx.stroke();
    }
  }
}

export function createFallbackRenderer(
  canvas: HTMLCanvasElement,
  opts: GlobeRendererOptions,
  _reason: string,
  reducedMotion: boolean,
): GlobeRenderer {
  return new FallbackGlobeRenderer(canvas, opts, '2d-fallback', reducedMotion);
}
