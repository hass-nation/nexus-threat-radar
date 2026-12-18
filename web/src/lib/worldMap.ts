// Flat world-map geometry generated from the Natural Earth 1:110m country
// polygons bundled by the `world-atlas` npm package (public domain). Country
// borders, graticule and the equirectangular projection are shared by the
// SVG map component and its tests. This module never invents data values.

import { feature } from 'topojson-client';
import countriesTopo from 'world-atlas/countries-110m.json';

export const MAP_WIDTH = 1000;
export const MAP_HEIGHT = 500;

export interface MapCountry {
  id: string;
  name: string;
  /** ISO 3166-1 alpha-2 code, or null for features without an ISO code. */
  cc: string | null;
  /** SVG path in the equirectangular view box. */
  path: string;
}

export interface MapGraticuleLine {
  d: string;
  equator: boolean;
}

/** ISO 3166-1 numeric ids used by world-atlas, mapped to alpha-2 codes. */
export const NUMERIC_TO_ALPHA2: Record<string, string> = {
  '004': 'AF', '008': 'AL', '010': 'AQ', '012': 'DZ', '024': 'AO', '031': 'AZ',
  '032': 'AR', '036': 'AU', '040': 'AT', '044': 'BS', '050': 'BD', '051': 'AM',
  '056': 'BE', '064': 'BT', '068': 'BO', '070': 'BA', '072': 'BW', '076': 'BR',
  '084': 'BZ', '090': 'SB', '096': 'BN', '100': 'BG', '104': 'MM', '108': 'BI',
  '112': 'BY', '116': 'KH', '120': 'CM', '124': 'CA', '140': 'CF', '144': 'LK',
  '148': 'TD', '152': 'CL', '156': 'CN', '158': 'TW', '170': 'CO', '178': 'CG',
  '180': 'CD', '188': 'CR', '191': 'HR', '192': 'CU', '196': 'CY', '203': 'CZ',
  '204': 'BJ', '208': 'DK', '214': 'DO', '218': 'EC', '222': 'SV', '226': 'GQ',
  '231': 'ET', '232': 'ER', '233': 'EE', '238': 'FK', '242': 'FJ', '246': 'FI',
  '250': 'FR', '260': 'TF', '262': 'DJ', '266': 'GA', '268': 'GE', '270': 'GM',
  '275': 'PS', '276': 'DE', '288': 'GH', '300': 'GR', '304': 'GL', '320': 'GT',
  '324': 'GN', '328': 'GY', '332': 'HT', '340': 'HN', '348': 'HU', '352': 'IS',
  '356': 'IN', '360': 'ID', '364': 'IR', '368': 'IQ', '372': 'IE', '376': 'IL',
  '380': 'IT', '384': 'CI', '388': 'JM', '392': 'JP', '398': 'KZ', '400': 'JO',
  '404': 'KE', '408': 'KP', '410': 'KR', '414': 'KW', '417': 'KG', '418': 'LA',
  '422': 'LB', '426': 'LS', '428': 'LV', '430': 'LR', '434': 'LY', '440': 'LT',
  '442': 'LU', '450': 'MG', '454': 'MW', '458': 'MY', '466': 'ML', '478': 'MR',
  '484': 'MX', '496': 'MN', '498': 'MD', '499': 'ME', '504': 'MA', '508': 'MZ',
  '512': 'OM', '516': 'NA', '524': 'NP', '528': 'NL', '540': 'NC', '548': 'VU',
  '554': 'NZ', '558': 'NI', '562': 'NE', '566': 'NG', '578': 'NO', '586': 'PK',
  '591': 'PA', '598': 'PG', '600': 'PY', '604': 'PE', '608': 'PH', '616': 'PL',
  '620': 'PT', '624': 'GW', '626': 'TL', '630': 'PR', '634': 'QA', '642': 'RO',
  '643': 'RU', '646': 'RW', '682': 'SA', '686': 'SN', '688': 'RS', '694': 'SL',
  '703': 'SK', '704': 'VN', '705': 'SI', '706': 'SO', '710': 'ZA', '716': 'ZW',
  '724': 'ES', '728': 'SS', '729': 'SD', '732': 'EH', '740': 'SR', '748': 'SZ',
  '752': 'SE', '756': 'CH', '760': 'SY', '762': 'TJ', '764': 'TH', '768': 'TG',
  '780': 'TT', '784': 'AE', '788': 'TN', '792': 'TR', '795': 'TM', '800': 'UG',
  '804': 'UA', '807': 'MK', '818': 'EG', '826': 'GB', '834': 'TZ', '840': 'US',
  '854': 'BF', '858': 'UY', '860': 'UZ', '862': 'VE', '887': 'YE', '894': 'ZM',
};

/** Name-based codes for world-atlas features that have no numeric id. */
export const NAME_TO_ALPHA2: Record<string, string> = {
  Kosovo: 'XK',
};

interface GeometryLike {
  type?: string;
  coordinates?: unknown;
  geometries?: GeometryLike[];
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

function ringPath(ring: unknown): string {
  if (!Array.isArray(ring)) return '';
  let d = '';
  let prevLon: number | null = null;
  let pen = false;
  for (const point of ring) {
    if (!Array.isArray(point) || point.length < 2) continue;
    const lon = Number(point[0]);
    const lat = Number(point[1]);
    if (!Number.isFinite(lon) || !Number.isFinite(lat)) continue;
    if (lat < -90 || lat > 90 || lon < -180 || lon > 180) continue;
    const [x, y] = projectLonLat(lon, lat);
    // A jump across the antimeridian starts a new subpath instead of a long
    // horizontal line across the whole map.
    if (prevLon !== null && Math.abs(lon - prevLon) > 180) pen = false;
    d += `${pen ? 'L' : 'M'}${x.toFixed(1)} ${y.toFixed(1)}`;
    pen = true;
    prevLon = lon;
  }
  return d ? `${d}Z` : '';
}

function polygonPath(rings: unknown): string {
  if (!Array.isArray(rings)) return '';
  const parts: string[] = [];
  for (const ring of rings) {
    const part = ringPath(ring);
    if (part) parts.push(part);
  }
  return parts.join(' ');
}

export function geometryToPath(geometry: GeometryLike): string {
  switch (geometry.type) {
    case 'Polygon':
      return polygonPath(geometry.coordinates);
    case 'MultiPolygon': {
      if (!Array.isArray(geometry.coordinates)) return '';
      const parts: string[] = [];
      for (const polygon of geometry.coordinates) {
        const part = polygonPath(polygon);
        if (part) parts.push(part);
      }
      return parts.join(' ');
    }
    case 'GeometryCollection': {
      if (!Array.isArray(geometry.geometries)) return '';
      return geometry.geometries.map((child) => geometryToPath(child)).filter(Boolean).join(' ');
    }
    default:
      return '';
  }
}

let countriesCache: MapCountry[] | null = null;

/** Decode every country feature once; rings keep their exact source shape. */
export function getMapCountries(): MapCountry[] {
  if (countriesCache) return countriesCache;
  const out: MapCountry[] = [];
  try {
    const topo = countriesTopo as unknown as { objects: Record<string, unknown> };
    const decoded = feature(topo as never, topo.objects.countries as never) as unknown as {
      type?: string;
      geometry?: GeometryLike;
      features?: Array<{
        id?: string | number;
        properties?: Record<string, unknown>;
        geometry?: GeometryLike;
      }>;
    };
    const features =
      decoded.type === 'FeatureCollection' && Array.isArray(decoded.features)
        ? decoded.features
        : [{ geometry: decoded.geometry ?? (decoded as unknown as GeometryLike), properties: {} }];
    for (const item of features) {
      if (!item.geometry) continue;
      const path = geometryToPath(item.geometry);
      if (!path) continue;
      const rawId = item.id === undefined || item.id === null ? '' : String(item.id);
      const id = rawId ? rawId.padStart(3, '0') : '';
      const name = String(item.properties?.name ?? item.properties?.NAME ?? rawId ?? 'Unknown');
      const cc = (id ? NUMERIC_TO_ALPHA2[id] : undefined) ?? NAME_TO_ALPHA2[name] ?? null;
      out.push({ id, name, cc, path });
    }
  } catch (err) {
    console.warn('[nexus/map] country geometry unavailable', err);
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
    return 'rgba(18, 52, 41, 0.55)';
  }
  const t = Math.max(0, Math.min(1, Math.sqrt(value / max)));
  const r = Math.round(28 + (125 - 28) * t);
  const g = Math.round(90 + (255 - 90) * t);
  const b = Math.round(69 + (154 - 69) * t);
  return `rgba(${r}, ${g}, ${b}, ${(0.5 + 0.45 * t).toFixed(2)})`;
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
