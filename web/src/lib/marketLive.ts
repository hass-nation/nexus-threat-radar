// Backend-free market and maritime data for the static site.
//
// Sources verified to allow direct browser fetches (CORS) are requested
// directly: IMF PortWatch chokepoint transits, Digitraffic AIS vessel
// positions (all vessel classes), Frankfurter (ECB) FX rates, CoinGecko crypto
// quotes and USGS earthquakes. OpenSky flight data uses a GitHub Actions snapshot
// (`lib/flights.ts`). Sources that block browsers
// (news, oil, macro, VIX) are served from a static JSON snapshot refreshed by
// the scheduled GitHub Actions workflow `.github/workflows/market-snapshot.yml`.
// Every result carries its real source and a freshness label; failures stay
// visible and no missing value is filled in.

import { fmtAge, fmtUtcDateShort } from './format';
import type { DataState } from './types';

export const MARKET_NOTICE =
  'Live public maritime and market data (IMF PortWatch, Digitraffic AIS vessel positions, Frankfurter/ECB, CoinGecko, USGS) plus a scheduled static snapshot for news, oil, rates and VIX. Informational only — not investment advice.';

const MARKET_SNAPSHOT_NOTICE =
  'Scheduled static snapshot refreshed by GitHub Actions from public sources. Informational only — not investment advice.';

const MINUTE_MS = 60_000;
const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;

/** Age limit before a source is labelled STALE instead of LIVE. */
export const MARKET_STALE_AFTER_MS = {
  /** Daily AIS transits; PortWatch publishes weekly (Tuesdays) so allow a full cycle. */
  portwatch: 14 * DAY_MS,
  /** Live AIS positions update every minute; allow short delays. */
  vessels: 15 * MINUTE_MS,
  /** Daily ECB reference rates; allow holiday weekends. */
  frankfurter: 5 * DAY_MS,
  /** Spot crypto quotes; refresh every minute. */
  coingecko: 5 * MINUTE_MS,
  /** USGS all-day feed updates every minute. */
  usgs: 30 * MINUTE_MS,
  /** 30-minute snapshot job; allow delays and a failed run. */
  snapshot: 2 * HOUR_MS,
} as const;

/** Age limit before a source inside the snapshot is labelled STALE. */
export const SNAPSHOT_SOURCE_STALE_AFTER_MS = 3 * HOUR_MS;

/**
 * Age limit for a dated daily quote (oil spot, Treasury yields, VIX). Five
 * calendar days cover a weekend plus a Monday holiday; the label always shows
 * the real quote date, never a fabricated intraday time.
 */
export const QUOTE_STALE_AFTER_MS = 5 * DAY_MS;

export const MARKET_SNAPSHOT_URL = `${import.meta.env.BASE_URL}data/market-snapshot.json`;
/** Human-readable source for snapshot provenance links (http, not a relative asset path). */
export const MARKET_SNAPSHOT_PROVENANCE_URL =
  'https://github.com/hass-nation/nexus-threat-radar/blob/main/web/data/market-snapshot.json';
export const SUPPORTED_SNAPSHOT_SCHEMA_VERSION = 1;

export const PORTWATCH_SOURCE_URL =
  'https://services9.arcgis.com/weJ1QsnbMYJlCHdG/arcgis/rest/services/Daily_Chokepoints_Data/FeatureServer/0/query';
export const PORTWATCH_DOCS_URL = 'https://portwatch.imf.org/';
export const PORTWATCH_QUERY_URL =
  `${PORTWATCH_SOURCE_URL}?where=1%3D1&outFields=date,portid,portname,n_tanker,n_cargo,n_total,capacity_tanker&orderByFields=date%20DESC&resultRecordCount=1000&returnGeometry=false&f=json`;
/** Point layer with one reference coordinate per chokepoint (portid, lat, lon). */
export const PORTWATCH_CHOKEPOINTS_URL =
  'https://services9.arcgis.com/weJ1QsnbMYJlCHdG/arcgis/rest/services/PortWatch_chokepoints_database/FeatureServer/0/query?where=1%3D1&outFields=portid,lat,lon&returnGeometry=false&f=json';

export const FRANKFURTER_SOURCE_URL = 'https://api.frankfurter.dev/v1/latest';
export const FRANKFURTER_DOCS_URL = 'https://frankfurter.dev/';
export const FX_BASE = 'USD';
export const FX_QUOTE_CODES = [
  'EUR',
  'GBP',
  'JPY',
  'CNY',
  'CHF',
  'CAD',
  'AUD',
  'INR',
  'KRW',
  'BRL',
  'MXN',
  'ZAR',
] as const;
export const FRANKFURTER_URL = `${FRANKFURTER_SOURCE_URL}?base=${FX_BASE}&symbols=${FX_QUOTE_CODES.join(',')}`;

export const COINGECKO_DOCS_URL = 'https://www.coingecko.com/en/api';
export const CRYPTO_IDS = ['bitcoin', 'ethereum'] as const;
const CRYPTO_META: Record<string, { symbol: string; name: string }> = {
  bitcoin: { symbol: 'BTC', name: 'Bitcoin' },
  ethereum: { symbol: 'ETH', name: 'Ethereum' },
};
export const COINGECKO_URL = `https://api.coingecko.com/api/v3/simple/price?ids=${CRYPTO_IDS.join(',')}&vs_currencies=usd&include_24hr_change=true`;

export const USGS_URL =
  'https://earthquake.usgs.gov/earthquakes/feed/v1.0/summary/all_day.geojson';
export const USGS_DOCS_URL = 'https://earthquake.usgs.gov/earthquakes/feed/v1.0/geojson.php';
export const USGS_MIN_MAGNITUDE = 4.5;

/* ------------------------------------------------------------------------ */
/* Freshness                                                                 */
/* ------------------------------------------------------------------------ */

export interface Freshness {
  state: DataState;
  age_ms: number | null;
  stale_after_ms: number;
  observed_at: number | null;
  /** Short terminal label, e.g. `LIVE · T-42s`, `STALE · T-3h 00m`, `UNAVAILABLE`. */
  label: string;
}

/**
 * Classify one observation time against the source's staleness limit.
 * A missing/invalid time is always UNAVAILABLE (never shown as live).
 */
export function assessFreshness(
  observedAt: number | null | undefined,
  nowMs: number,
  staleAfterMs: number,
): Freshness {
  if (typeof observedAt !== 'number' || !Number.isFinite(observedAt) || observedAt <= 0) {
    return {
      state: 'unavailable',
      age_ms: null,
      stale_after_ms: staleAfterMs,
      observed_at: null,
      label: 'UNAVAILABLE',
    };
  }
  const ageMs = Math.max(0, Math.trunc(nowMs - observedAt));
  const state: DataState = ageMs <= staleAfterMs ? 'live' : 'stale';
  return {
    state,
    age_ms: ageMs,
    stale_after_ms: staleAfterMs,
    observed_at: observedAt,
    label: `${state.toUpperCase()} · ${fmtAge(observedAt, nowMs)}`,
  };
}

function emptyFreshness(staleAfterMs: number): Freshness {
  return {
    state: 'empty',
    age_ms: null,
    stale_after_ms: staleAfterMs,
    observed_at: null,
    label: 'EMPTY',
  };
}

function arrayFreshness(
  observedAt: number | null,
  nowMs: number,
  staleAfterMs: number,
  count: number,
): Freshness {
  if (count === 0) return emptyFreshness(staleAfterMs);
  return assessFreshness(observedAt, nowMs, staleAfterMs);
}

/* ------------------------------------------------------------------------ */
/* Result envelope and fetch plumbing                                        */
/* ------------------------------------------------------------------------ */

export interface MarketSourceResult<T> {
  status: 'ok' | 'error' | 'missing';
  data: T | null;
  error: string | null;
  source: string;
  source_name: string;
  source_url: string;
  /** Time this browser request succeeded (null on failure). */
  fetched_at: number | null;
  /** Time of the newest observation in the payload (null when unknown). */
  observed_at: number | null;
  freshness: Freshness;
}

export class MarketDataError extends Error {
  status: number;
  constructor(message: string, status = 0) {
    super(message);
    this.name = 'MarketDataError';
    this.status = status;
  }
}

function asRecord(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function finiteNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function httpUrl(value: string): string | null {
  return /^https?:\/\//i.test(value) ? value : null;
}

/** Parse a `YYYY-MM-DD` date as UTC midnight (NaN-free null when invalid). */
function dateToUtcMs(value: unknown): number | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return null;
  const ms = Date.parse(`${trimmed}T00:00:00Z`);
  return Number.isFinite(ms) ? ms : null;
}

function describeError(error: unknown): string {
  if (error instanceof DOMException && error.name === 'AbortError') return 'request timed out';
  if (error instanceof Error) return error.message;
  return String(error);
}

async function requestJson(
  url: string,
  timeoutMs = 12_000,
  extraHeaders?: Record<string, string>,
): Promise<unknown> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    let response: Response;
    try {
      response = await fetch(url, {
        method: 'GET',
        headers: { Accept: 'application/json', ...extraHeaders },
        cache: 'no-store',
        signal: controller.signal,
      });
    } catch (error) {
      throw new MarketDataError(`fetch failed: ${describeError(error)} (${url})`, 0);
    }
    if (!response.ok) {
      throw new MarketDataError(`HTTP ${response.status} (${url})`, response.status);
    }
    try {
      return (await response.json()) as unknown;
    } catch {
      throw new MarketDataError(`invalid JSON response (${url})`, response.status);
    }
  } finally {
    clearTimeout(timer);
  }
}

function errorResult<T>(
  source: string,
  sourceName: string,
  sourceUrl: string,
  staleAfterMs: number,
  error: unknown,
): MarketSourceResult<T> {
  return {
    status: 'error',
    data: null,
    error: describeError(error),
    source,
    source_name: sourceName,
    source_url: sourceUrl,
    fetched_at: null,
    observed_at: null,
    freshness: assessFreshness(null, 0, staleAfterMs),
  };
}

/* ------------------------------------------------------------------------ */
/* IMF PortWatch chokepoint transits                                         */
/* ------------------------------------------------------------------------ */

export interface ChokepointTransit {
  portid: string;
  portname: string;
  date: string;
  observed_at: number;
  tanker_transits: number;
  cargo_transits: number | null;
  total_transits: number;
  tanker_capacity: number | null;
  /** Reference point from PortWatch_chokepoints_database; null when unavailable. */
  lat: number | null;
  lon: number | null;
}

export interface ChokepointCoord {
  lat: number;
  lon: number;
}

/** Map PortWatch_chokepoints_database rows to portid -> reference coordinate. */
export function mapPortWatchChokepointCoords(raw: unknown): Map<string, ChokepointCoord> {
  const coords = new Map<string, ChokepointCoord>();
  const features = asRecord(raw).features;
  if (!Array.isArray(features)) return coords;
  for (const feature of features) {
    const attrs = asRecord(asRecord(feature).attributes);
    const portid = text(attrs.portid);
    const lat = finiteNumber(attrs.lat);
    const lon = finiteNumber(attrs.lon);
    if (!portid || lat === null || lon === null) continue;
    if (lat < -90 || lat > 90 || lon < -180 || lon > 180) continue;
    coords.set(portid, { lat, lon });
  }
  return coords;
}

/**
 * Map an ArcGIS Daily_Chokepoints_Data response to one row per chokepoint,
 * keeping the newest date per portid. Rows without id, name, valid date or
 * tanker/total counts are dropped; zero counts are real values and are kept.
 */
export function mapPortWatchChokepoints(
  raw: unknown,
  coords: Map<string, ChokepointCoord> = new Map(),
): ChokepointTransit[] {
  const features = asRecord(raw).features;
  if (!Array.isArray(features)) return [];
  const byPort = new Map<string, ChokepointTransit>();
  for (const feature of features) {
    const attrs = asRecord(asRecord(feature).attributes);
    const portid = text(attrs.portid);
    const portname = text(attrs.portname);
    const date = text(attrs.date);
    const observedAt = dateToUtcMs(date);
    const tanker = finiteNumber(attrs.n_tanker);
    const total = finiteNumber(attrs.n_total);
    if (!portid || !portname || observedAt === null || tanker === null || total === null) continue;
    const coord = coords.get(portid);
    const row: ChokepointTransit = {
      portid,
      portname,
      date,
      observed_at: observedAt,
      tanker_transits: tanker,
      cargo_transits: finiteNumber(attrs.n_cargo),
      total_transits: total,
      tanker_capacity: finiteNumber(attrs.capacity_tanker),
      lat: coord?.lat ?? null,
      lon: coord?.lon ?? null,
    };
    const existing = byPort.get(portid);
    if (!existing || row.observed_at > existing.observed_at) byPort.set(portid, row);
  }
  return [...byPort.values()].sort(
    (a, b) => b.tanker_transits - a.tanker_transits || a.portname.localeCompare(b.portname),
  );
}

export async function fetchPortWatchChokepoints(
  nowMs = Date.now(),
): Promise<MarketSourceResult<ChokepointTransit[]>> {
  try {
    const [raw, coordRaw] = await Promise.all([
      requestJson(PORTWATCH_QUERY_URL, 15_000),
      requestJson(PORTWATCH_CHOKEPOINTS_URL, 12_000).catch(() => null),
    ]);
    const apiError = asRecord(asRecord(raw).error);
    if (Object.keys(apiError).length > 0) {
      throw new MarketDataError(
        `PortWatch error: ${text(apiError.message) || 'unknown response'}`,
        0,
      );
    }
    const data = mapPortWatchChokepoints(raw, mapPortWatchChokepointCoords(coordRaw));
    const observedAt = data.reduce<number | null>(
      (max, row) => (max === null || row.observed_at > max ? row.observed_at : max),
      null,
    );
    return {
      status: 'ok',
      data,
      error: null,
      source: 'portwatch',
      source_name: 'IMF PortWatch',
      source_url: PORTWATCH_DOCS_URL,
      fetched_at: nowMs,
      observed_at: observedAt,
      freshness: arrayFreshness(
        observedAt,
        nowMs,
        MARKET_STALE_AFTER_MS.portwatch,
        data.length,
      ),
    };
  } catch (error) {
    return errorResult(
      'portwatch',
      'IMF PortWatch',
      PORTWATCH_DOCS_URL,
      MARKET_STALE_AFTER_MS.portwatch,
      error,
    );
  }
}

/* ------------------------------------------------------------------------ */
/* Digitraffic AIS live vessel positions (Finland / Baltic Sea)              */
/* ------------------------------------------------------------------------ */

export const DIGITRAFFIC_DOCS_URL = 'https://www.digitraffic.fi/en/marine-traffic/';
export const DIGITRAFFIC_USER = 'nexus-threat-radar';
export const DIGITRAFFIC_LOCATIONS_URL = 'https://meri.digitraffic.fi/api/ais/v1/locations';
export const DIGITRAFFIC_VESSELS_URL = 'https://meri.digitraffic.fi/api/ais/v1/vessels';
export const MAX_VESSELS = 1000;

/** Coarse vessel classes derived from the AIS ship type code. */
export type VesselClass =
  | 'tanker'
  | 'cargo'
  | 'passenger'
  | 'tug'
  | 'service'
  | 'fishing'
  | 'pleasure'
  | 'other';

export const VESSEL_CLASS_LABELS: Record<VesselClass, string> = {
  tanker: 'Tanker',
  cargo: 'Cargo',
  passenger: 'Passenger',
  tug: 'Tug',
  service: 'Service',
  fishing: 'Fishing',
  pleasure: 'Pleasure',
  other: 'Other / unknown',
};

export interface VesselPosition {
  mmsi: string;
  name: string;
  ship_type: number | null;
  vessel_class: VesselClass;
  class_label: string;
  type_label: string;
  lat: number;
  lon: number;
  speed_kn: number | null;
  course_deg: number | null;
  heading_deg: number | null;
  nav_status: number | null;
  nav_status_label: string | null;
  destination: string | null;
  imo: string | null;
  call_sign: string | null;
  /** Reported maximum draught in metres (AIS value / 10); null when absent. */
  draught_m: number | null;
  /** Digitraffic location feed `dataUpdatedTime` (epoch ms); null when absent. */
  observed_at: number | null;
}

/**
 * Map an AIS ship type code (0–99) to a coarse vessel class. Unreported or
 * reserved codes stay `other`; no type is guessed.
 */
export function vesselClass(shipType: number | null): VesselClass {
  if (shipType === null || !Number.isInteger(shipType) || shipType < 0 || shipType > 99) return 'other';
  if (shipType >= 80 && shipType <= 89) return 'tanker';
  if (shipType >= 70 && shipType <= 79) return 'cargo';
  if (shipType >= 60 && shipType <= 69) return 'passenger';
  if (shipType >= 40 && shipType <= 49) return 'passenger';
  if (shipType === 52) return 'tug';
  if (shipType >= 50 && shipType <= 59) return 'service';
  if (shipType === 30) return 'fishing';
  if (shipType === 37) return 'pleasure';
  return 'other';
}

/** Detailed AIS ship type label for a ship type code (0–99). */
export function vesselTypeLabel(shipType: number | null): string {
  if (shipType === null || !Number.isInteger(shipType) || shipType < 0 || shipType > 99) {
    return 'Ship type not reported';
  }
  if (shipType === 0) return 'Ship type not reported';
  if (shipType === 30) return 'Fishing vessel';
  if (shipType === 31 || shipType === 32) return 'Towing vessel';
  if (shipType === 33) return 'Dredger';
  if (shipType === 34) return 'Diving operations';
  if (shipType === 35) return 'Military vessel';
  if (shipType === 36) return 'Sailing vessel';
  if (shipType === 37) return 'Pleasure craft';
  if (shipType >= 40 && shipType <= 49) return 'High-speed craft';
  if (shipType === 50) return 'Pilot vessel';
  if (shipType === 51) return 'Search and rescue vessel';
  if (shipType === 52) return 'Tug';
  if (shipType === 53) return 'Port tender';
  if (shipType === 54) return 'Anti-pollution vessel';
  if (shipType === 55) return 'Law enforcement vessel';
  if (shipType === 58) return 'Medical transport';
  if (shipType === 59) return 'Noncombatant vessel';
  if (shipType >= 50 && shipType <= 59) return 'Service vessel';
  if (shipType >= 60 && shipType <= 69) return passengerTypeLabel(shipType);
  if (shipType >= 70 && shipType <= 79) return cargoTypeLabel(shipType);
  if (shipType >= 80 && shipType <= 89) return tankerTypeLabel(shipType);
  if (shipType >= 90 && shipType <= 99) return 'Other vessel';
  return 'Other vessel';
}

function hazmatSuffix(shipType: number): string | null {
  switch (shipType % 10) {
    case 1:
      return 'hazmat A';
    case 2:
      return 'hazmat B';
    case 3:
      return 'hazmat C';
    case 4:
      return 'hazmat D';
    default:
      return null;
  }
}

function passengerTypeLabel(shipType: number): string {
  const suffix = hazmatSuffix(shipType);
  if (suffix) return `Passenger · ${suffix}`;
  if (shipType === 68) return 'Passenger · no additional info';
  if (shipType === 69) return 'Passenger · other';
  return 'Passenger ship';
}

function cargoTypeLabel(shipType: number): string {
  const suffix = hazmatSuffix(shipType);
  if (suffix) return `Cargo · ${suffix}`;
  if (shipType === 79) return 'Cargo · other';
  return 'Cargo ship';
}

export function tankerTypeLabel(shipType: number): string {
  switch (shipType) {
    case 80:
      return 'Tanker';
    case 84:
      return 'Liquefied gas tanker';
    case 85:
      return 'Chemical tanker';
    case 86:
      return 'Oil tanker';
    case 87:
      return 'Tanker · other';
    default: {
      const suffix = hazmatSuffix(shipType);
      return suffix ? `Tanker · ${suffix}` : 'Tanker';
    }
  }
}

/** AIS navigational status label (0–15); null when not reported. */
export function navStatusLabel(navStat: number | null): string | null {
  if (navStat === null || !Number.isInteger(navStat) || navStat < 0) return null;
  switch (navStat) {
    case 0:
      return 'Under way using engine';
    case 1:
      return 'At anchor';
    case 2:
      return 'Not under command';
    case 3:
      return 'Restricted manoeuvrability';
    case 4:
      return 'Constrained by draught';
    case 5:
      return 'Moored';
    case 6:
      return 'Aground';
    case 7:
      return 'Engaged in fishing';
    case 8:
      return 'Under way sailing';
    case 14:
      return 'AIS-SART / MOB / EPIRB';
    case 15:
      return 'Undefined';
    default:
      return navStat >= 9 && navStat <= 13 ? 'Reserved for future use' : null;
  }
}

function parseUtcLike(value: unknown): number | null {
  const raw = text(value);
  if (!raw) return null;
  const clean = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?$/.test(raw) ? `${raw}Z` : raw;
  const ms = Date.parse(clean);
  return Number.isFinite(ms) ? ms : null;
}

/**
 * Join Digitraffic AIS locations with vessel metadata for every vessel class.
 * A location without metadata is kept as `MMSI <number>` with class `other`
 * (nothing is guessed). Rows without a valid position are dropped; missing
 * speed, course, heading or status stays null. Each row carries the feed
 * `dataUpdatedTime` (the live `properties.timestamp` is an age counter, not a
 * clock time, so it is not used as an observation time).
 */
export function mapDigitrafficVessels(locationsRaw: unknown, vesselsRaw: unknown): VesselPosition[] {
  const meta = new Map<number, Record<string, unknown>>();
  if (Array.isArray(vesselsRaw)) {
    for (const entry of vesselsRaw) {
      const row = asRecord(entry);
      const mmsi = finiteNumber(row.mmsi);
      if (mmsi === null) continue;
      meta.set(mmsi, row);
    }
  }
  const rec = asRecord(locationsRaw);
  const updated = parseUtcLike(rec.dataUpdatedTime);
  const features = rec.features;
  if (!Array.isArray(features)) return [];
  const byMmsi = new Map<string, VesselPosition>();
  for (const feature of features) {
    const f = asRecord(feature);
    const props = asRecord(f.properties);
    const mmsiNum = finiteNumber(f.mmsi) ?? finiteNumber(props.mmsi);
    if (mmsiNum === null) continue;
    const info = meta.get(mmsiNum) ?? {};
    const geometry = asRecord(f.geometry);
    const coords = Array.isArray(geometry.coordinates) ? geometry.coordinates : [];
    const lon = finiteNumber(coords[0]);
    const lat = finiteNumber(coords[1]);
    if (lon === null || lat === null || lon < -180 || lon > 180 || lat < -90 || lat > 90) continue;
    const shipType = finiteNumber(info.shipType);
    const cls = vesselClass(shipType);
    const sog = finiteNumber(props.sog);
    const cog = finiteNumber(props.cog);
    const headingRaw = finiteNumber(props.heading);
    const heading =
      headingRaw !== null && headingRaw >= 0 && headingRaw < 360
        ? Math.round(headingRaw * 10) / 10
        : null;
    const navStatRaw = finiteNumber(props.navStat);
    const navStatus =
      navStatRaw !== null && Number.isInteger(navStatRaw) && navStatRaw >= 0 && navStatRaw <= 15
        ? navStatRaw
        : null;
    const draughtRaw = finiteNumber(info.draught);
    const name = text(info.name) || `MMSI ${mmsiNum}`;
    const destination = text(info.destination).toUpperCase();
    const imoText = text(String(info.imo ?? ''));
    const mmsi = String(mmsiNum);
    byMmsi.set(mmsi, {
      mmsi,
      name,
      ship_type: shipType,
      vessel_class: cls,
      class_label: VESSEL_CLASS_LABELS[cls],
      type_label: vesselTypeLabel(shipType),
      lat,
      lon,
      speed_kn: sog !== null && sog >= 0 ? Math.round(sog * 10) / 10 : null,
      course_deg: cog !== null ? Math.round((((cog % 360) + 360) % 360) * 10) / 10 : null,
      heading_deg: heading,
      nav_status: navStatus,
      nav_status_label: navStatusLabel(navStatus),
      destination: destination || null,
      imo: /^\d{7}$/.test(imoText) ? imoText : null,
      call_sign: text(info.callSign) || null,
      draught_m: draughtRaw !== null && draughtRaw > 0 ? Math.round(draughtRaw) / 10 : null,
      observed_at: updated,
    });
  }
  return [...byMmsi.values()]
    .sort((a, b) => (b.speed_kn ?? 0) - (a.speed_kn ?? 0) || a.name.localeCompare(b.name))
    .slice(0, MAX_VESSELS);
}

export async function fetchAisVessels(
  nowMs = Date.now(),
): Promise<MarketSourceResult<VesselPosition[]>> {
  const sourceName = 'Digitraffic AIS (Fintraffic, Finnish waterways)';
  try {
    const [locationsRaw, vesselsRaw] = await Promise.all([
      requestJson(DIGITRAFFIC_LOCATIONS_URL, 15_000, { 'Digitraffic-User': DIGITRAFFIC_USER }),
      requestJson(DIGITRAFFIC_VESSELS_URL, 12_000, { 'Digitraffic-User': DIGITRAFFIC_USER }),
    ]);
    const data = mapDigitrafficVessels(locationsRaw, vesselsRaw);
    const observedAt = data.reduce<number | null>(
      (max, row) =>
        row.observed_at !== null && (max === null || row.observed_at > max)
          ? row.observed_at
          : max,
      null,
    );
    return {
      status: 'ok',
      data,
      error: null,
      source: 'digitraffic_ais',
      source_name: sourceName,
      source_url: DIGITRAFFIC_DOCS_URL,
      fetched_at: nowMs,
      observed_at: observedAt,
      freshness: arrayFreshness(observedAt, nowMs, MARKET_STALE_AFTER_MS.vessels, data.length),
    };
  } catch (error) {
    return errorResult(
      'digitraffic_ais',
      sourceName,
      DIGITRAFFIC_DOCS_URL,
      MARKET_STALE_AFTER_MS.vessels,
      error,
    );
  }
}

/* ------------------------------------------------------------------------ */
/* Frankfurter FX rates                                                      */
/* ------------------------------------------------------------------------ */

export interface FxRate {
  base: string;
  code: string;
  rate: number;
  date: string;
  observed_at: number | null;
}

/** Map a Frankfurter `/v1/latest` response; non-positive or non-numeric rates are dropped. */
export function mapFrankfurterRates(raw: unknown): FxRate[] {
  const rec = asRecord(raw);
  const base = text(rec.base).toUpperCase();
  const date = text(rec.date);
  const observedAt = dateToUtcMs(date);
  const rates = asRecord(rec.rates);
  const rows: FxRate[] = [];
  if (!/^[A-Z]{3}$/.test(base)) return rows;
  for (const [code, value] of Object.entries(rates)) {
    const upper = code.trim().toUpperCase();
    const rate = finiteNumber(value);
    if (!/^[A-Z]{3}$/.test(upper) || rate === null || rate <= 0) continue;
    rows.push({ base, code: upper, rate, date, observed_at: observedAt });
  }
  return rows.sort((a, b) => a.code.localeCompare(b.code));
}

export async function fetchFrankfurterRates(
  nowMs = Date.now(),
): Promise<MarketSourceResult<FxRate[]>> {
  try {
    const raw = await requestJson(FRANKFURTER_URL, 12_000);
    const data = mapFrankfurterRates(raw);
    const observedAt = data.reduce<number | null>(
      (max, row) =>
        row.observed_at !== null && (max === null || row.observed_at > max)
          ? row.observed_at
          : max,
      null,
    );
    return {
      status: 'ok',
      data,
      error: null,
      source: 'frankfurter',
      source_name: 'Frankfurter (ECB reference rates)',
      source_url: FRANKFURTER_DOCS_URL,
      fetched_at: nowMs,
      observed_at: observedAt,
      freshness: arrayFreshness(
        observedAt,
        nowMs,
        MARKET_STALE_AFTER_MS.frankfurter,
        data.length,
      ),
    };
  } catch (error) {
    return errorResult(
      'frankfurter',
      'Frankfurter (ECB reference rates)',
      FRANKFURTER_DOCS_URL,
      MARKET_STALE_AFTER_MS.frankfurter,
      error,
    );
  }
}

/* ------------------------------------------------------------------------ */
/* CoinGecko crypto quotes                                                   */
/* ------------------------------------------------------------------------ */

export interface CryptoQuote {
  id: string;
  symbol: string;
  name: string;
  usd: number;
  change_24h_pct: number | null;
  observed_at: number;
}

export function mapCoinGeckoQuotes(raw: unknown, fetchedAt: number): CryptoQuote[] {
  const rec = asRecord(raw);
  const rows: CryptoQuote[] = [];
  for (const id of CRYPTO_IDS) {
    const entry = asRecord(rec[id]);
    const usd = finiteNumber(entry.usd);
    if (usd === null || usd <= 0) continue;
    const meta = CRYPTO_META[id];
    rows.push({
      id,
      symbol: meta.symbol,
      name: meta.name,
      usd,
      change_24h_pct: finiteNumber(entry.usd_24h_change),
      observed_at: fetchedAt,
    });
  }
  return rows;
}

export async function fetchCoinGeckoQuotes(
  nowMs = Date.now(),
): Promise<MarketSourceResult<CryptoQuote[]>> {
  try {
    const raw = await requestJson(COINGECKO_URL, 12_000);
    const data = mapCoinGeckoQuotes(raw, nowMs);
    return {
      status: 'ok',
      data,
      error: null,
      source: 'coingecko',
      source_name: 'CoinGecko',
      source_url: COINGECKO_DOCS_URL,
      fetched_at: nowMs,
      observed_at: data.length > 0 ? nowMs : null,
      freshness: arrayFreshness(
        data.length > 0 ? nowMs : null,
        nowMs,
        MARKET_STALE_AFTER_MS.coingecko,
        data.length,
      ),
    };
  } catch (error) {
    return errorResult(
      'coingecko',
      'CoinGecko',
      COINGECKO_DOCS_URL,
      MARKET_STALE_AFTER_MS.coingecko,
      error,
    );
  }
}

/* ------------------------------------------------------------------------ */
/* USGS earthquakes                                                          */
/* ------------------------------------------------------------------------ */

export interface EarthquakeEvent {
  id: string;
  magnitude: number;
  place: string;
  time: number;
  lat: number;
  lon: number;
  depth_km: number | null;
  tsunami: boolean;
  url: string | null;
}

/** Map the USGS GeoJSON feed, keeping quakes at or above `minMagnitude`. */
export function mapUsgsEarthquakes(
  raw: unknown,
  minMagnitude = USGS_MIN_MAGNITUDE,
): EarthquakeEvent[] {
  const features = asRecord(raw).features;
  if (!Array.isArray(features)) return [];
  const rows: EarthquakeEvent[] = [];
  for (const feature of features) {
    const f = asRecord(feature);
    const props = asRecord(f.properties);
    const geometry = asRecord(f.geometry);
    const coords = Array.isArray(geometry.coordinates) ? geometry.coordinates : [];
    const mag = finiteNumber(props.mag);
    const time = finiteNumber(props.time);
    const lon = finiteNumber(coords[0]);
    const lat = finiteNumber(coords[1]);
    if (mag === null || time === null || lon === null || lat === null) continue;
    if (mag < minMagnitude) continue;
    if (lat < -90 || lat > 90 || lon < -180 || lon > 180) continue;
    const id = text(f.id) || `${time}-${mag}`;
    rows.push({
      id,
      magnitude: mag,
      place: text(props.place) || 'unknown location',
      time,
      lat,
      lon,
      depth_km: finiteNumber(coords[2]),
      tsunami: props.tsunami === 1 || props.tsunami === true,
      url: httpUrl(text(props.url)),
    });
  }
  return rows.sort((a, b) => b.time - a.time);
}

/** Feed generation time from `metadata.generated` (epoch ms), if present. */
export function mapUsgsGeneratedAt(raw: unknown): number | null {
  return finiteNumber(asRecord(asRecord(raw).metadata).generated);
}

export async function fetchUsgsEarthquakes(
  nowMs = Date.now(),
): Promise<MarketSourceResult<EarthquakeEvent[]>> {
  try {
    const raw = await requestJson(USGS_URL, 15_000);
    const data = mapUsgsEarthquakes(raw);
    const generated = mapUsgsGeneratedAt(raw);
    const observedAt = generated ?? (data.length > 0 ? data[0].time : null);
    return {
      status: 'ok',
      data,
      error: null,
      source: 'usgs',
      source_name: 'USGS earthquakes',
      source_url: USGS_DOCS_URL,
      fetched_at: nowMs,
      observed_at: observedAt,
      freshness: arrayFreshness(observedAt, nowMs, MARKET_STALE_AFTER_MS.usgs, data.length),
    };
  } catch (error) {
    return errorResult(
      'usgs',
      'USGS earthquakes',
      USGS_DOCS_URL,
      MARKET_STALE_AFTER_MS.usgs,
      error,
    );
  }
}

/* ------------------------------------------------------------------------ */
/* Static snapshot (news, oil, macro) from GitHub Actions                    */
/* ------------------------------------------------------------------------ */

export interface SnapshotNewsItem {
  id: string;
  source_id: string;
  source: string;
  title: string;
  url: string | null;
  domain: string | null;
  published_at: number | null;
  country: string | null;
  language: string | null;
}

export interface SnapshotLocalNewsItem extends SnapshotNewsItem {
  country: string;
  /** ISO alpha-2 country code of the local feed. */
  country_code: string;
}

export interface SnapshotQuote {
  symbol: string;
  source_id: string;
  label: string;
  value: number;
  unit: string;
  date: string | null;
  observed_at: number | null;
  source: string | null;
}

export interface SnapshotSourceStatus {
  status: 'ok' | 'error';
  fetched_at: number | null;
  observed_at: number | null;
  error: string | null;
}

export interface MarketSnapshot {
  schema_version: number;
  /** Newest successful source fetch (epoch ms); freshness anchor. */
  fetched_at: number;
  /** Time the Actions job wrote this file (epoch ms), if present. */
  checked_at: number | null;
  notice: string;
  news: SnapshotNewsItem[];
  local_news: SnapshotLocalNewsItem[];
  quotes: SnapshotQuote[];
  sources: Record<string, SnapshotSourceStatus>;
}

export const SNAPSHOT_NEWS_SOURCE_IDS = [
  'fed',
  'ecb',
  'eia',
  'bbc',
  'guardian',
  'aljazeera',
  'un',
  'un_sanctions',
  'cnbc',
  'gdelt',
  'local',
] as const;
export const SNAPSHOT_QUOTE_SOURCE_IDS = ['oil', 'macro', 'vol'] as const;
export const SNAPSHOT_SOURCE_ORDER = [
  ...SNAPSHOT_NEWS_SOURCE_IDS,
  ...SNAPSHOT_QUOTE_SOURCE_IDS,
] as const;

/** Caps applied at the runtime boundary; the script enforces larger limits. */
export const MAX_SNAPSHOT_NEWS = 120;
export const MAX_SNAPSHOT_LOCAL_NEWS = 600;
export const MAX_SNAPSHOT_QUOTES = 50;

export interface SnapshotSourceHealth {
  id: string;
  label: string;
  status: 'ok' | 'error' | 'missing';
  fetched_at: number | null;
  observed_at: number | null;
  error: string | null;
  freshness: Freshness;
}

const SNAPSHOT_SOURCE_LABELS: Record<string, string> = {
  fed: 'Federal Reserve',
  ecb: 'ECB',
  eia: 'U.S. EIA',
  bbc: 'BBC News',
  guardian: 'The Guardian',
  aljazeera: 'Al Jazeera',
  un: 'UN News',
  un_sanctions: 'UN Security Council sanctions updates',
  cnbc: 'CNBC',
  gdelt: 'GDELT',
  local: 'Google News local',
  oil: 'U.S. EIA oil',
  macro: 'U.S. Treasury',
  vol: 'Cboe VIX',
};

function snapshotSourceLabel(sourceId: string): string {
  return SNAPSHOT_SOURCE_LABELS[sourceId] ?? sourceId.toUpperCase();
}

/**
 * Per-source truth inside the snapshot. A failed source is never shown as
 * live, even when the snapshot-level fetched_at is recent because another
 * source succeeded.
 */
export function snapshotSourceHealth(
  snapshot: MarketSnapshot,
  sourceId: string,
  nowMs: number,
): SnapshotSourceHealth {
  const entry = snapshot.sources[sourceId];
  const label = snapshotSourceLabel(sourceId);
  if (!entry) {
    return {
      id: sourceId,
      label,
      status: 'missing',
      fetched_at: null,
      observed_at: null,
      error: null,
      freshness: {
        state: 'unavailable',
        age_ms: null,
        stale_after_ms: SNAPSHOT_SOURCE_STALE_AFTER_MS,
        observed_at: null,
        label: 'MISSING',
      },
    };
  }
  if (entry.status === 'error') {
    const lastOk = entry.fetched_at;
    const ageMs = lastOk !== null ? Math.max(0, Math.trunc(nowMs - lastOk)) : null;
    return {
      id: sourceId,
      label,
      status: 'error',
      fetched_at: lastOk,
      observed_at: entry.observed_at,
      error: entry.error,
      freshness: {
        state: 'unavailable',
        age_ms: ageMs,
        stale_after_ms: SNAPSHOT_SOURCE_STALE_AFTER_MS,
        observed_at: lastOk,
        label: lastOk !== null ? `ERROR · last OK ${fmtAge(lastOk, nowMs)}` : 'ERROR',
      },
    };
  }
  return {
    id: sourceId,
    label,
    status: 'ok',
    fetched_at: entry.fetched_at,
    observed_at: entry.observed_at,
    error: null,
    freshness: assessFreshness(entry.fetched_at, nowMs, SNAPSHOT_SOURCE_STALE_AFTER_MS),
  };
}

/** Health for every known snapshot source in fixed order; missing ones stay visible. */
export function snapshotSourceHealthList(
  snapshot: MarketSnapshot,
  nowMs: number,
): SnapshotSourceHealth[] {
  return SNAPSHOT_SOURCE_ORDER.map((id) => snapshotSourceHealth(snapshot, id, nowMs));
}

/**
 * Freshness label for a dated daily quote. It shows the real quote date and
 * never says LIVE; market-closed days stay valid for five calendar days.
 */
export function quoteFreshness(quote: SnapshotQuote, nowMs: number): Freshness {
  const observedAt = quote.observed_at;
  if (typeof observedAt !== 'number' || !Number.isFinite(observedAt) || observedAt <= 0) {
    return assessFreshness(null, nowMs, QUOTE_STALE_AFTER_MS);
  }
  const ageMs = Math.max(0, Math.trunc(nowMs - observedAt));
  const fresh = ageMs <= QUOTE_STALE_AFTER_MS;
  const dateLabel = fmtUtcDateShort(observedAt);
  return {
    state: fresh ? 'live' : 'stale',
    age_ms: ageMs,
    stale_after_ms: QUOTE_STALE_AFTER_MS,
    observed_at: observedAt,
    label: fresh ? `AS OF ${dateLabel}` : `STALE · AS OF ${dateLabel}`,
  };
}

function positiveOrNull(value: unknown): number | null {
  const n = finiteNumber(value);
  return n !== null && n > 0 ? n : null;
}

/** Normalize the Actions-written snapshot at the runtime boundary. */
export function normalizeMarketSnapshot(raw: unknown): MarketSnapshot | null {
  const rec = asRecord(raw);
  if (rec.schema_version !== SUPPORTED_SNAPSHOT_SCHEMA_VERSION) return null;
  const fetchedAt = positiveOrNull(rec.fetched_at);
  if (fetchedAt === null) return null;

  const news: SnapshotNewsItem[] = [];
  if (Array.isArray(rec.news)) {
    for (const entry of rec.news) {
      const item = asRecord(entry);
      const title = text(item.title);
      if (!title) continue;
      const url = httpUrl(text(item.url));
      const sourceId = text(item.source_id) || 'snapshot';
      const source = text(item.source) || sourceId;
      news.push({
        id: text(item.id) || `${sourceId}:${url ?? title}`,
        source_id: sourceId,
        source,
        title,
        url,
        domain: text(item.domain) || null,
        published_at: positiveOrNull(item.published_at),
        country: text(item.country) || null,
        language: text(item.language) || null,
      });
    }
  }
  news.sort((a, b) => (b.published_at ?? 0) - (a.published_at ?? 0));
  const cappedNews = news.slice(0, MAX_SNAPSHOT_NEWS);

  const localNews: SnapshotLocalNewsItem[] = [];
  if (Array.isArray(rec.local_news)) {
    for (const entry of rec.local_news) {
      const item = asRecord(entry);
      const title = text(item.title);
      const countryCode = text(item.country_code).toUpperCase();
      if (!title || !/^[A-Z]{2}$/.test(countryCode)) continue;
      const url = httpUrl(text(item.url));
      localNews.push({
        id: text(item.id) || `local:${countryCode}:${url ?? title}`,
        source_id: 'local',
        source: text(item.source) || 'Google News',
        title,
        url,
        domain: text(item.domain) || null,
        published_at: positiveOrNull(item.published_at),
        country: text(item.country) || countryCode,
        country_code: countryCode,
        language: text(item.language) || null,
      });
    }
  }
  localNews.sort(
    (a, b) =>
      a.country_code.localeCompare(b.country_code) ||
      (b.published_at ?? 0) - (a.published_at ?? 0),
  );

  const quotes: SnapshotQuote[] = [];
  if (Array.isArray(rec.quotes)) {
    for (const entry of rec.quotes) {
      const q = asRecord(entry);
      const symbol = text(q.symbol).toUpperCase();
      const value = finiteNumber(q.value);
      if (!symbol || value === null) continue;
      const date = text(q.date);
      const observedAt = positiveOrNull(q.observed_at) ?? dateToUtcMs(date);
      quotes.push({
        symbol,
        source_id: text(q.source_id) || 'snapshot',
        label: text(q.label) || symbol,
        value,
        unit: text(q.unit),
        date: date || null,
        observed_at: observedAt,
        source: text(q.source) || null,
      });
    }
  }

  const sources: Record<string, SnapshotSourceStatus> = {};
  for (const [key, entry] of Object.entries(asRecord(rec.sources))) {
    const s = asRecord(entry);
    sources[key] = {
      status: s.status === 'ok' ? 'ok' : 'error',
      fetched_at: positiveOrNull(s.fetched_at),
      observed_at: positiveOrNull(s.observed_at),
      error: text(s.error) || null,
    };
  }

  return {
    schema_version: SUPPORTED_SNAPSHOT_SCHEMA_VERSION,
    fetched_at: fetchedAt,
    checked_at: positiveOrNull(rec.checked_at),
    notice: text(rec.notice) || MARKET_SNAPSHOT_NOTICE,
    news: cappedNews,
    local_news: localNews.slice(0, MAX_SNAPSHOT_LOCAL_NEWS),
    quotes: quotes.slice(0, MAX_SNAPSHOT_QUOTES),
    sources,
  };
}

export interface LocalNewsCountry {
  code: string;
  name: string;
}

/** Countries that have at least one local headline, sorted by display name. */
export function snapshotLocalCountries(snapshot: MarketSnapshot): LocalNewsCountry[] {
  const byCode = new Map<string, string>();
  for (const item of snapshot.local_news) {
    if (!byCode.has(item.country_code)) byCode.set(item.country_code, item.country);
  }
  return [...byCode.entries()]
    .map(([code, name]) => ({ code, name }))
    .sort((a, b) => a.name.localeCompare(b.name) || a.code.localeCompare(b.code));
}

/** Local headlines for one ISO alpha-2 country code, in snapshot order. */
export function localNewsForCountry(
  snapshot: MarketSnapshot,
  cc: string,
): SnapshotLocalNewsItem[] {
  const code = cc.trim().toUpperCase();
  if (code.length !== 2) return [];
  return snapshot.local_news.filter((item) => item.country_code === code);
}

/** Number of local headlines per country code, for map hover details. */
export function snapshotLocalNewsCounts(snapshot: MarketSnapshot): Map<string, number> {
  const counts = new Map<string, number>();
  for (const item of snapshot.local_news) {
    counts.set(item.country_code, (counts.get(item.country_code) ?? 0) + 1);
  }
  return counts;
}

export async function loadMarketSnapshot(
  nowMs = Date.now(),
): Promise<MarketSourceResult<MarketSnapshot>> {
  const source = 'market_snapshot';
  const sourceName = 'Scheduled market snapshot (GitHub Actions)';
  const staleAfter = MARKET_STALE_AFTER_MS.snapshot;
  try {
    const raw = await requestJson(MARKET_SNAPSHOT_URL, 10_000);
    const version = asRecord(raw).schema_version;
    if (version !== undefined && version !== SUPPORTED_SNAPSHOT_SCHEMA_VERSION) {
      throw new MarketDataError(`unsupported snapshot schema_version (${String(version)})`, 0);
    }
    const snapshot = normalizeMarketSnapshot(raw);
    if (!snapshot) throw new MarketDataError('snapshot has no valid schema_version or fetched_at', 0);
    return {
      status: 'ok',
      data: snapshot,
      error: null,
      source,
      source_name: sourceName,
      source_url: MARKET_SNAPSHOT_PROVENANCE_URL,
      fetched_at: snapshot.checked_at ?? snapshot.fetched_at,
      observed_at: snapshot.fetched_at,
      freshness: assessFreshness(snapshot.fetched_at, nowMs, staleAfter),
    };
  } catch (error) {
    if (error instanceof MarketDataError && error.status === 404) {
      return {
        status: 'missing',
        data: null,
        error: 'snapshot file is not published yet',
        source,
        source_name: sourceName,
        source_url: MARKET_SNAPSHOT_PROVENANCE_URL,
        fetched_at: null,
        observed_at: null,
        freshness: assessFreshness(null, nowMs, staleAfter),
      };
    }
    return errorResult(source, sourceName, MARKET_SNAPSHOT_PROVENANCE_URL, staleAfter, error);
  }
}

/* ------------------------------------------------------------------------ */
/* Combined overview                                                         */
/* ------------------------------------------------------------------------ */

export interface MarketOverview {
  generated_at: number;
  notice: string;
  portwatch: MarketSourceResult<ChokepointTransit[]>;
  vessels: MarketSourceResult<VesselPosition[]>;
  frankfurter: MarketSourceResult<FxRate[]>;
  coingecko: MarketSourceResult<CryptoQuote[]>;
  usgs: MarketSourceResult<EarthquakeEvent[]>;
  snapshot: MarketSourceResult<MarketSnapshot>;
}

export async function fetchMarketOverviewUncached(
  nowMs = Date.now(),
): Promise<MarketOverview> {
  const [portwatch, vessels, frankfurter, coingecko, usgs, snapshot] = await Promise.all([
    fetchPortWatchChokepoints(nowMs),
    fetchAisVessels(nowMs),
    fetchFrankfurterRates(nowMs),
    fetchCoinGeckoQuotes(nowMs),
    fetchUsgsEarthquakes(nowMs),
    loadMarketSnapshot(nowMs),
  ]);
  return {
    generated_at: nowMs,
    notice: MARKET_NOTICE,
    portwatch,
    vessels,
    frankfurter,
    coingecko,
    usgs,
    snapshot,
  };
}

export const MARKET_CACHE_MS = 60_000;

let marketCache: { at: number; promise: Promise<MarketOverview> } | null = null;

/** Cached overview; one failing source never drops the others. */
export function fetchMarketOverview(nowMs = Date.now()): Promise<MarketOverview> {
  if (marketCache && nowMs - marketCache.at < MARKET_CACHE_MS) return marketCache.promise;
  const promise = fetchMarketOverviewUncached(nowMs).catch((error: unknown) => {
    if (marketCache?.promise === promise) marketCache = null;
    throw error;
  });
  marketCache = { at: nowMs, promise };
  return promise;
}

export function clearMarketCache(): void {
  marketCache = null;
}

/** Placeholder for a dashboard-only leg that the terminal market read never requests. */
function notRequestedResult<T>(
  source: string,
  sourceName: string,
  sourceUrl: string,
  staleAfterMs: number,
): MarketSourceResult<T> {
  return {
    status: 'missing',
    data: null,
    error: null,
    source,
    source_name: sourceName,
    source_url: sourceUrl,
    fetched_at: null,
    observed_at: null,
    freshness: emptyFreshness(staleAfterMs),
  };
}

let terminalMarketCache: { at: number; promise: Promise<MarketOverview> } | null = null;

/**
 * Terminal-screen market subset: only the snapshot and CoinGecko rows the
 * terminal tape and panels read. The dashboard-only legs (PortWatch, AIS
 * vessels, Frankfurter, USGS) are returned as explicit `missing` results and
 * are never requested. Separate cache from the full dashboard overview.
 */
export function fetchTerminalMarketOverview(nowMs = Date.now()): Promise<MarketOverview> {
  if (terminalMarketCache && nowMs - terminalMarketCache.at < MARKET_CACHE_MS) {
    return terminalMarketCache.promise;
  }
  const promise = Promise.all([fetchCoinGeckoQuotes(nowMs), loadMarketSnapshot(nowMs)])
    .then(
      ([coingecko, snapshot]): MarketOverview => ({
        generated_at: nowMs,
        notice: MARKET_NOTICE,
        portwatch: notRequestedResult(
          'portwatch',
          'IMF PortWatch',
          PORTWATCH_DOCS_URL,
          MARKET_STALE_AFTER_MS.portwatch,
        ),
        vessels: notRequestedResult(
          'digitraffic_ais',
          'Digitraffic AIS',
          DIGITRAFFIC_DOCS_URL,
          MARKET_STALE_AFTER_MS.vessels,
        ),
        frankfurter: notRequestedResult(
          'frankfurter',
          'Frankfurter (ECB reference rates)',
          FRANKFURTER_DOCS_URL,
          MARKET_STALE_AFTER_MS.frankfurter,
        ),
        coingecko,
        usgs: notRequestedResult('usgs', 'USGS earthquakes', USGS_DOCS_URL, MARKET_STALE_AFTER_MS.usgs),
        snapshot,
      }),
    )
    .catch((error: unknown) => {
      if (terminalMarketCache?.promise === promise) terminalMarketCache = null;
      throw error;
    });
  terminalMarketCache = { at: nowMs, promise };
  return promise;
}

export function clearTerminalMarketCache(): void {
  terminalMarketCache = null;
}

// Re-exported so UI code can show the same age format as the freshness label.
export { fmtAge };
