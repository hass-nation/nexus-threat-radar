// Flat world-map view geometry generated from the Natural Earth 1:50m country
// polygons up in `countryGeometry.ts` (public domain, via `world-atlas`).
// Country outlines, graticule, equirectangular projection and view clamping
// are shared by the SVG map and its tests. Country hit-testing lives in
// `countryGeometry.ts` and is re-exported here for existing callers.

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
  /** SVG path in the equirectangular view box. */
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

/** Equirectangular projection into the shared SVG view box. */
export function projectLonLat(lon: number, lat: number): [number, number] {
  const x = ((clamp(lon, -180, 180) + 180) / 360) * MAP_WIDTH;
  const y = ((90 - clamp(lat, -90, 90)) / 180) * MAP_HEIGHT;
  return [x, y];
}

function ringPath(ring: LonLat[]): string {
  let d = '';
  for (let i = 0; i < ring.length; i++) {
    const [x, y] = projectLonLat(ring[i][0], ring[i][1]);
    d += `${i === 0 ? 'M' : 'L'}${x.toFixed(1)} ${y.toFixed(1)}`;
  }
  return d ? `${d}Z` : '';
}

let countriesCache: MapCountry[] | null = null;

/** Build SVG paths for every Natural Earth 1:50m country feature once. */
export function getMapCountries(): MapCountry[] {
  if (countriesCache) return countriesCache;
  const out: MapCountry[] = [];
  for (const item of getCountryFeatures()) {
    const path = item.rings.map(ringPath).filter(Boolean).join(' ');
    if (!path) continue;
    out.push({ id: item.id, name: item.name, cc: item.cc, path, center: item.center });
  }
  countriesCache = out;
  return out;
}

let graticuleCache: MapGraticuleLine[] | null = null;

/** Meridians and parallels every 30 degrees, in the same view box. */
export function getMapGraticule(): MapGraticuleLine[] {
  if (graticuleCache) return graticuleCache;
  const lines: MapGraticuleLine[] = [];
  for (let lon = -180; lon <= 180; lon += 30) {
    const [x] = projectLonLat(lon, 0);
    lines.push({ d: `M${x.toFixed(1)} 0L${x.toFixed(1)} ${MAP_HEIGHT}`, equator: false });
  }
  for (let lat = -60; lat <= 60; lat += 30) {
    const [, y] = projectLonLat(0, lat);
    lines.push({ d: `M0 ${y.toFixed(1)}L${MAP_WIDTH} ${y.toFixed(1)}`, equator: lat === 0 });
  }
  graticuleCache = lines;
  return graticuleCache;
}

/** Shade a country by its live share relative to the largest observed share. */
export function shareFill(value: number | undefined, max: number): string {
  if (value === undefined || !Number.isFinite(value) || value <= 0 || !(max > 0)) {
    return 'rgba(17, 46, 38, 0.82)';
  }
  const t = Math.max(0, Math.min(1, Math.sqrt(value / max)));
  const r = Math.round(28 + (125 - 28) * t);
  const g = Math.round(90 + (255 - 90) * t);
  const b = Math.round(69 + (154 - 69) * t);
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
