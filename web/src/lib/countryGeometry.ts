// Decoded Natural Earth 1:50m country polygons (public domain, via the
// `world-atlas` npm package). Shared by the flat SVG map and the WebGPU /
// Canvas2D globe pickers, so a click on any view resolves the same country.
// This module never invents data values.

import { feature } from 'topojson-client';
import countriesTopo from 'world-atlas/countries-50m.json';

/** [longitude, latitude] in degrees. */
export type LonLat = [number, number];

/** ISO 3166-1 numeric ids used by world-atlas, mapped to alpha-2 codes. */
export const NUMERIC_TO_ALPHA2: Record<string, string> = {
  '004': 'AF', '008': 'AL', '010': 'AQ', '012': 'DZ', '016': 'AS', '020': 'AD',
  '024': 'AO', '028': 'AG', '031': 'AZ', '032': 'AR', '036': 'AU', '040': 'AT',
  '044': 'BS', '048': 'BH', '050': 'BD', '051': 'AM', '052': 'BB', '056': 'BE',
  '060': 'BM', '064': 'BT', '068': 'BO', '070': 'BA', '072': 'BW', '076': 'BR',
  '084': 'BZ', '086': 'IO', '090': 'SB', '092': 'VG', '096': 'BN', '100': 'BG',
  '104': 'MM', '108': 'BI', '112': 'BY', '116': 'KH', '120': 'CM', '124': 'CA',
  '132': 'CV', '136': 'KY', '140': 'CF', '144': 'LK', '148': 'TD', '152': 'CL',
  '156': 'CN', '158': 'TW', '170': 'CO', '174': 'KM', '178': 'CG', '180': 'CD',
  '184': 'CK', '188': 'CR', '191': 'HR', '192': 'CU', '196': 'CY', '203': 'CZ',
  '204': 'BJ', '208': 'DK', '212': 'DM', '214': 'DO', '218': 'EC', '222': 'SV',
  '226': 'GQ', '231': 'ET', '232': 'ER', '233': 'EE', '234': 'FO', '238': 'FK',
  '239': 'GS', '242': 'FJ', '246': 'FI', '248': 'AX', '250': 'FR', '258': 'PF',
  '260': 'TF', '262': 'DJ', '266': 'GA', '268': 'GE', '270': 'GM', '275': 'PS',
  '276': 'DE', '288': 'GH', '296': 'KI', '300': 'GR', '304': 'GL', '308': 'GD',
  '316': 'GU', '320': 'GT', '324': 'GN', '328': 'GY', '332': 'HT', '334': 'HM',
  '336': 'VA', '340': 'HN', '344': 'HK', '348': 'HU', '352': 'IS', '356': 'IN',
  '360': 'ID', '364': 'IR', '368': 'IQ', '372': 'IE', '376': 'IL', '380': 'IT',
  '384': 'CI', '388': 'JM', '392': 'JP', '398': 'KZ', '400': 'JO', '404': 'KE',
  '408': 'KP', '410': 'KR', '414': 'KW', '417': 'KG', '418': 'LA', '422': 'LB',
  '426': 'LS', '428': 'LV', '430': 'LR', '434': 'LY', '438': 'LI', '440': 'LT',
  '442': 'LU', '446': 'MO', '450': 'MG', '454': 'MW', '458': 'MY', '462': 'MV',
  '466': 'ML', '470': 'MT', '478': 'MR', '480': 'MU', '484': 'MX', '492': 'MC',
  '496': 'MN', '498': 'MD', '499': 'ME', '500': 'MS', '504': 'MA', '508': 'MZ',
  '512': 'OM', '516': 'NA', '520': 'NR', '524': 'NP', '528': 'NL', '531': 'CW',
  '533': 'AW', '534': 'SX', '540': 'NC', '548': 'VU', '554': 'NZ', '558': 'NI',
  '562': 'NE', '566': 'NG', '570': 'NU', '574': 'NF', '578': 'NO', '580': 'MP',
  '583': 'FM', '584': 'MH', '585': 'PW', '586': 'PK', '591': 'PA', '598': 'PG',
  '600': 'PY', '604': 'PE', '608': 'PH', '612': 'PN', '616': 'PL', '620': 'PT',
  '624': 'GW', '626': 'TL', '630': 'PR', '634': 'QA', '642': 'RO', '643': 'RU',
  '646': 'RW', '652': 'BL', '654': 'SH', '659': 'KN', '660': 'AI', '662': 'LC',
  '663': 'MF', '666': 'PM', '670': 'VC', '674': 'SM', '678': 'ST', '682': 'SA',
  '686': 'SN', '688': 'RS', '690': 'SC', '694': 'SL', '702': 'SG', '703': 'SK',
  '704': 'VN', '705': 'SI', '706': 'SO', '710': 'ZA', '716': 'ZW', '724': 'ES',
  '728': 'SS', '729': 'SD', '732': 'EH', '740': 'SR', '748': 'SZ', '752': 'SE',
  '756': 'CH', '760': 'SY', '762': 'TJ', '764': 'TH', '768': 'TG', '776': 'TO',
  '780': 'TT', '784': 'AE', '788': 'TN', '792': 'TR', '795': 'TM', '796': 'TC',
  '800': 'UG', '804': 'UA', '807': 'MK', '818': 'EG', '826': 'GB', '831': 'GG',
  '832': 'JE', '833': 'IM', '834': 'TZ', '840': 'US', '850': 'VI', '854': 'BF',
  '858': 'UY', '860': 'UZ', '862': 'VE', '876': 'WF', '882': 'WS', '887': 'YE',
  '894': 'ZM',
};

/** Name-based codes for world-atlas features that have no numeric id. */
export const NAME_TO_ALPHA2: Record<string, string> = {
  Kosovo: 'XK',
};

export interface CountryFeature {
  id: string;
  name: string;
  /** ISO 3166-1 alpha-2 code, or null for features without an ISO code. */
  cc: string | null;
  /** Continuous [lon, lat] rings, split at the antimeridian. */
  rings: LonLat[][];
  /** Representative [lon, lat] point of the largest ring, or null. */
  center: LonLat | null;
  minLon: number;
  minLat: number;
  maxLon: number;
  maxLat: number;
  /** Summed planar ring area in square degrees; used only to rank overlaps. */
  area: number;
}

/** Open-water radius (degrees) where a click still snaps to a small country. */
const PICK_FALLBACK_DEG = 1.6;

interface GeometryLike {
  type?: string;
  coordinates?: unknown;
  geometries?: GeometryLike[];
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/**
 * Split one raw line or ring into continuous [lon, lat] pieces. Source
 * polygons jump between +180 and -180 at the antimeridian; a jump starts a
 * new piece so paths and hit tests never draw or test an edge across the
 * whole map. Pieces shorter than `minPoints` are dropped.
 */
export function splitLonLatLine(raw: unknown, minPoints = 3): LonLat[][] {
  if (!Array.isArray(raw)) return [];
  const out: LonLat[][] = [];
  let current: LonLat[] = [];
  let prevLon: number | null = null;
  for (const point of raw) {
    if (!Array.isArray(point) || point.length < 2) continue;
    const lon = Number(point[0]);
    const lat = Number(point[1]);
    if (!Number.isFinite(lon) || !Number.isFinite(lat)) continue;
    if (lat < -90 || lat > 90 || lon < -180 || lon > 180) continue;
    if (prevLon !== null && Math.abs(lon - prevLon) > 180) {
      if (current.length >= minPoints) out.push(current);
      current = [];
    }
    current.push([lon, lat]);
    prevLon = lon;
  }
  if (current.length >= minPoints) out.push(current);
  return out;
}

function geometryRings(geometry: GeometryLike): LonLat[][] {
  switch (geometry.type) {
    case 'Polygon':
      if (!Array.isArray(geometry.coordinates)) return [];
      return (geometry.coordinates as unknown[]).flatMap((ring) => splitLonLatLine(ring, 3));
    case 'MultiPolygon': {
      if (!Array.isArray(geometry.coordinates)) return [];
      const out: LonLat[][] = [];
      for (const polygon of geometry.coordinates) {
        if (!Array.isArray(polygon)) continue;
        for (const ring of polygon) out.push(...splitLonLatLine(ring, 3));
      }
      return out;
    }
    case 'GeometryCollection':
      if (!Array.isArray(geometry.geometries)) return [];
      return geometry.geometries.flatMap((child) => geometryRings(child));
    default:
      return [];
  }
}

function ringArea(points: LonLat[]): number {
  let sum = 0;
  for (let i = 0, j = points.length - 1; i < points.length; j = i++) {
    sum += points[j][0] * points[i][1] - points[i][0] * points[j][1];
  }
  return Math.abs(sum) / 2;
}

function ringCentroid(points: LonLat[]): LonLat | null {
  let twiceArea = 0;
  let cx = 0;
  let cy = 0;
  for (let i = 0, j = points.length - 1; i < points.length; j = i++) {
    const cross = points[j][0] * points[i][1] - points[i][0] * points[j][1];
    twiceArea += cross;
    cx += (points[j][0] + points[i][0]) * cross;
    cy += (points[j][1] + points[i][1]) * cross;
  }
  if (Math.abs(twiceArea) > 1e-9) {
    return [cx / (3 * twiceArea), cy / (3 * twiceArea)];
  }
  if (points.length === 0) return null;
  let lon = 0;
  let lat = 0;
  for (const [x, y] of points) {
    lon += x;
    lat += y;
  }
  return [lon / points.length, lat / points.length];
}

let featuresCache: CountryFeature[] | null = null;

/** Decode every Natural Earth 1:50m country feature once. */
export function getCountryFeatures(): CountryFeature[] {
  if (featuresCache) return featuresCache;
  const out: CountryFeature[] = [];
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
      const rings = geometryRings(item.geometry);
      if (rings.length === 0) continue;
      const rawId = item.id === undefined || item.id === null ? '' : String(item.id);
      const id = rawId ? rawId.padStart(3, '0') : '';
      const name = String(item.properties?.name ?? item.properties?.NAME ?? rawId ?? 'Unknown');
      const cc = (id ? NUMERIC_TO_ALPHA2[id] : undefined) ?? NAME_TO_ALPHA2[name] ?? null;

      let minLon = Infinity;
      let minLat = Infinity;
      let maxLon = -Infinity;
      let maxLat = -Infinity;
      let area = 0;
      let largest: LonLat[] | null = null;
      let largestArea = -1;
      for (const ring of rings) {
        for (const [lon, lat] of ring) {
          if (lon < minLon) minLon = lon;
          if (lon > maxLon) maxLon = lon;
          if (lat < minLat) minLat = lat;
          if (lat > maxLat) maxLat = lat;
        }
        const ringSize = ringArea(ring);
        area += ringSize;
        if (ringSize > largestArea) {
          largestArea = ringSize;
          largest = ring;
        }
      }
      let center = largest ? ringCentroid(largest) : null;
      if (center) center = [clamp(center[0], -180, 180), clamp(center[1], -90, 90)];
      out.push({ id, name, cc, rings, center, minLon, minLat, maxLon, maxLat, area });
    }
  } catch (err) {
    console.warn('[nexus/map] country geometry unavailable', err);
  }
  featuresCache = out;
  return out;
}

function pointInRing(lon: number, lat: number, ring: LonLat[]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const xi = ring[i][0];
    const yi = ring[i][1];
    const xj = ring[j][0];
    const yj = ring[j][1];
    if (yi > lat !== yj > lat && lon < ((xj - xi) * (lat - yi)) / (yj - yi) + xi) {
      inside = !inside;
    }
  }
  return inside;
}

function angularDistanceDeg(latA: number, lonA: number, latB: number, lonB: number): number {
  const toRad = Math.PI / 180;
  const dLat = (latB - latA) * toRad;
  const dLon = (lonB - lonA) * toRad;
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(latA * toRad) * Math.cos(latB * toRad) * Math.sin(dLon / 2) ** 2;
  return (2 * Math.asin(Math.min(1, Math.sqrt(h)))) / toRad;
}

/**
 * ISO alpha-2 code of the country at a geographic point, or null for open
 * ocean. Uses the Natural Earth 1:50m polygons, so a click on the flat map or
 * the 3D globe resolves the same country. Enclaves are resolved by preferring
 * the smallest matching polygon (for example Lesotho inside South Africa).
 * Tiny islands that are hard to hit at low zoom snap to the nearest country
 * centre within 1.6 degrees.
 */
export function pickCountryAt(latDeg: number, lonDeg: number): string | null {
  if (!Number.isFinite(latDeg) || !Number.isFinite(lonDeg)) return null;
  const lat = clamp(latDeg, -90, 90);
  let lon = lonDeg;
  while (lon > 180) lon -= 360;
  while (lon < -180) lon += 360;

  let hit: CountryFeature | null = null;
  for (const item of getCountryFeatures()) {
    if (!item.cc) continue;
    if (lon < item.minLon || lon > item.maxLon || lat < item.minLat || lat > item.maxLat) continue;
    let inside = false;
    for (const ring of item.rings) {
      if (pointInRing(lon, lat, ring)) inside = !inside;
    }
    if (inside && (!hit || item.area < hit.area)) hit = item;
  }
  if (hit?.cc) return hit.cc;

  let near: { cc: string; dist: number } | null = null;
  for (const item of getCountryFeatures()) {
    if (!item.cc || !item.center) continue;
    const dist = angularDistanceDeg(lat, lon, item.center[1], item.center[0]);
    if (dist <= PICK_FALLBACK_DEG && (!near || dist < near.dist)) near = { cc: item.cc, dist };
  }
  return near?.cc ?? null;
}

function findCountry(cc: string): CountryFeature | null {
  const code = cc.trim().toUpperCase();
  if (!/^[A-Z]{2}$/.test(code)) return null;
  return getCountryFeatures().find((item) => item.cc === code) ?? null;
}

/** Representative point of a country, used for globe camera focus. */
export function getCountryCenter(cc: string): { lat: number; lon: number } | null {
  const item = findCountry(cc);
  if (!item || !item.center) return null;
  return { lat: item.center[1], lon: item.center[0] };
}

/** English country name from the bundled Natural Earth features, or null. */
export function getCountryName(cc: string): string | null {
  return findCountry(cc)?.name ?? null;
}
