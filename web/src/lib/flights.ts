// Global aircraft snapshot for the FLIGHTS board.
//
// The browser cannot fetch OpenSky directly (its CORS header allows only
// opensky-network.org). `.github/workflows/flight-snapshot.yml` fetches
// /states/all server-side every 15 minutes and force-pushes a compact JSON
// file to the orphan `flight-data` branch, served by raw.githubusercontent.com
// with `Access-Control-Allow-Origin: *`. Every result carries its real source
// and observation age; the data is a snapshot, never real-time tracking.

import { formatNumber } from './format';
import { assessFreshness, type Freshness, type MarketSourceResult } from './marketLive';

export const OPENSKY_SOURCE_URL = 'https://opensky-network.org/';
export const OPENSKY_DOCS_URL = 'https://openskynetwork.github.io/opensky-api/';
export const FLIGHT_SNAPSHOT_URL =
  'https://raw.githubusercontent.com/hass-nation/nexus-threat-radar/flight-data/flight-snapshot.json';
export const FLIGHT_SNAPSHOT_SCHEMA_VERSION = 1;
export const FLIGHT_STALE_AFTER_MS = 45 * 60_000;
export const MAX_FLIGHT_AIRCRAFT = 20_000;
export const FLIGHT_SOURCE_NOTE =
  'OpenSky Network global state vectors · server snapshot refreshed every 15 minutes · a snapshot, not real-time tracking';

export const FLIGHT_BAND_LABELS = {
  ground: 'ON GROUND',
  low: '< 3 KM',
  mid: '3–9 KM',
  high: '≥ 9 KM',
} as const;

export const FLIGHT_BAND_COLORS = {
  ground: '#7f95ad',
  low: '#ffb84a',
  mid: '#5cf2d6',
  high: '#e9fff6',
} as const;

export type FlightBand = keyof typeof FLIGHT_BAND_LABELS;
export type FlightFilter = 'all' | 'airborne' | 'ground';

export interface FlightAircraft {
  hex: string;
  callsign: string;
  country: string;
  lon: number;
  lat: number;
  alt_m: number | null;
  speed_ms: number | null;
  track_deg: number | null;
  on_ground: boolean;
  vertical_rate_ms: number | null;
  squawk: string | null;
}

export interface FlightSnapshot {
  schema_version: number;
  source: string;
  source_url: string;
  notice: string;
  /** OpenSky observation time (epoch ms). */
  observed_at: number;
  /** Time the snapshot file was written (epoch ms). */
  fetched_at: number;
  aircraft: FlightAircraft[];
}

function asRecord(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function finite(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function httpUrl(value: string): string | null {
  return /^https?:\/\//i.test(value) ? value : null;
}

/**
 * Validate and decode the compact snapshot. Rows without a valid ICAO24
 * address or position are dropped; -1 altitude/speed/track sentinels decode
 * to null so unknown values are never shown as zero.
 */
export function normalizeFlightSnapshot(raw: unknown): FlightSnapshot | null {
  const rec = asRecord(raw);
  if (rec.schema_version !== FLIGHT_SNAPSHOT_SCHEMA_VERSION) return null;
  const observedAt = finite(rec.observed_at);
  if (observedAt === null || observedAt <= 0) return null;
  const list = rec.aircraft;
  if (!Array.isArray(list)) return null;
  const countries = Array.isArray(rec.countries)
    ? rec.countries.map((country) => text(country))
    : [];

  const aircraft: FlightAircraft[] = [];
  for (const entry of list) {
    if (!Array.isArray(entry) || entry.length < 9) continue;
    if (aircraft.length >= MAX_FLIGHT_AIRCRAFT) break;
    const hex = text(entry[0]).toLowerCase();
    if (!/^[0-9a-f]{6}$/.test(hex)) continue;
    const lon = finite(entry[3]);
    const lat = finite(entry[4]);
    if (lon === null || lat === null || lon < -180 || lon > 180 || lat < -90 || lat > 90) continue;
    const countryIdx = finite(entry[2]);
    const country =
      countryIdx !== null && Number.isInteger(countryIdx) && countryIdx >= 0 && countryIdx < countries.length
        ? countries[countryIdx]
        : '';
    const alt = finite(entry[5]);
    const speed = finite(entry[6]);
    const track = finite(entry[7]);
    const vrate = finite(entry[9]);
    const onGround = entry[8] === 1 || entry[8] === true;
    const squawkText = text(entry[10]);
    aircraft.push({
      hex,
      callsign: text(entry[1]).slice(0, 12),
      country,
      lon,
      lat,
      alt_m: alt === null || alt === -1 ? null : alt,
      speed_ms: speed === null || speed < 0 ? null : speed,
      track_deg: track === null || track < 0 ? null : ((track % 360) + 360) % 360,
      on_ground: onGround,
      vertical_rate_ms: vrate,
      squawk: /^[0-7]{4}$/.test(squawkText) ? squawkText : null,
    });
  }

  return {
    schema_version: FLIGHT_SNAPSHOT_SCHEMA_VERSION,
    source: text(rec.source) || 'OpenSky Network',
    source_url: httpUrl(text(rec.source_url)) ?? OPENSKY_SOURCE_URL,
    notice: text(rec.notice),
    observed_at: observedAt,
    fetched_at: finite(rec.fetched_at) ?? observedAt,
    aircraft,
  };
}

/** Freshness for the snapshot, anchored on the OpenSky observation time. */
export function flightFreshness(snapshot: FlightSnapshot, nowMs: number): Freshness {
  if (snapshot.aircraft.length === 0) {
    return {
      state: 'empty',
      age_ms: null,
      stale_after_ms: FLIGHT_STALE_AFTER_MS,
      observed_at: null,
      label: 'EMPTY',
    };
  }
  return assessFreshness(snapshot.observed_at, nowMs, FLIGHT_STALE_AFTER_MS);
}

/** Load the published OpenSky snapshot from raw.githubusercontent.com. */
export async function loadFlightSnapshot(
  nowMs = Date.now(),
): Promise<MarketSourceResult<FlightSnapshot>> {
  const source = 'opensky_flights';
  const sourceName = 'OpenSky Network (GitHub Actions snapshot)';
  const base = {
    source,
    source_name: sourceName,
    source_url: OPENSKY_SOURCE_URL,
  };
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 20_000);
  try {
    let response: Response;
    try {
      response = await fetch(`${FLIGHT_SNAPSHOT_URL}?t=${nowMs}`, {
        method: 'GET',
        headers: { Accept: 'application/json' },
        cache: 'no-store',
        signal: controller.signal,
      });
    } catch (error) {
      const name = error instanceof Error ? error.name : '';
      throw new Error(name === 'AbortError' ? 'request timed out' : `fetch failed: ${String(error)}`);
    }
    if (response.status === 404) {
      return {
        status: 'missing',
        data: null,
        error: 'flight snapshot is not published yet',
        ...base,
        fetched_at: null,
        observed_at: null,
        freshness: assessFreshness(null, nowMs, FLIGHT_STALE_AFTER_MS),
      };
    }
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    let raw: unknown;
    try {
      raw = await response.json();
    } catch {
      throw new Error('invalid JSON response');
    }
    const snapshot = normalizeFlightSnapshot(raw);
    if (!snapshot) throw new Error('snapshot has no valid schema_version, observation time or aircraft');
    const freshness = flightFreshness(snapshot, nowMs);
    return {
      status: 'ok',
      data: snapshot,
      error: null,
      ...base,
      fetched_at: nowMs,
      observed_at: snapshot.aircraft.length > 0 ? snapshot.observed_at : null,
      freshness,
    };
  } catch (error) {
    return {
      status: 'error',
      data: null,
      error: error instanceof Error ? error.message : String(error),
      ...base,
      fetched_at: null,
      observed_at: null,
      freshness: assessFreshness(null, nowMs, FLIGHT_STALE_AFTER_MS),
    };
  } finally {
    clearTimeout(timer);
  }
}

export function altitudeBand(altM: number | null, onGround: boolean): FlightBand {
  if (onGround) return 'ground';
  if (altM === null) return 'low';
  if (altM < 3000) return 'low';
  if (altM < 9000) return 'mid';
  return 'high';
}

export function countFlights(aircraft: readonly FlightAircraft[]): {
  all: number;
  airborne: number;
  ground: number;
} {
  let airborne = 0;
  for (const item of aircraft) if (!item.on_ground) airborne += 1;
  return { all: aircraft.length, airborne, ground: aircraft.length - airborne };
}

export function filterFlights(
  aircraft: readonly FlightAircraft[],
  filter: FlightFilter,
): FlightAircraft[] {
  if (filter === 'airborne') return aircraft.filter((item) => !item.on_ground);
  if (filter === 'ground') return aircraft.filter((item) => item.on_ground);
  return [...aircraft];
}

export function matchesFlightQuery(item: FlightAircraft, needleLower: string): boolean {
  if (!needleLower) return true;
  return (
    item.callsign.toLowerCase().includes(needleLower) ||
    item.hex.includes(needleLower) ||
    item.country.toLowerCase().includes(needleLower) ||
    (item.squawk !== null && item.squawk.includes(needleLower))
  );
}

/** Ranked search matches: callsign prefix first, then hex, country, squawk. */
export function searchFlights(
  aircraft: readonly FlightAircraft[],
  query: string,
  limit = 8,
): FlightAircraft[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return [];
  const scored: Array<{ item: FlightAircraft; score: number }> = [];
  for (const item of aircraft) {
    const callsign = item.callsign.toLowerCase();
    let score = -1;
    if (callsign && callsign === needle) score = 0;
    else if (callsign.startsWith(needle)) score = 1;
    else if (callsign.includes(needle)) score = 2;
    else if (item.hex.startsWith(needle)) score = 3;
    else if (item.hex.includes(needle)) score = 4;
    else if (item.country.toLowerCase().includes(needle)) score = 5;
    else if (item.squawk !== null && item.squawk === needle) score = 6;
    if (score >= 0) scored.push({ item, score });
  }
  scored.sort(
    (a, b) =>
      a.score - b.score ||
      (a.item.callsign || a.item.hex).localeCompare(b.item.callsign || b.item.hex) ||
      a.item.hex.localeCompare(b.item.hex),
  );
  return scored.slice(0, Math.max(0, limit)).map((entry) => entry.item);
}

/** Aircraft drawn on the board: filter by state, and by search text when set. */
export function visibleFlights(
  aircraft: readonly FlightAircraft[],
  filter: FlightFilter,
  query: string,
): FlightAircraft[] {
  const needle = query.trim().toLowerCase();
  return aircraft.filter((item) => {
    if (filter === 'airborne' && item.on_ground) return false;
    if (filter === 'ground' && !item.on_ground) return false;
    return matchesFlightQuery(item, needle);
  });
}

export function formatFlightAltitude(altM: number | null, onGround = false): string {
  if (altM === null) return onGround ? 'ON GROUND' : '—';
  return `${formatNumber(Math.round(altM * 3.28084), 0)} ft · ${formatNumber(altM, 0)} m`;
}

export function formatFlightSpeed(speedMs: number | null): string {
  if (speedMs === null) return '—';
  return `${formatNumber(Math.round(speedMs * 1.943844), 0)} kt · ${formatNumber(Math.round(speedMs * 3.6), 0)} km/h`;
}

export function formatFlightTrack(trackDeg: number | null): string {
  if (trackDeg === null) return '—';
  return `${String(Math.round(trackDeg) % 360).padStart(3, '0')}°`;
}

export function formatFlightVerticalRate(vrateMs: number | null): string {
  if (vrateMs === null) return '—';
  const fpm = Math.round(vrateMs * 196.8504);
  if (fpm === 0) return 'LEVEL';
  return `${fpm > 0 ? '+' : ''}${formatNumber(fpm, 0)} ft/min`;
}
