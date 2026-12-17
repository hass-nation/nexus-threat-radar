// Coastline and graticule geometry generated from public-domain Natural Earth
// land polygons bundled by the `world-atlas` npm package. We decode TopoJSON
// with topojson-client and densify edges on the unit sphere so coastline
// line segments hug the globe instead of cutting through it.

import { feature } from 'topojson-client';
import landTopo from 'world-atlas/land-110m.json';
import {
  clamp,
  dot3,
  latLonToVec3,
  normalize3,
  slerpUnit,
  type Vec3,
} from './math';

export type LonLat = [number, number];

export interface LineSegmentData {
  /** 8 floats per segment: ax, ay, az, kind, bx, by, bz, widthPx. */
  data: Float32Array;
  count: number;
  coastCount: number;
  graticuleCount: number;
}

export const LINE_KIND_COAST = 0;
export const LINE_KIND_GRATICULE = 1;
export const LINE_KIND_HEX = 2;

const COAST_RADIUS = 1.0032;
const GRATICULE_RADIUS = 1.0012;
const COAST_WIDTH_PX = 1.5;
const GRATICULE_WIDTH_PX = 0.9;

let landRingsCache: LonLat[][] | null = null;
let staticSegmentsCache: LineSegmentData | null = null;

/** Extract every polygon ring from the land-110m TopoJSON as [lon, lat] pairs. */
export function getLandRings(): LonLat[][] {
  if (landRingsCache) return landRingsCache;
  const rings: LonLat[][] = [];
  try {
    const topo = landTopo as unknown as { objects: Record<string, unknown> };
    const land = feature(topo as never, topo.objects.land as never) as unknown as {
      type: string;
      geometry?: GeometryLike;
      features?: Array<{ geometry?: GeometryLike }>;
    };
    const geometries: GeometryLike[] = [];
    if (land.type === 'FeatureCollection' && Array.isArray(land.features)) {
      for (const f of land.features) if (f.geometry) geometries.push(f.geometry);
    } else if (land.geometry) {
      geometries.push(land.geometry);
    } else {
      geometries.push(land as unknown as GeometryLike);
    }
    for (const geometry of geometries) collectRings(geometry, rings);
  } catch (err) {
    // A geometry failure must never take down the renderer; the graticule is
    // still useful and the caller gets the error through console only.
    console.warn('[nexus/gpu] coastline geometry unavailable', err);
  }
  landRingsCache = rings;
  return rings;
}

interface GeometryLike {
  type?: string;
  coordinates?: unknown;
  geometries?: GeometryLike[];
}

function collectRings(geometry: GeometryLike, out: LonLat[][]): void {
  switch (geometry.type) {
    case 'Polygon':
      if (Array.isArray(geometry.coordinates)) {
        for (const ring of geometry.coordinates as unknown[]) {
          if (Array.isArray(ring)) out.push(toLonLatRing(ring));
        }
      }
      break;
    case 'MultiPolygon':
      if (Array.isArray(geometry.coordinates)) {
        for (const polygon of geometry.coordinates as unknown[]) {
          if (!Array.isArray(polygon)) continue;
          for (const ring of polygon as unknown[]) {
            if (Array.isArray(ring)) out.push(toLonLatRing(ring));
          }
        }
      }
      break;
    case 'GeometryCollection':
      if (Array.isArray(geometry.geometries)) {
        for (const child of geometry.geometries) collectRings(child, out);
      }
      break;
    default:
      break;
  }
}

function toLonLatRing(raw: unknown[]): LonLat[] {
  const ring: LonLat[] = [];
  for (const point of raw) {
    if (!Array.isArray(point) || point.length < 2) continue;
    const lon = Number(point[0]);
    const lat = Number(point[1]);
    if (!Number.isFinite(lon) || !Number.isFinite(lat)) continue;
    if (lat < -90 || lat > 90 || lon < -180 || lon > 180) continue;
    ring.push([lon, lat]);
  }
  return ring;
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

/**
 * Static coastline + graticule segments. Cached because the geometry never
 * changes between telemetry updates.
 */
export function getStaticLineSegments(): LineSegmentData {
  if (staticSegmentsCache) return staticSegmentsCache;
  const writer = new SegmentWriter();
  let coastCount = 0;

  for (const ring of getLandRings()) {
    for (let i = 0; i + 1 < ring.length; i++) {
      const a = latLonToVec3(ring[i][1], ring[i][0], 1);
      const b = latLonToVec3(ring[i + 1][1], ring[i + 1][0], 1);
      // Skip antimeridian jumps that occur in a few source polygons.
      if (Math.abs(ring[i][0] - ring[i + 1][0]) > 180) continue;
      coastCount += pushDensifiedArc(
        writer,
        normalize3(a),
        normalize3(b),
        COAST_RADIUS,
        LINE_KIND_COAST,
        COAST_WIDTH_PX,
        0.045,
      );
    }
  }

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
    graticuleCount,
  };
  return staticSegmentsCache;
}

export { SegmentWriter };
