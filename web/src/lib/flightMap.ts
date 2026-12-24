// Flight board geometry: Mollweide equal-area world projection in the shared
// 1000x500 view box (2:1, like the flat map), Natural Earth 1:50m outlines and
// a graticule for the canvas map. Pure helpers only; drawing lives in
// `FlightsBoard.tsx`.

import { getCountryFeatures, type LonLat } from './countryGeometry';
import { MAP_HEIGHT, MAP_WIDTH } from './worldMap';

const SQRT2 = Math.SQRT2;
const WIDTH_HALF = 2 * SQRT2; // x range is [-2*sqrt(2), 2*sqrt(2)]
const HEIGHT_HALF = SQRT2; // y range is [-sqrt(2), sqrt(2)]

export interface FlightMapLine {
  d: string;
  equator: boolean;
}

export interface FlightMapGeometry {
  land: string[];
  graticule: FlightMapLine[];
}

/**
 * Mollweide projection of [lon, lat] into the shared 1000x500 box.
 * Longitude is linear inside each parallel; parallels are horizontal lines
 * and meridians are ellipses, so the world appears as an ellipse.
 */
export function projectFlightLonLat(lon: number, lat: number): [number, number] {
  const clampedLon = Math.min(180, Math.max(-180, lon));
  const clampedLat = Math.min(90, Math.max(-90, lat));
  const lambda = (clampedLon * Math.PI) / 180;
  const phi = (clampedLat * Math.PI) / 180;
  let theta = phi;
  if (Math.abs(Math.abs(phi) - Math.PI / 2) > 1e-7) {
    for (let i = 0; i < 12; i++) {
      const denominator = 2 + 2 * Math.cos(2 * theta);
      if (Math.abs(denominator) < 1e-12) break;
      const delta = (2 * theta + Math.sin(2 * theta) - Math.PI * Math.sin(phi)) / denominator;
      theta -= delta;
      if (Math.abs(delta) < 1e-10) break;
    }
  }
  const x = ((2 * SQRT2) / Math.PI) * lambda * Math.cos(theta);
  const y = SQRT2 * Math.sin(theta);
  return [(x / (2 * WIDTH_HALF) + 0.5) * MAP_WIDTH, (0.5 - y / (2 * HEIGHT_HALF)) * MAP_HEIGHT];
}

function ringPath(ring: LonLat[]): string {
  let d = '';
  for (let i = 0; i < ring.length; i++) {
    const [x, y] = projectFlightLonLat(ring[i][0], ring[i][1]);
    d += `${i === 0 ? 'M' : 'L'}${x.toFixed(2)} ${y.toFixed(2)}`;
  }
  return d ? `${d}Z` : '';
}

let geometryCache: FlightMapGeometry | null = null;

/** Natural Earth country rings and a 30-degree graticule in Mollweide coords. */
export function getFlightMapGeometry(): FlightMapGeometry {
  if (geometryCache) return geometryCache;
  const land: string[] = [];
  for (const item of getCountryFeatures()) {
    const path = item.rings.map(ringPath).filter(Boolean).join(' ');
    if (path) land.push(path);
  }
  const graticule: FlightMapLine[] = [];
  for (let lon = -180; lon <= 180; lon += 30) {
    let d = '';
    for (let lat = -90; lat <= 90; lat += 1) {
      const [x, y] = projectFlightLonLat(lon, lat);
      d += `${lat === -90 ? 'M' : 'L'}${x.toFixed(1)} ${y.toFixed(1)}`;
    }
    graticule.push({ d, equator: false });
  }
  for (let lat = -60; lat <= 60; lat += 30) {
    let d = '';
    for (let lon = -180; lon <= 180; lon += 2) {
      const [x, y] = projectFlightLonLat(lon, lat);
      d += `${lon === -180 ? 'M' : 'L'}${x.toFixed(1)} ${y.toFixed(1)}`;
    }
    graticule.push({ d, equator: lat === 0 });
  }
  geometryCache = { land, graticule };
  return geometryCache;
}

/** Nearest point within `maxDistance` (same units as the points), or -1. */
export function pickNearestFlight(
  points: readonly { x: number; y: number }[],
  x: number,
  y: number,
  maxDistance: number,
): number {
  let best = -1;
  let bestDist = maxDistance;
  for (let i = 0; i < points.length; i++) {
    const dx = points[i].x - x;
    const dy = points[i].y - y;
    const dist = Math.hypot(dx, dy);
    if (dist < bestDist) {
      bestDist = dist;
      best = i;
    }
  }
  return best;
}
