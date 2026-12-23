// Live environment, hazard and space-weather data for the static site.
//
// Every source here is a keyless public API that allows direct browser
// fetches (CORS `*`):
//   - NASA EONET v3 open natural events (wildfires, storms, volcanoes, ice, ...)
//   - GDACS global disaster alerts (earthquakes, cyclones, floods, volcanoes,
//     wildfires, droughts) with their published alert level
//   - NOAA SWPC space weather products (3-hour planetary K index, Dst, solar
//     wind speed and magnetic field, F10.7 flux, alerts)
//   - Open-Meteo current weather and air quality at a given point
//
// Every result carries its real source, observation time and freshness label.
// Missing values stay null and failures stay visible; nothing is invented.

import { assessFreshness, type Freshness, type MarketSourceResult } from './marketLive';

const MINUTE_MS = 60_000;
const HOUR_MS = 3_600_000;

/** Age limits before an environment source is labelled STALE instead of LIVE. */
export const ENVIRONMENT_STALE_AFTER_MS = {
  /** EONET updates event geometry about once a day. */
  eonet: 48 * HOUR_MS,
  /** GDACS re-evaluates alerts continuously. */
  gdacs: 24 * HOUR_MS,
  /** Kp is a 3-hour index; solar wind updates every minute. Allow a full bucket plus delay. */
  space: 6 * HOUR_MS,
  /** Open-Meteo current conditions update every 15 minutes, air quality hourly. */
  weather: 2 * HOUR_MS,
} as const;

export const EONET_SOURCE_URL = 'https://eonet.gsfc.nasa.gov/';
export const EONET_DOCS_URL = 'https://eonet.gsfc.nasa.gov/api/v3';
export const EONET_URL = 'https://eonet.gsfc.nasa.gov/api/v3/events?status=open&limit=300';

export const GDACS_SOURCE_URL = 'https://www.gdacs.org/';
export const GDACS_DOCS_URL = 'https://www.gdacs.org/Knowledge/API.aspx';
export const GDACS_URL =
  'https://www.gdacs.org/gdacsapi/api/events/geteventlist/SEARCH?eventlist=EQ,TC,FL,VO,WF,DR';

export const SWPC_SOURCE_URL = 'https://www.swpc.noaa.gov/';
export const SWPC_ALERTS_PAGE_URL = 'https://www.swpc.noaa.gov/products/alerts-watches-and-warnings';
export const SWPC_KP_URL = 'https://services.swpc.noaa.gov/products/noaa-planetary-k-index.json';
export const SWPC_DST_URL = 'https://services.swpc.noaa.gov/products/kyoto-dst.json';
export const SWPC_SPEED_URL = 'https://services.swpc.noaa.gov/products/summary/solar-wind-speed.json';
export const SWPC_MAG_URL = 'https://services.swpc.noaa.gov/products/summary/solar-wind-mag-field.json';
export const SWPC_FLUX_URL = 'https://services.swpc.noaa.gov/products/summary/10cm-flux.json';
export const SWPC_ALERTS_URL = 'https://services.swpc.noaa.gov/products/alerts.json';

export const OPEN_METEO_SOURCE_URL = 'https://open-meteo.com/';
export const OPEN_METEO_WEATHER_URL = 'https://api.open-meteo.com/v1/forecast';
export const OPEN_METEO_AIR_URL = 'https://air-quality-api.open-meteo.com/v1/air-quality';

export const MAX_NATURAL_EVENTS = 300;
export const MAX_DISASTER_ALERTS = 200;
export const MAX_KP_SAMPLES = 80;
export const MAX_SPACE_ALERTS = 15;

export type DisasterAlertLevel = 'red' | 'orange' | 'green' | 'unknown';

export const GDACS_EVENT_LABELS: Record<string, string> = {
  EQ: 'Earthquake',
  TC: 'Tropical cyclone',
  FL: 'Flood',
  VO: 'Volcano',
  WF: 'Wildfire',
  DR: 'Drought',
  ST: 'Severe storm',
};

/* ------------------------------------------------------------------------ */
/* Parsing helpers                                                           */
/* ------------------------------------------------------------------------ */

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

function describeError(error: unknown): string {
  if (error instanceof DOMException && error.name === 'AbortError') return 'request timed out';
  if (error instanceof Error) return error.message;
  return String(error);
}

/**
 * Parse a timestamp as UTC epoch ms. Accepts ISO strings with or without a
 * zone and the space-separated NOAA format (`2026-12-23 13:33:48.800`).
 */
export function parseUtcMs(value: unknown): number | null {
  if (typeof value !== 'string') return null;
  let clean = value.trim().replace(' ', 'T');
  if (!clean) return null;
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?$/.test(clean)) clean += 'Z';
  const ms = Date.parse(clean);
  return Number.isFinite(ms) ? ms : null;
}

function validLatLon(lat: number | null, lon: number | null): boolean {
  return lat !== null && lon !== null && lat >= -90 && lat <= 90 && lon >= -180 && lon <= 180;
}

async function requestJson(url: string, timeoutMs = 15_000): Promise<unknown> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    let response: Response;
    try {
      response = await fetch(url, {
        method: 'GET',
        headers: { Accept: 'application/json' },
        cache: 'no-store',
        signal: controller.signal,
      });
    } catch (error) {
      throw new Error(`fetch failed: ${describeError(error)}`);
    }
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    try {
      return (await response.json()) as unknown;
    } catch {
      throw new Error('invalid JSON response');
    }
  } finally {
    clearTimeout(timer);
  }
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

function freshnessFor(
  observedAt: number | null,
  nowMs: number,
  staleAfterMs: number,
  hasData: boolean,
): Freshness {
  if (!hasData) return emptyFreshness(staleAfterMs);
  return assessFreshness(observedAt, nowMs, staleAfterMs);
}

function failureResult<T>(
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

function maxTime(values: Array<number | null | undefined>): number | null {
  let max: number | null = null;
  for (const value of values) {
    if (typeof value === 'number' && Number.isFinite(value) && (max === null || value > max)) max = value;
  }
  return max;
}

/* ------------------------------------------------------------------------ */
/* NASA EONET natural events                                                 */
/* ------------------------------------------------------------------------ */

export interface NaturalEvent {
  id: string;
  title: string;
  category_id: string;
  category_label: string;
  /** Time of the newest Point geometry in the event (epoch ms), if dated. */
  observed_at: number | null;
  lat: number;
  lon: number;
  magnitude: number | null;
  magnitude_unit: string | null;
  event_url: string | null;
  source_name: string | null;
  source_url: string | null;
}

/**
 * Map EONET v3 events to one row per event using the newest Point geometry.
 * Events without a valid Point position are dropped (polygons are not
 * converted to guessed points); invalid rows are dropped, never invented.
 */
export function mapEonetEvents(raw: unknown): NaturalEvent[] {
  const events = asRecord(raw).events;
  if (!Array.isArray(events)) return [];
  const out: NaturalEvent[] = [];
  const seen = new Set<string>();
  for (const entry of events) {
    if (out.length >= MAX_NATURAL_EVENTS) break;
    const ev = asRecord(entry);
    const id = text(ev.id);
    if (!id || seen.has(id)) continue;
    let latest: {
      at: number | null;
      lon: number;
      lat: number;
      magnitude: number | null;
      unit: string | null;
    } | null = null;
    const geometries = Array.isArray(ev.geometry) ? ev.geometry : [];
    for (const item of geometries) {
      const geo = asRecord(item);
      const type = text(geo.type);
      if (type && type !== 'Point') continue;
      const coords = Array.isArray(geo.coordinates) ? geo.coordinates : [];
      const lon = finite(coords[0]);
      const lat = finite(coords[1]);
      if (!validLatLon(lat, lon)) continue;
      const at = parseUtcMs(geo.date);
      const magnitude = finite(geo.magnitudeValue);
      const unit = text(geo.magnitudeUnit) || null;
      const candidate = { at, lon: lon as number, lat: lat as number, magnitude, unit };
      if (!latest || (at ?? 0) > (latest.at ?? 0)) latest = candidate;
    }
    if (!latest) continue;
    const categories = Array.isArray(ev.categories) ? ev.categories : [];
    const category = asRecord(categories[0]);
    const sources = Array.isArray(ev.sources) ? ev.sources : [];
    const source = asRecord(sources[0]);
    seen.add(id);
    out.push({
      id,
      title: text(ev.title).slice(0, 160) || id,
      category_id: text(category.id) || 'other',
      category_label: text(category.title) || 'Other',
      observed_at: latest.at,
      lat: latest.lat,
      lon: latest.lon,
      magnitude: latest.magnitude,
      magnitude_unit: latest.unit,
      event_url: httpUrl(text(ev.link)),
      source_name: text(source.id) || null,
      source_url: httpUrl(text(source.url)),
    });
  }
  return out.sort(
    (a, b) => (b.observed_at ?? 0) - (a.observed_at ?? 0) || a.title.localeCompare(b.title),
  );
}

export async function fetchEonetEvents(
  nowMs = Date.now(),
): Promise<MarketSourceResult<NaturalEvent[]>> {
  const source = 'nasa_eonet';
  const sourceName = 'NASA EONET open natural events';
  const staleAfter = ENVIRONMENT_STALE_AFTER_MS.eonet;
  try {
    const raw = await requestJson(EONET_URL, 20_000);
    const data = mapEonetEvents(raw);
    const observedAt = maxTime(data.map((event) => event.observed_at));
    return {
      status: 'ok',
      data,
      error: null,
      source,
      source_name: sourceName,
      source_url: EONET_SOURCE_URL,
      fetched_at: nowMs,
      observed_at: data.length > 0 ? observedAt : null,
      freshness: freshnessFor(observedAt, nowMs, staleAfter, data.length > 0),
    };
  } catch (error) {
    return failureResult(source, sourceName, EONET_SOURCE_URL, staleAfter, error);
  }
}

/* ------------------------------------------------------------------------ */
/* GDACS global disaster alerts                                              */
/* ------------------------------------------------------------------------ */

export interface DisasterAlert {
  id: string;
  event_type: string;
  event_label: string;
  name: string;
  alert_level: DisasterAlertLevel;
  alert_score: number | null;
  country: string | null;
  lat: number;
  lon: number;
  from_at: number | null;
  to_at: number | null;
  modified_at: number | null;
  report_url: string | null;
  source: string | null;
}

const ALERT_ORDER: Record<DisasterAlertLevel, number> = {
  red: 0,
  orange: 1,
  green: 2,
  unknown: 3,
};

export function gdacsAlertLevel(value: unknown): DisasterAlertLevel {
  const level = text(value).toLowerCase();
  return level === 'red' || level === 'orange' || level === 'green' ? level : 'unknown';
}

/** Map GDACS GeoJSON features to point alerts, sorted red, orange, green. */
export function mapGdacsAlerts(raw: unknown): DisasterAlert[] {
  const features = asRecord(raw).features;
  if (!Array.isArray(features)) return [];
  const out: DisasterAlert[] = [];
  const seen = new Set<string>();
  for (const entry of features) {
    if (out.length >= MAX_DISASTER_ALERTS) break;
    const feature = asRecord(entry);
    const props = asRecord(feature.properties);
    const geometry = asRecord(feature.geometry);
    const eventType = text(props.eventtype).toUpperCase();
    if (!/^[A-Z]{2}$/.test(eventType)) continue;
    const coords = Array.isArray(geometry.coordinates) ? geometry.coordinates : [];
    const lon = finite(coords[0]);
    const lat = finite(coords[1]);
    if (!validLatLon(lat, lon)) continue;
    const eventId = finite(props.eventid);
    const episodeId = finite(props.episodeid);
    const id = `${eventType}-${eventId ?? '?'}-${episodeId ?? '?'}`;
    if (seen.has(id)) continue;
    const urls = asRecord(props.url);
    const name = text(props.name) || text(props.description) || `${GDACS_EVENT_LABELS[eventType] ?? eventType} alert`;
    seen.add(id);
    out.push({
      id,
      event_type: eventType,
      event_label: GDACS_EVENT_LABELS[eventType] ?? eventType,
      name: name.slice(0, 200),
      alert_level: gdacsAlertLevel(props.alertlevel),
      alert_score: finite(props.alertscore),
      country: text(props.country) || null,
      lat: lat as number,
      lon: lon as number,
      from_at: parseUtcMs(props.fromdate),
      to_at: parseUtcMs(props.todate),
      modified_at: parseUtcMs(props.datemodified),
      report_url: httpUrl(text(urls.report)),
      source: text(props.source) || null,
    });
  }
  return out.sort(
    (a, b) =>
      ALERT_ORDER[a.alert_level] - ALERT_ORDER[b.alert_level] ||
      (b.modified_at ?? 0) - (a.modified_at ?? 0) ||
      a.name.localeCompare(b.name),
  );
}

export async function fetchGdacsAlerts(
  nowMs = Date.now(),
): Promise<MarketSourceResult<DisasterAlert[]>> {
  const source = 'gdacs';
  const sourceName = 'GDACS global disaster alerts';
  const staleAfter = ENVIRONMENT_STALE_AFTER_MS.gdacs;
  try {
    const raw = await requestJson(GDACS_URL, 25_000);
    const data = mapGdacsAlerts(raw);
    const observedAt = maxTime(data.map((alert) => alert.modified_at));
    return {
      status: 'ok',
      data,
      error: null,
      source,
      source_name: sourceName,
      source_url: GDACS_SOURCE_URL,
      fetched_at: nowMs,
      observed_at: data.length > 0 ? observedAt : null,
      freshness: freshnessFor(observedAt, nowMs, staleAfter, data.length > 0),
    };
  } catch (error) {
    return failureResult(source, sourceName, GDACS_SOURCE_URL, staleAfter, error);
  }
}

export interface HazardOverview {
  generated_at: number;
  eonet: MarketSourceResult<NaturalEvent[]>;
  gdacs: MarketSourceResult<DisasterAlert[]>;
}

/** Fetch both hazard feeds; one failing source never drops the other. */
export async function fetchHazardOverview(nowMs = Date.now()): Promise<HazardOverview> {
  const [eonet, gdacs] = await Promise.all([fetchEonetEvents(nowMs), fetchGdacsAlerts(nowMs)]);
  return { generated_at: nowMs, eonet, gdacs };
}

/* ------------------------------------------------------------------------ */
/* NOAA SWPC space weather                                                   */
/* ------------------------------------------------------------------------ */

export interface KpSample {
  at: number;
  kp: number;
  a_running: number | null;
  station_count: number | null;
}

export interface SpaceWeatherAlert {
  product_id: string;
  issued_at: number | null;
  headline: string;
  detail: string;
}

export interface SpaceWeather {
  /** Three-hour planetary K index samples, oldest first. */
  kp: KpSample[];
  latest_kp: KpSample | null;
  dst: { value: number; at: number } | null;
  solar_wind: {
    speed_km_s: number | null;
    speed_at: number | null;
    bt_nt: number | null;
    bz_gsm_nt: number | null;
    mag_at: number | null;
  };
  flux: { sfu: number; at: number } | null;
  alerts: SpaceWeatherAlert[];
  /** Names of sub-feeds that failed while other sub-feeds returned data. */
  warnings: string[];
}

export function mapSwpcKp(raw: unknown): KpSample[] {
  if (!Array.isArray(raw)) return [];
  const rows: KpSample[] = [];
  for (const entry of raw) {
    const row = asRecord(entry);
    const kp = finite(row.Kp);
    const at = parseUtcMs(row.time_tag);
    if (kp === null || kp < 0 || kp > 20 || at === null) continue;
    rows.push({
      at,
      kp,
      a_running: finite(row.a_running),
      station_count: finite(row.station_count),
    });
  }
  rows.sort((a, b) => a.at - b.at);
  return rows.slice(-MAX_KP_SAMPLES);
}

export function mapSwpcDst(raw: unknown): { value: number; at: number } | null {
  if (!Array.isArray(raw)) return null;
  let best: { value: number; at: number } | null = null;
  for (const entry of raw) {
    const row = asRecord(entry);
    const value = finite(row.dst);
    const at = parseUtcMs(row.time_tag);
    if (value === null || at === null) continue;
    if (!best || at >= best.at) best = { value, at };
  }
  return best;
}

export function mapSwpcSpeed(raw: unknown): { value: number; at: number } | null {
  if (!Array.isArray(raw)) return null;
  let best: { value: number; at: number } | null = null;
  for (const entry of raw) {
    const row = asRecord(entry);
    const value = finite(row.proton_speed);
    const at = parseUtcMs(row.time_tag);
    if (value === null || value < 0 || at === null) continue;
    if (!best || at >= best.at) best = { value, at };
  }
  return best;
}

export function mapSwpcMag(
  raw: unknown,
): { bt_nt: number | null; bz_gsm_nt: number | null; at: number } | null {
  if (!Array.isArray(raw)) return null;
  let best: { bt_nt: number | null; bz_gsm_nt: number | null; at: number } | null = null;
  for (const entry of raw) {
    const row = asRecord(entry);
    const at = parseUtcMs(row.time_tag);
    if (at === null) continue;
    const bt = finite(row.bt);
    const bz = finite(row.bz_gsm);
    if (bt === null && bz === null) continue;
    if (!best || at >= best.at) best = { bt_nt: bt, bz_gsm_nt: bz, at };
  }
  return best;
}

export function mapSwpcFlux(raw: unknown): { sfu: number; at: number } | null {
  if (!Array.isArray(raw)) return null;
  let best: { sfu: number; at: number } | null = null;
  for (const entry of raw) {
    const row = asRecord(entry);
    const value = finite(row.flux);
    const at = parseUtcMs(row.time_tag);
    if (value === null || value <= 0 || at === null) continue;
    if (!best || at >= best.at) best = { sfu: value, at };
  }
  return best;
}

function alertHeadline(message: string, productId: string): string {
  for (const line of message.split(/\r?\n/)) {
    const clean = line.trim();
    if (/^(WARNING|WATCH|ALERT|SUMMARY|CANCEL|EXTENDED WARNING|EXTENDED ALERT)\b/i.test(clean)) {
      return clean.slice(0, 160);
    }
  }
  return productId || 'Space weather message';
}

export function mapSwpcAlerts(raw: unknown, limit = MAX_SPACE_ALERTS): SpaceWeatherAlert[] {
  if (!Array.isArray(raw)) return [];
  const rows: SpaceWeatherAlert[] = [];
  for (const entry of raw) {
    const row = asRecord(entry);
    const productId = text(row.product_id);
    const message = text(row.message);
    if (!message) continue;
    const issuedAt = parseUtcMs(row.issue_datetime);
    rows.push({
      product_id: productId || 'SWPC',
      issued_at: issuedAt,
      headline: alertHeadline(message, productId),
      detail: message.replace(/\r\n/g, '\n').slice(0, 900),
    });
  }
  rows.sort((a, b) => (b.issued_at ?? 0) - (a.issued_at ?? 0));
  return rows.slice(0, Math.max(0, limit));
}

/** NOAA geomagnetic storm scale label for a planetary Kp value (as published by SWPC). */
export function kpScaleLabel(kp: number | null): string {
  if (kp === null || !Number.isFinite(kp)) return '—';
  if (kp >= 9) return 'G5 · EXTREME STORM';
  if (kp >= 8) return 'G4 · SEVERE STORM';
  if (kp >= 7) return 'G3 · STRONG STORM';
  if (kp >= 6) return 'G2 · MODERATE STORM';
  if (kp >= 5) return 'G1 · MINOR STORM';
  return 'BELOW STORM THRESHOLD (KP < 5)';
}

export async function fetchSpaceWeather(
  nowMs = Date.now(),
): Promise<MarketSourceResult<SpaceWeather>> {
  const source = 'noaa_swpc';
  const sourceName = 'NOAA SWPC space weather';
  const staleAfter = ENVIRONMENT_STALE_AFTER_MS.space;
  const jobs: Array<{ id: string; label: string; url: string; timeout: number }> = [
    { id: 'kp', label: 'Kp index', url: SWPC_KP_URL, timeout: 12_000 },
    { id: 'dst', label: 'Dst index', url: SWPC_DST_URL, timeout: 12_000 },
    { id: 'speed', label: 'solar wind speed', url: SWPC_SPEED_URL, timeout: 12_000 },
    { id: 'mag', label: 'magnetic field', url: SWPC_MAG_URL, timeout: 12_000 },
    { id: 'flux', label: 'F10.7 flux', url: SWPC_FLUX_URL, timeout: 12_000 },
    { id: 'alerts', label: 'alerts', url: SWPC_ALERTS_URL, timeout: 15_000 },
  ];
  const settled = await Promise.allSettled(jobs.map((job) => requestJson(job.url, job.timeout)));
  const value = (index: number): unknown =>
    settled[index].status === 'fulfilled' ? settled[index].value : null;
  const warnings: string[] = [];
  let failures = 0;
  settled.forEach((result, index) => {
    if (result.status === 'rejected') {
      failures += 1;
      warnings.push(`${jobs[index].label}: ${describeError(result.reason)}`);
    }
  });
  if (failures === jobs.length) {
    return failureResult(source, sourceName, SWPC_SOURCE_URL, staleAfter, new Error(warnings[0] ?? 'all SWPC requests failed'));
  }

  const kp = mapSwpcKp(value(0));
  const latestKp = kp.length > 0 ? kp[kp.length - 1] : null;
  const dst = mapSwpcDst(value(1));
  const speed = mapSwpcSpeed(value(2));
  const mag = mapSwpcMag(value(3));
  const flux = mapSwpcFlux(value(4));
  const alerts = mapSwpcAlerts(value(5));
  const data: SpaceWeather = {
    kp,
    latest_kp: latestKp,
    dst,
    solar_wind: {
      speed_km_s: speed?.value ?? null,
      speed_at: speed?.at ?? null,
      bt_nt: mag?.bt_nt ?? null,
      bz_gsm_nt: mag?.bz_gsm_nt ?? null,
      mag_at: mag?.at ?? null,
    },
    flux,
    alerts,
    warnings,
  };
  const observedAt = maxTime([
    latestKp?.at,
    dst?.at,
    speed?.at,
    mag?.at,
    flux?.at,
    alerts[0]?.issued_at,
  ]);
  const hasData =
    kp.length > 0 || dst !== null || speed !== null || mag !== null || flux !== null || alerts.length > 0;
  return {
    status: 'ok',
    data,
    error: null,
    source,
    source_name: sourceName,
    source_url: SWPC_SOURCE_URL,
    fetched_at: nowMs,
    observed_at: hasData ? observedAt : null,
    freshness: freshnessFor(observedAt, nowMs, staleAfter, hasData),
  };
}

/* ------------------------------------------------------------------------ */
/* Open-Meteo current weather and air quality at a point                     */
/* ------------------------------------------------------------------------ */

export interface OpenMeteoWeather {
  temperature_c: number | null;
  apparent_c: number | null;
  humidity_pct: number | null;
  precipitation_mm: number | null;
  cloud_cover_pct: number | null;
  wind_speed_kmh: number | null;
  wind_gusts_kmh: number | null;
  wind_direction_deg: number | null;
  weather_code: number | null;
  observed_at: number | null;
}

export interface AirQuality {
  pm2_5: number | null;
  pm10: number | null;
  european_aqi: number | null;
  observed_at: number | null;
}

export interface CountryWeather {
  weather: OpenMeteoWeather | null;
  air: AirQuality | null;
  weather_error: string | null;
  air_error: string | null;
  warnings: string[];
}

const WEATHER_FIELDS =
  'temperature_2m,relative_humidity_2m,apparent_temperature,precipitation,weather_code,cloud_cover,wind_speed_10m,wind_direction_10m,wind_gusts_10m';

export function openMeteoWeatherUrl(lat: number, lon: number): string {
  return `${OPEN_METEO_WEATHER_URL}?latitude=${lat.toFixed(4)}&longitude=${lon.toFixed(4)}&current=${WEATHER_FIELDS}&timezone=UTC`;
}

export function openMeteoAirUrl(lat: number, lon: number): string {
  return `${OPEN_METEO_AIR_URL}?latitude=${lat.toFixed(4)}&longitude=${lon.toFixed(4)}&current=pm2_5,pm10,european_aqi&timezone=UTC`;
}

export function mapOpenMeteoWeather(raw: unknown): OpenMeteoWeather | null {
  const current = asRecord(asRecord(raw).current);
  if (Object.keys(current).length === 0) return null;
  const row: OpenMeteoWeather = {
    temperature_c: finite(current.temperature_2m),
    apparent_c: finite(current.apparent_temperature),
    humidity_pct: finite(current.relative_humidity_2m),
    precipitation_mm: finite(current.precipitation),
    cloud_cover_pct: finite(current.cloud_cover),
    wind_speed_kmh: finite(current.wind_speed_10m),
    wind_gusts_kmh: finite(current.wind_gusts_10m),
    wind_direction_deg: finite(current.wind_direction_10m),
    weather_code: finite(current.weather_code),
    observed_at: parseUtcMs(current.time),
  };
  const values = [
    row.temperature_c,
    row.apparent_c,
    row.humidity_pct,
    row.precipitation_mm,
    row.cloud_cover_pct,
    row.wind_speed_kmh,
    row.wind_gusts_kmh,
    row.wind_direction_deg,
    row.weather_code,
  ];
  return values.some((value) => value !== null) ? row : null;
}

export function mapOpenMeteoAir(raw: unknown): AirQuality | null {
  const current = asRecord(asRecord(raw).current);
  if (Object.keys(current).length === 0) return null;
  const row: AirQuality = {
    pm2_5: finite(current.pm2_5),
    pm10: finite(current.pm10),
    european_aqi: finite(current.european_aqi),
    observed_at: parseUtcMs(current.time),
  };
  return row.pm2_5 !== null || row.pm10 !== null || row.european_aqi !== null ? row : null;
}

/** WMO weather interpretation code label as published by Open-Meteo. */
export function weatherCodeLabel(code: number | null): string {
  if (code === null || !Number.isFinite(code)) return '—';
  switch (Math.trunc(code)) {
    case 0:
      return 'Clear sky';
    case 1:
      return 'Mainly clear';
    case 2:
      return 'Partly cloudy';
    case 3:
      return 'Overcast';
    case 45:
      return 'Fog';
    case 48:
      return 'Depositing rime fog';
    case 51:
      return 'Light drizzle';
    case 53:
      return 'Moderate drizzle';
    case 55:
      return 'Dense drizzle';
    case 56:
      return 'Light freezing drizzle';
    case 57:
      return 'Dense freezing drizzle';
    case 61:
      return 'Slight rain';
    case 63:
      return 'Moderate rain';
    case 65:
      return 'Heavy rain';
    case 66:
      return 'Light freezing rain';
    case 67:
      return 'Heavy freezing rain';
    case 71:
      return 'Slight snow fall';
    case 73:
      return 'Moderate snow fall';
    case 75:
      return 'Heavy snow fall';
    case 77:
      return 'Snow grains';
    case 80:
      return 'Slight rain showers';
    case 81:
      return 'Moderate rain showers';
    case 82:
      return 'Violent rain showers';
    case 85:
      return 'Slight snow showers';
    case 86:
      return 'Heavy snow showers';
    case 95:
      return 'Thunderstorm';
    case 96:
      return 'Thunderstorm with slight hail';
    case 99:
      return 'Thunderstorm with heavy hail';
    default:
      return `WMO code ${Math.trunc(code)}`;
  }
}

/**
 * Fetch current weather and air quality at one point. A failure of one API
 * keeps the other's real values and reports the failed part in `warnings`.
 */
export async function fetchCountryWeather(
  latitude: number,
  longitude: number,
  nowMs = Date.now(),
): Promise<MarketSourceResult<CountryWeather>> {
  const source = 'open_meteo';
  const sourceName = 'Open-Meteo (weather + air quality at label point)';
  const staleAfter = ENVIRONMENT_STALE_AFTER_MS.weather;
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude) || latitude < -90 || latitude > 90 || longitude < -180 || longitude > 180) {
    return failureResult(source, sourceName, OPEN_METEO_SOURCE_URL, staleAfter, new Error('invalid point coordinates'));
  }
  const [weatherRes, airRes] = await Promise.allSettled([
    requestJson(openMeteoWeatherUrl(latitude, longitude), 12_000),
    requestJson(openMeteoAirUrl(latitude, longitude), 12_000),
  ]);
  const warnings: string[] = [];
  let weather: OpenMeteoWeather | null = null;
  let air: AirQuality | null = null;
  let weatherError: string | null = null;
  let airError: string | null = null;
  if (weatherRes.status === 'fulfilled') {
    weather = mapOpenMeteoWeather(weatherRes.value);
    if (!weather) {
      weatherError = 'weather response has no current values';
      warnings.push(`weather: ${weatherError}`);
    }
  } else {
    weatherError = describeError(weatherRes.reason);
    warnings.push(`weather: ${weatherError}`);
  }
  if (airRes.status === 'fulfilled') {
    air = mapOpenMeteoAir(airRes.value);
    if (!air) {
      airError = 'air-quality response has no current values';
      warnings.push(`air quality: ${airError}`);
    }
  } else {
    airError = describeError(airRes.reason);
    warnings.push(`air quality: ${airError}`);
  }
  if (!weather && !air) {
    return failureResult(source, sourceName, OPEN_METEO_SOURCE_URL, staleAfter, new Error(warnings[0] ?? 'weather and air-quality requests failed'));
  }
  const observedAt = maxTime([weather?.observed_at, air?.observed_at]);
  return {
    status: 'ok',
    data: { weather, air, weather_error: weatherError, air_error: airError, warnings },
    error: null,
    source,
    source_name: sourceName,
    source_url: OPEN_METEO_SOURCE_URL,
    fetched_at: nowMs,
    observed_at: observedAt,
    freshness: freshnessFor(observedAt, nowMs, staleAfter, true),
  };
}
