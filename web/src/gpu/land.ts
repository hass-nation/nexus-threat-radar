// Coastline, country-border and graticule geometry generated from public-domain
// Natural Earth 1:50m country polygons bundled by `world-atlas`. We decode the
// TopoJSON with topojson-client and densify edges on the unit sphere so lines
// hug the globe instead of cutting through it. Shared arcs are classified with
// topojson-client's mesh filter: an arc used by one country on both sides is a
// coastline, an arc shared by two countries is an internal border.

import { mesh } from 'topojson-client';
import countriesTopo from 'world-atlas/countries-50m.json';
import { splitLonLatLine, type LonLat } from '../lib/countryGeometry';
import {
  clamp,
  dot3,
  latLonToVec3,
  normalize3,
  slerpUnit,
  type Vec3,
} from './math';

export interface LineSegmentData {
  /** 8 floats per segment: ax, ay, az, kind, bx, by, bz, widthPx. */
  data: Float32Array;
  count: number;
  coastCount: number;
  borderCount: number;
  graticuleCount: number;
}

export const LINE_KIND_COAST = 0;
export const LINE_KIND_GRATICULE = 1;
export const LINE_KIND_HEX = 2;
export const LINE_KIND_BORDER = 3;

const COAST_RADIUS = 1.0032;
const BORDER_RADIUS = 1.0024;
const GRATICULE_RADIUS = 1.0012;
const COAST_WIDTH_PX = 1.35;
const BORDER_WIDTH_PX = 0.8;
const GRATICULE_WIDTH_PX = 0.9;

let coastRingsCache: LonLat[][] | null = null;
let borderRingsCache: LonLat[][] | null = null;
let staticSegmentsCache: LineSegmentData | null = null;

interface MeshLike {
  coordinates?: unknown;
}

function meshRings(shared: boolean): LonLat[][] {
  const rings: LonLat[][] = [];
  try {
    const topo = countriesTopo as unknown as { objects: Record<string, unknown> };
    const filter = shared
      ? (a: unknown, b: unknown): boolean => a === b
      : (a: unknown, b: unknown): boolean => a !== b;
    const lines = mesh(topo as never, topo.objects.countries as never, filter as never) as unknown as MeshLike;
    if (!Array.isArray(lines.coordinates)) return rings;
    for (const line of lines.coordinates) {
      // Split at antimeridian jumps so no line crosses the globe as a false
      // chord; the next point starts a fresh polyline.
      rings.push(...splitLonLatLine(line, 2));
    }
  } catch (err) {
    // A geometry failure must never take down the renderer; the graticule is
    // still useful and the caller gets the error through console only.
    console.warn('[nexus/gpu] country geometry unavailable', err);
  }
  return rings;
}

/** Coastline polylines (arcs with the same country on both sides). */
export function getLandRings(): LonLat[][] {
  if (!coastRingsCache) coastRingsCache = meshRings(true);
  return coastRingsCache;
}

/** Internal country-border polylines (arcs shared by two countries). */
export function getBorderRings(): LonLat[][] {
  if (!borderRingsCache) borderRingsCache = meshRings(false);
  return borderRingsCache;
}

class SegmentWriter {
  private values: number[] = [];

  push(a: Vec3, b: Vec3, kind: number, widthPx: number): void {
    this.values.push(a[0], a[1], a[2], kind, b[0], b[1], b[2], widthPx);
  }

  finish(): { data: Float32Array; count: number } {
    return { data: new Float32Array(this.values), count: this.values.length / 8 };
  }
}

/** Push a geodesic-like densified arc between two unit vectors. */
export function pushDensifiedArc(
  writer: SegmentWriter,
  a: Vec3,
  b: Vec3,
  radius: number,
  kind: number,
  widthPx: number,
  maxStepRadians = 0.035,
): number {
  const angle = Math.acos(clamp(dot3(a, b), -1, 1));
  if (angle < 1e-5) return 0;
  const steps = Math.min(24, Math.max(1, Math.ceil(angle / maxStepRadians)));
  let prev: Vec3 = [a[0] * radius, a[1] * radius, a[2] * radius];
  let added = 0;
  for (let i = 1; i <= steps; i++) {
    const u = slerpUnit(a, b, i / steps);
    const next: Vec3 = [u[0] * radius, u[1] * radius, u[2] * radius];
    writer.push(prev, next, kind, widthPx);
    prev = next;
    added++;
  }
  return added;
}

function pushRings(
  writer: SegmentWriter,
  rings: LonLat[][],
  radius: number,
  kind: number,
  widthPx: number,
  maxStepRadians: number,
): number {
  let count = 0;
  for (const ring of rings) {
    for (let i = 0; i + 1 < ring.length; i++) {
      if (Math.abs(ring[i][0] - ring[i + 1][0]) > 180) continue;
      const a = latLonToVec3(ring[i][1], ring[i][0], 1);
      const b = latLonToVec3(ring[i + 1][1], ring[i + 1][0], 1);
      count += pushDensifiedArc(
        writer,
        normalize3(a),
        normalize3(b),
        radius,
        kind,
        widthPx,
        maxStepRadians,
      );
    }
  }
  return count;
}

/**
 * Static coastline, border and graticule segments. Cached because the
 * geometry never changes between telemetry updates.
 */
export function getStaticLineSegments(): LineSegmentData {
  if (staticSegmentsCache) return staticSegmentsCache;
  const writer = new SegmentWriter();
  const coastCount = pushRings(writer, getLandRings(), COAST_RADIUS, LINE_KIND_COAST, COAST_WIDTH_PX, 0.045);
  const borderCount = pushRings(writer, getBorderRings(), BORDER_RADIUS, LINE_KIND_BORDER, BORDER_WIDTH_PX, 0.045);

  let graticuleCount = 0;
  // Meridians every 30 degrees.
  for (let lon = -180; lon < 180; lon += 30) {
    for (let lat = -80; lat < 80; lat += 8) {
      const a = latLonToVec3(lat, lon, 1);
      const b = latLonToVec3(lat + 8, lon, 1);
      graticuleCount += pushDensifiedArc(
        writer,
        normalize3(a),
        normalize3(b),
        GRATICULE_RADIUS,
        LINE_KIND_GRATICULE,
        GRATICULE_WIDTH_PX,
        0.05,
      );
    }
  }
  // Parallels every 30 degrees (including the equator).
  for (let lat = -60; lat <= 60; lat += 30) {
    for (let lon = -180; lon < 180; lon += 6) {
      const a = latLonToVec3(lat, lon, 1);
      const b = latLonToVec3(lat, lon + 6, 1);
      graticuleCount += pushDensifiedArc(
        writer,
        normalize3(a),
        normalize3(b),
        GRATICULE_RADIUS,
        LINE_KIND_GRATICULE,
        GRATICULE_WIDTH_PX,
        0.05,
      );
    }
  }

  const finished = writer.finish();
  staticSegmentsCache = {
    data: finished.data,
    count: finished.count,
    coastCount,
    borderCount,
    graticuleCount,
  };
  return staticSegmentsCache;
}

export { SegmentWriter };
