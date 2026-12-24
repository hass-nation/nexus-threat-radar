// Flat world-map view geometry generated from the Natural Earth 1:50m country
// polygons up in `countryGeometry.ts` (public domain, via `world-atlas`).
// Country outlines, graticule, projections (equirectangular atlas and tilted
// perspective) and view clamping are shared by the SVG map and its tests.
// Country hit-testing lives in `countryGeometry.ts` and is re-exported here
// for existing callers.

import { getCountryFeatures, type LonLat } from './countryGeometry';

export {
  getCountryCenter,
  getCountryName,
  NAME_TO_ALPHA2,
  NUMERIC_TO_ALPHA2,
  pickCountryAt,
} from './countryGeometry';
export type { LonLat } from './countryGeometry';

export const MAP_WIDTH = 1000;
export const MAP_HEIGHT = 500;

export interface MapCountry {
  id: string;
  name: string;
  /** ISO 3166-1 alpha-2 code, or null for features without an ISO code. */
  cc: string | null;
  /** SVG path in the shared map view box for the active projection. */
  path: string;
  /** Representative [lon, lat] point of the largest polygon, or null. */
  center: LonLat | null;
}

export interface MapGraticuleLine {
  d: string;
  equator: boolean;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/** Map projections drawn into the shared SVG view box. */
export type MapProjection = 'atlas' | 'tilt';

/**
 * Perspective tilt of the flat map: the plane is pitched back 45 degrees and
 * seen from a camera 2.6 units away, so the northern edge recedes and the
 * southern edge comes forward. The projection maps straight lines to straight
 * lines, so the Natural Earth rings, graticule and hit-testing work unchanged
 * in the same 1000x500 box.
 */
const TILT_SIN = Math.sin((45 * Math.PI) / 180);
const TILT_COS = Math.cos((45 * Math.PI) / 180);
const TILT_CAMERA = 2.6;
const TILT_X_MAX = 1 / (TILT_CAMERA - TILT_SIN);
const TILT_Y_MIN = -TILT_COS / (TILT_CAMERA + TILT_SIN);
const TILT_Y_MAX = TILT_COS / (TILT_CAMERA - TILT_SIN);
const TILT_MARGIN = 10;
const TILT_SCALE = Math.min(
  (MAP_WIDTH - 2 * TILT_MARGIN) / (2 * TILT_X_MAX),
  (MAP_HEIGHT - 2 * TILT_MARGIN) / (TILT_Y_MAX - TILT_Y_MIN),
);
const TILT_OFFSET_X = MAP_WIDTH / 2;
const TILT_OFFSET_Y = MAP_HEIGHT / 2 - ((TILT_Y_MIN + TILT_Y_MAX) / 2) * TILT_SCALE;

/** Project [lon, lat] into the shared SVG view box for the chosen projection. */
export function projectLonLat(lon: number, lat: number, projection: MapProjection = 'atlas'): [number, number] {
  const clampedLon = clamp(lon, -180, 180);
  const clampedLat = clamp(lat, -90, 90);
  if (projection === 'tilt') {
    const px = (clampedLon + 180) / 180 - 1;
    const pz = (90 - clampedLat) / 90 - 1;
    const denom = TILT_CAMERA - pz * TILT_SIN;
    const x = TILT_OFFSET_X + (px / denom) * TILT_SCALE;
    const y = TILT_OFFSET_Y + ((pz * TILT_COS) / denom) * TILT_SCALE;
    return [x, y];
  }
  const x = ((clampedLon + 180) / 360) * MAP_WIDTH;
  const y = ((90 - clampedLat) / 180) * MAP_HEIGHT;
  return [x, y];
}

function ringPath(ring: LonLat[], projection: MapProjection): string {
  let d = '';
  for (let i = 0; i < ring.length; i++) {
    const [x, y] = projectLonLat(ring[i][0], ring[i][1], projection);
    d += `${i === 0 ? 'M' : 'L'}${x.toFixed(1)} ${y.toFixed(1)}`;
  }
  return d ? `${d}Z` : '';
}

const countriesCache = new Map<MapProjection, MapCountry[]>();

/** Build SVG paths for every Natural Earth 1:50m country feature once per projection. */
export function getMapCountries(projection: MapProjection = 'atlas'): MapCountry[] {
  const cached = countriesCache.get(projection);
  if (cached) return cached;
  const out: MapCountry[] = [];
  for (const item of getCountryFeatures()) {
    const path = item.rings.map((ring) => ringPath(ring, projection)).filter(Boolean).join(' ');
    if (!path) continue;
    out.push({ id: item.id, name: item.name, cc: item.cc, path, center: item.center });
  }
  countriesCache.set(projection, out);
  return out;
}

const graticuleCache = new Map<MapProjection, MapGraticuleLine[]>();

/** Meridians and parallels every 30 degrees, in the same view box. */
export function getMapGraticule(projection: MapProjection = 'atlas'): MapGraticuleLine[] {
  const cached = graticuleCache.get(projection);
  if (cached) return cached;
  const lines: MapGraticuleLine[] = [];
  for (let lon = -180; lon <= 180; lon += 30) {
    const [x1, y1] = projectLonLat(lon, 90, projection);
    const [x2, y2] = projectLonLat(lon, -90, projection);
    lines.push({ d: `M${x1.toFixed(1)} ${y1.toFixed(1)}L${x2.toFixed(1)} ${y2.toFixed(1)}`, equator: false });
  }
  for (let lat = -60; lat <= 60; lat += 30) {
    const [x1, y1] = projectLonLat(-180, lat, projection);
    const [x2, y2] = projectLonLat(180, lat, projection);
    lines.push({ d: `M${x1.toFixed(1)} ${y1.toFixed(1)}L${x2.toFixed(1)} ${y2.toFixed(1)}`, equator: lat === 0 });
  }
  graticuleCache.set(projection, lines);
  return lines;
}

/** Shade a country by its live share relative to the largest observed share. */
export function shareFill(value: number | undefined, max: number): string {
  if (value === undefined || !Number.isFinite(value) || value <= 0 || !(max > 0)) {
    return 'rgba(30, 38, 52, 0.9)';
  }
  // Slate-blue (low share) to sky-400 (largest share).
  const t = Math.max(0, Math.min(1, Math.sqrt(value / max)));
  const r = Math.round(37 + (56 - 37) * t);
  const g = Math.round(70 + (189 - 70) * t);
  const b = Math.round(112 + (248 - 112) * t);
  return `rgba(${r}, ${g}, ${b}, ${(0.6 + 0.38 * t).toFixed(2)})`;
}

export interface MapView {
  x: number;
  y: number;
  w: number;
  h: number;
}

export const MAP_MIN_ZOOM = 1;
export const MAP_MAX_ZOOM = 8;

export function baseMapView(): MapView {
  return { x: 0, y: 0, w: MAP_WIDTH, h: MAP_HEIGHT };
}

/** Keep the full map in frame and the 2:1 aspect ratio. */
export function clampMapView(view: MapView): MapView {
  const minW = MAP_WIDTH / MAP_MAX_ZOOM;
  const w = Math.min(MAP_WIDTH, Math.max(minW, view.w));
  const h = Math.min(MAP_HEIGHT, Math.max(MAP_HEIGHT / MAP_MAX_ZOOM, w / 2));
  const x = Math.min(MAP_WIDTH - w, Math.max(0, view.x));
  const y = Math.min(MAP_HEIGHT - h, Math.max(0, view.y));
  return { x, y, w, h };
}

/** Zoom by a factor (< 1 zooms in) while keeping the anchor point fixed. */
export function zoomMapView(view: MapView, factor: number, anchorX: number, anchorY: number): MapView {
  const current = clampMapView(view);
  const w = Math.min(MAP_WIDTH, Math.max(MAP_WIDTH / MAP_MAX_ZOOM, current.w * factor));
  const h = w / 2;
  const rx = Math.min(1, Math.max(0, (anchorX - current.x) / current.w));
  const ry = Math.min(1, Math.max(0, (anchorY - current.y) / current.h));
  return clampMapView({
    x: anchorX - rx * w,
    y: anchorY - ry * h,
    w,
    h,
  });
}
