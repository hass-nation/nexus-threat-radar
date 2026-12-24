// Merged country situation and global event timeline.
//
// Pure builders over data already loaded in the browser: USGS quakes, GDACS
// alerts, NASA EONET events, IODA outages, BGP events, snapshot news,
// Open-Meteo weather, NOAA SWPC space weather, PortWatch chokepoints and
// Digitraffic vessels. Rows keep their real source and time; nothing is
// estimated, scored or invented, and undated rows sort to the end.

import {
  NEARBY_CHOKEPOINT_RADIUS_KM,
  NEARBY_QUAKE_RADIUS_KM,
  countryDisplayName,
  haversineKm,
} from './countryBrief';
import { getCountryCenter, getCountryName, pickCountryAt } from './countryGeometry';
import {
  OPEN_METEO_SOURCE_URL,
  SWPC_ALERTS_PAGE_URL,
  SWPC_SOURCE_URL,
  kpScaleLabel,
  weatherCodeLabel,
  type CountryWeather,
  type DisasterAlert,
  type HazardOverview,
  type NaturalEvent,
  type SpaceWeather,
  type SpaceWeatherAlert,
} from './environment';
import {
  fmtUtcCompact,
  formatNumber,
  humanToken,
  isHttpUrl,
  parseTimeMs,
  summarizeBgpEvent,
} from './format';
import {
  DIGITRAFFIC_DOCS_URL,
  PORTWATCH_DOCS_URL,
  VESSEL_CLASS_LABELS,
  localNewsForCountry,
  type ChokepointTransit,
  type EarthquakeEvent,
  type MarketOverview,
  type MarketSourceResult,
  type SnapshotNewsItem,
  type VesselClass,
  type VesselPosition,
} from './marketLive';
import type { BgpEvent, Outage, Overview } from './types';
import type { CountryAssociation } from './correlation';

export const SITUATION_SOURCES = [
  'quake',
  'gdacs',
  'eonet',
  'outage',
  'bgp',
  'news',
  'weather',
  'space',
  'chokepoint',
  'vessel',
] as const;

export type SituationSource = (typeof SITUATION_SOURCES)[number];

export const SITUATION_FILTERS = ['all', ...SITUATION_SOURCES] as const;
export type SituationFilter = (typeof SITUATION_FILTERS)[number];

export const SITUATION_FILTER_LABELS: Record<SituationFilter, string> = {
  all: 'ALL',
  quake: 'QUAKES',
  gdacs: 'GDACS',
  eonet: 'EONET',
  outage: 'OUTAGES',
  bgp: 'BGP',
  news: 'NEWS',
  weather: 'WEATHER',
  space: 'SPACE',
  chokepoint: 'PORTS',
  vessel: 'AIS',
};

export const SITUATION_SOURCE_LABELS: Record<SituationSource, string> = {
  quake: 'USGS EARTHQUAKES',
  gdacs: 'GDACS ALERTS',
  eonet: 'NASA EONET',
  outage: 'IODA OUTAGES',
  bgp: 'BGP EVENTS',
  news: 'NEWS SNAPSHOT',
  weather: 'OPEN-METEO',
  space: 'NOAA SWPC',
  chokepoint: 'IMF PORTWATCH',
  vessel: 'DIGITRAFFIC AIS',
};

export type SituationTone = 'green' | 'amber' | 'red' | 'cyan' | 'dim';
/** local = tied to the selected country; nearby = within radius of its label point; global = context. */
export type SituationScope = 'local' | 'nearby' | 'global';

export interface SituationEvent {
  id: string;
  source: SituationSource;
  /** Short badge text, from source fields (for example M5.3, RED, BGP). */
  badge: string;
  tone: SituationTone;
  /** Epoch ms, or null when the source row has no usable time. */
  time: number | null;
  title: string;
  detail: string;
  url: string | null;
  scope: SituationScope;
  /** ISO alpha-2 code when the row can be tied to a country, otherwise null. */
  cc: string | null;
  /** Explicit, traceable country attribution for co-occurrence analysis. */
  associations?: CountryAssociation[];
}

/** A source cap that hid rows in this view, with the real rows available. */
export interface SituationLimit {
  label: string;
  shown: number;
  available: number;
}

export interface SituationResult {
  events: SituationEvent[];
  counts: Record<SituationSource, number>;
  /** Per-source caps applied in this view (shown < available). */
  limits: SituationLimit[];
  /** Names of loaded feeds that returned an error or a missing payload. */
  issues: string[];
}

export interface SituationInput {
  /** ISO alpha-2 code for the country view; omit or null for the global timeline. */
  country?: string | null;
  overview: Overview | null;
  market: MarketOverview | null;
  hazards: HazardOverview | null;
  space: MarketSourceResult<SpaceWeather> | null;
  countryWeather?: MarketSourceResult<CountryWeather> | null;
  /** Country code the weather result belongs to (normally the selected country). */
  weatherCountry?: string | null;
}

/** Radius from the country label point for GDACS alerts and EONET events. */
export const SITUATION_HAZARD_RADIUS_KM = 1000;
/** Radius from the country label point for nearby Digitraffic vessels. */
export const SITUATION_VESSEL_RADIUS_KM = 1500;
export const SITUATION_NEARBY_QUAKE_LIMIT = 12;
export const SITUATION_NEARBY_CHOKEPOINT_LIMIT = 5;
export const SITUATION_NEARBY_VESSEL_LIMIT = 8;
export const SITUATION_COUNTRY_BGP_CONTEXT = 6;
export const SITUATION_COUNTRY_SPACE_ALERT_LIMIT = 5;
export const SITUATION_GLOBAL_BGP_LIMIT = 40;
export const SITUATION_COUNTRY_WORLD_NEWS_LIMIT = 10;

/* ------------------------------------------------------------------------ */
/* Small helpers                                                             */
/* ------------------------------------------------------------------------ */

type LatLon = { lat: number; lon: number };

function resultRows<T>(result: MarketSourceResult<T[]> | null | undefined): T[] {
  return result?.status === 'ok' && result.data ? result.data : [];
}

function okData<T>(result: MarketSourceResult<T> | null | undefined): T | null {
  return result?.status === 'ok' && result.data !== null && result.data !== undefined
    ? result.data
    : null;
}

function clip(value: string, max = 190): string {
  const clean = value.replace(/\s+/g, ' ').trim();
  if (clean.length <= max) return clean;
  return `${clean.slice(0, Math.max(1, max - 1)).trimEnd()}…`;
}

/** Epoch ms from an ms value, epoch-seconds value or ISO string; null when invalid. */
function timeOf(value: unknown): number | null {
  const raw = parseTimeMs(value);
  if (!Number.isFinite(raw) || raw <= 0) return null;
  // Values below 1e11 are epoch seconds (for example RIS/UNIX seconds).
  const ms = raw < 100_000_000_000 ? raw * 1000 : raw;
  return Number.isFinite(ms) && ms > 0 ? ms : null;
}

function validLatLon(lat: number | null | undefined, lon: number | null | undefined): boolean {
  return (
    typeof lat === 'number' &&
    typeof lon === 'number' &&
    Number.isFinite(lat) &&
    Number.isFinite(lon) &&
    lat >= -90 &&
    lat <= 90 &&
    lon >= -180 &&
    lon <= 180
  );
}

function countryAt(lat: number | null | undefined, lon: number | null | undefined): string | null {
  if (!validLatLon(lat, lon)) return null;
  try {
    return pickCountryAt(lat as number, lon as number);
  } catch {
    return null;
  }
}

function distanceFrom(
  center: LatLon | null,
  lat: number | null | undefined,
  lon: number | null | undefined,
): number | null {
  if (!center || !validLatLon(lat, lon)) return null;
  return Math.round(haversineKm(center.lat, center.lon, lat as number, lon as number));
}

function nearestWithin<T>(
  items: readonly T[],
  center: LatLon | null,
  point: (item: T) => { lat: number | null | undefined; lon: number | null | undefined },
  radiusKm: number,
  limit: number,
): { entries: Array<{ item: T; distance_km: number }>; total: number } {
  if (!center) return { entries: [], total: 0 };
  const out: Array<{ item: T; distance_km: number }> = [];
  for (const item of items) {
    const { lat, lon } = point(item);
    if (!validLatLon(lat, lon)) continue;
    const distance = haversineKm(center.lat, center.lon, lat as number, lon as number);
    if (distance > radiusKm) continue;
    out.push({ item, distance_km: Math.round(distance) });
  }
  out.sort((a, b) => a.distance_km - b.distance_km);
  return { entries: out.slice(0, Math.max(0, limit)), total: out.length };
}

/** True when a source result exists but carries no usable payload. */
function feedFailed(result: MarketSourceResult<unknown> | null | undefined): boolean {
  return result?.status === 'error' || result?.status === 'missing';
}

function recordLimit(
  limits: SituationLimit[],
  label: string,
  shown: number,
  available: number,
): void {
  if (available > shown) limits.push({ label, shown, available });
}

function isHttpLink(value: unknown): value is string {
  return typeof value === 'string' && isHttpUrl(value);
}

/* ------------------------------------------------------------------------ */
/* Country name matching                                                     */
/* ------------------------------------------------------------------------ */

function normalizePlaceName(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

/** Full-name variants used by alert and news feeds; never two-letter codes. */
const COUNTRY_ALIASES: Record<string, string[]> = {
  BA: ['Bosnia and Herzegovina'],
  CD: ['Democratic Republic of Congo', 'Democratic Republic of the Congo', 'DR Congo', 'Congo, Dem. Rep.'],
  CF: ['Central African Republic'],
  CN: ['China', 'People’s Republic of China', "People's Republic of China"],
  CG: ['Republic of the Congo', 'Republic of Congo'],
  CI: ["Cote d'Ivoire", 'Ivory Coast'],
  CV: ['Cape Verde'],
  CZ: ['Czech Republic'],
  DO: ['Dominican Republic'],
  GB: ['United Kingdom', 'Great Britain'],
  GQ: ['Equatorial Guinea'],
  IR: ['Islamic Republic of Iran'],
  KP: ["Democratic People's Republic of Korea", 'DPRK'],
  KR: ['Republic of Korea'],
  LA: ["Lao People's Democratic Republic", 'Lao PDR'],
  MD: ['Republic of Moldova'],
  MK: ['North Macedonia'],
  MM: ['Burma'],
  PS: ['State of Palestine'],
  RU: ['Russian Federation'],
  SS: ['South Sudan'],
  SY: ['Syrian Arab Republic'],
  SZ: ['Swaziland'],
  TL: ['East Timor'],
  TR: ['Turkiye'],
  TZ: ['United Republic of Tanzania'],
  US: ['United States'],
  VE: ['Bolivarian Republic of Venezuela'],
  VN: ['Viet Nam'],
};

function countryAliases(cc: string, name: string | null): string[] {
  const out = new Set<string>();
  const add = (value: string | null | undefined) => {
    const normalized = normalizePlaceName(value ?? '');
    if (normalized) out.add(normalized);
  };
  add(name);
  add(getCountryName(cc));
  for (const alias of COUNTRY_ALIASES[cc] ?? []) add(alias);
  return [...out];
}

/** Exact segment match for comma-separated lists such as GDACS `country`. */
function countryListMatches(text: string | null | undefined, aliases: readonly string[]): boolean {
  if (!text) return false;
  const parts = text.split(/[,;/]+/).map(normalizePlaceName).filter(Boolean);
  return parts.some((part) => aliases.includes(part));
}

/**
 * Whole-word phrase match for sentences (news titles, EONET titles) with
 * guards against compound names (Papua New Guinea, South Sudan, DR Congo,
 * American Samoa).
 */
function textMentionsCountry(text: string | null | undefined, aliases: readonly string[]): boolean {
  if (!text) return false;
  const haystack = ` ${normalizePlaceName(text)} `;
  for (const alias of aliases) {
    if (alias.length < 3) continue;
    let from = 0;
    while (from < haystack.length) {
      const index = haystack.indexOf(` ${alias} `, from);
      if (index < 0) break;
      const before = haystack.slice(0, index + 1).trim();
      const after = haystack.slice(index + alias.length + 2);
      let blocked = false;
      if (alias === 'congo') {
        blocked =
          /\b(democratic republic of( the)?|democratic republic|dem rep|dr)$/.test(before) ||
          /^(kinshasa|dem rep|democratic|dr)\b/.test(after);
      } else if (alias === 'republic of the congo' || alias === 'republic of congo') {
        blocked = /\bdemocratic$/.test(before);
      } else if (alias === 'guinea') {
        blocked = /\b(papua new|equatorial|new)$/.test(before) || after.startsWith('bissau');
      } else if (alias === 'sudan') {
        blocked = /\bsouth$/.test(before);
      } else if (alias === 'samoa') {
        blocked = /\bamerican$/.test(before);
      }
      if (!blocked) return true;
      from = index + 1;
    }
  }
  return false;
}

/* ------------------------------------------------------------------------ */
/* Event builders                                                            */
/* ------------------------------------------------------------------------ */

function makeQuakeEvent(
  event: EarthquakeEvent,
  distanceKm: number | null,
  scope: SituationScope,
): SituationEvent {
  const depth = event.depth_km !== null && Number.isFinite(event.depth_km)
    ? `${formatNumber(event.depth_km, 0)} km deep`
    : 'depth not stated';
  const detail = [
    depth,
    event.tsunami ? 'TSUNAMI FLAG' : '',
    distanceKm !== null ? `${distanceKm} km from label point` : '',
  ]
    .filter(Boolean)
    .join(' · ');
  return {
    id: `quake:${event.id}`,
    source: 'quake',
    badge: `M${event.magnitude.toFixed(1)}`,
    tone: event.tsunami || event.magnitude >= 6.5 ? 'red' : 'amber',
    time: timeOf(event.time),
    title: event.place,
    detail,
    url: isHttpLink(event.url) ? event.url : null,
    scope,
    cc: countryAt(event.lat, event.lon),
  };
}

function makeGdacsEvent(
  alert: DisasterAlert,
  distanceKm: number | null,
  scope: SituationScope,
): SituationEvent {
  const tone: SituationTone =
    alert.alert_level === 'red'
      ? 'red'
      : alert.alert_level === 'orange'
        ? 'amber'
        : alert.alert_level === 'green'
          ? 'green'
          : 'dim';
  const detail = [
    alert.event_label,
    alert.country ?? 'country not listed',
    alert.alert_score !== null ? `score ${formatNumber(alert.alert_score, 1)}` : '',
    distanceKm !== null ? `${distanceKm} km from label point` : '',
  ]
    .filter(Boolean)
    .join(' · ');
  return {
    id: `gdacs:${alert.id}`,
    source: 'gdacs',
    badge: alert.alert_level === 'unknown' ? 'GDACS' : alert.alert_level.toUpperCase(),
    tone,
    time: timeOf(alert.modified_at ?? alert.from_at ?? alert.to_at),
    title: alert.name,
    detail,
    url: isHttpLink(alert.report_url) ? alert.report_url : null,
    scope,
    cc: countryAt(alert.lat, alert.lon),
  };
}

function makeEonetEvent(
  event: NaturalEvent,
  distanceKm: number | null,
  scope: SituationScope,
): SituationEvent {
  const severe =
    event.category_id === 'wildfires' ||
    event.category_id === 'volcanoes' ||
    event.category_id === 'severeStorms';
  const detail = [
    event.category_label,
    event.magnitude !== null
      ? `${formatNumber(event.magnitude, 1)}${event.magnitude_unit ? ` ${event.magnitude_unit}` : ''}`
      : '',
    event.source_name ?? '',
    distanceKm !== null ? `${distanceKm} km from label point` : '',
  ]
    .filter(Boolean)
    .join(' · ');
  return {
    id: `eonet:${event.id}`,
    source: 'eonet',
    badge: 'EONET',
    tone: severe ? 'amber' : 'green',
    time: timeOf(event.observed_at),
    title: event.title,
    detail,
    url: isHttpLink(event.event_url) ? event.event_url : null,
    scope,
    cc: countryAt(event.lat, event.lon),
  };
}

function outageCountry(outage: Outage): string | null {
  for (const location of outage.locations) {
    const clean = location.trim().toUpperCase();
    if (/^[A-Z]{2}$/.test(clean)) return clean;
  }
  return null;
}

function makeOutageEvent(outage: Outage, scope: SituationScope): SituationEvent {
  const fallbackTitle = `${humanToken(outage.outage_cause) || 'Cause not stated'} · ${
    humanToken(outage.outage_type) || 'Type not stated'
  }`;
  const title = clip(outage.description?.trim() || fallbackTitle, 190);
  const detail = [
    outage.locations.length > 0 ? outage.locations.join(', ') : 'location not stated',
    outage.data_source ? `SRC ${outage.data_source}` : '',
    outage.end_date
      ? timeOf(outage.end_date) !== null
        ? `END ${fmtUtcCompact(timeOf(outage.end_date) as number)}`
        : 'END TIME UNKNOWN'
      : 'END NOT STATED / ONGOING',
  ]
    .filter(Boolean)
    .join(' · ');
  return {
    id: `outage:${outage.id}`,
    source: 'outage',
    badge: (humanToken(outage.event_type) || 'OUTAGE').toUpperCase().slice(0, 16),
    tone: 'amber',
    time: timeOf(outage.start_date),
    title,
    detail,
    url: isHttpLink(outage.linked_url) ? outage.linked_url : null,
    scope,
    cc: outageCountry(outage),
    associations: [...new Set(outage.locations.map(location => location.trim().toUpperCase()).filter(code => /^[A-Z]{2}$/.test(code)))].map(cc => ({ cc, basis: 'source-location-code' as const })),
  };
}

function bgpTime(event: BgpEvent): number | null {
  const record = event as Record<string, unknown>;
  for (const key of [
    'detected_ts',
    'min_ts',
    'started_ts',
    'start_time',
    'time',
    'max_ts',
    'observed_at',
    'ts',
    'timestamp',
  ]) {
    const ms = timeOf(record[key]);
    if (ms !== null) return ms;
  }
  return null;
}

function newestBgpEvents(events: readonly BgpEvent[], limit: number): BgpEvent[] {
  return events
    .map((event, index) => ({ event, index, time: bgpTime(event) }))
    .sort((a, b) => (b.time ?? -1) - (a.time ?? -1) || a.index - b.index)
    .slice(0, Math.max(0, limit))
    .map((entry) => entry.event);
}

function makeBgpEvent(event: BgpEvent, scope: SituationScope): SituationEvent {
  const record = event as Record<string, unknown>;
  const summary = summarizeBgpEvent(event);
  const category = summary.category.toLowerCase();
  const isAnnouncement = category === 'announcement' || record.event_type === 'UPDATE';
  const prefixes = Array.isArray(record.prefixes)
    ? record.prefixes.filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
    : [];
  const title = isAnnouncement && prefixes.length > 0
    ? clip(
        prefixes.length <= 2
          ? prefixes.join(', ')
          : `${prefixes.slice(0, 2).join(', ')} +${prefixes.length - 2} more`,
        120,
      )
    : summary.title;
  const lineText = summary.lines
    .filter((line) => line.label !== 'DETECTED' && line.label !== 'LATEST')
    .slice(0, 2)
    .map((line) => `${line.label} ${line.value}`)
    .join(' · ');
  const description = typeof record.description === 'string' ? record.description.trim() : '';
  const detail = clip(
    [description, lineText].filter(Boolean).join(' · ') ||
      summary.lines.map((line) => `${line.label} ${line.value}`).join(' · ') ||
      'BGP event row',
    200,
  );
  const tone: SituationTone =
    category === 'hijack' ? 'red' : category === 'leak' ? 'amber' : 'green';
  const badge = isAnnouncement ? 'BGP' : summary.category.toUpperCase().slice(0, 14);
  return {
    id: `bgp:${String(record.id ?? record.event_id ?? summary.title)}:${bgpTime(event) ?? 'undated'}`,
    source: 'bgp',
    badge,
    tone,
    time: bgpTime(event),
    title,
    detail,
    url: null,
    scope,
    cc: null,
  };
}

function makeNewsEvent(
  item: SnapshotNewsItem,
  scope: SituationScope,
  idPrefix: string,
  cc: string | null,
): SituationEvent | null {
  const title = item.title.trim();
  if (!title) return null;
  const detail = [item.source, item.domain ?? ''].filter(Boolean).join(' · ');
  return {
    id: `${idPrefix}:${item.id}`,
    source: 'news',
    badge: 'NEWS',
    tone: 'green',
    time: timeOf(item.published_at),
    title: clip(title, 180),
    detail,
    url: isHttpLink(item.url) ? item.url : null,
    scope,
    cc,
  };
}

function makeWeatherEvent(
  result: MarketSourceResult<CountryWeather> | null | undefined,
  cc: string | null,
  scope: SituationScope,
): SituationEvent | null {
  const data = okData(result);
  if (!data) return null;
  const weather = data.weather;
  const air = data.air;
  if (!weather && !air) return null;
  const title = weather
    ? `${weather.temperature_c !== null ? `${formatNumber(weather.temperature_c, 1)} °C` : 'Temperature —'} · ${weatherCodeLabel(weather.weather_code)}`
    : `Air quality AQI ${air?.european_aqi !== null && air?.european_aqi !== undefined ? formatNumber(air.european_aqi, 0) : '—'}`;
  const detailParts: string[] = [];
  if (weather) {
    if (weather.apparent_c !== null) detailParts.push(`Feels ${formatNumber(weather.apparent_c, 1)} °C`);
    if (weather.wind_speed_kmh !== null) detailParts.push(`Wind ${formatNumber(weather.wind_speed_kmh, 1)} km/h`);
    if (weather.humidity_pct !== null) detailParts.push(`Humidity ${formatNumber(weather.humidity_pct, 0)}%`);
    if (weather.precipitation_mm !== null) detailParts.push(`Precip ${formatNumber(weather.precipitation_mm, 1)} mm`);
  }
  if (air) {
    if (air.european_aqi !== null) detailParts.push(`AQI ${formatNumber(air.european_aqi, 0)}`);
    if (air.pm2_5 !== null) detailParts.push(`PM2.5 ${formatNumber(air.pm2_5, 1)}`);
  }
  detailParts.push(cc ? `Open-Meteo at ${cc} label point` : 'Open-Meteo at country label point');
  const observed = Math.max(
    weather?.observed_at ?? 0,
    air?.observed_at ?? 0,
    result?.observed_at ?? 0,
  );
  return {
    id: `weather:${cc ?? 'point'}:${observed || 'undated'}`,
    source: 'weather',
    badge: 'WEATHER',
    tone: 'green',
    time: timeOf(observed > 0 ? observed : result?.observed_at ?? null),
    title: clip(title, 160),
    detail: detailParts.join(' · '),
    url: OPEN_METEO_SOURCE_URL,
    scope,
    cc,
  };
}

function makeSpaceKpEvent(data: SpaceWeather): SituationEvent | null {
  const sample = data.latest_kp;
  if (!sample) return null;
  const tone: SituationTone = sample.kp >= 5 ? 'red' : sample.kp >= 4 ? 'amber' : 'green';
  return {
    id: `space:kp:${sample.at}`,
    source: 'space',
    badge: `KP ${sample.kp.toFixed(2)}`,
    tone,
    time: timeOf(sample.at),
    title: `Planetary K index ${sample.kp.toFixed(2)} · ${kpScaleLabel(sample.kp)}`,
    detail: '3-hour planetary K index · NOAA SWPC',
    url: SWPC_SOURCE_URL,
    scope: 'global',
    cc: null,
  };
}

function makeSpaceAlertEvent(alert: SpaceWeatherAlert): SituationEvent {
  const severe = /^(WARNING|ALERT|EXTENDED WARNING|EXTENDED ALERT)\b/i.test(alert.headline);
  return {
    id: `space:alert:${alert.product_id}:${alert.issued_at ?? alert.headline}`,
    source: 'space',
    badge: alert.product_id.slice(0, 14).toUpperCase(),
    tone: severe ? 'red' : 'amber',
    time: timeOf(alert.issued_at),
    title: clip(alert.headline, 180),
    detail: 'NOAA SWPC alert message',
    url: SWPC_ALERTS_PAGE_URL,
    scope: 'global',
    cc: null,
  };
}

function makeChokepointEvent(
  row: ChokepointTransit,
  distanceKm: number | null,
  scope: SituationScope,
): SituationEvent {
  const detail = [
    row.date ? `Daily count for ${row.date}` : 'Daily chokepoint count',
    distanceKm !== null ? `${distanceKm} km from label point` : '',
  ]
    .filter(Boolean)
    .join(' · ');
  return {
    id: `chokepoint:${row.portid}:${row.date}`,
    source: 'chokepoint',
    badge: 'PORTWATCH',
    tone: 'cyan',
    time: timeOf(row.observed_at ?? row.date),
    title: `${row.portname} · ${formatNumber(row.tanker_transits, 0)} tankers / ${formatNumber(row.total_transits, 0)} transits`,
    detail,
    url: PORTWATCH_DOCS_URL,
    scope,
    cc: countryAt(row.lat, row.lon),
  };
}

function vesselTone(vessel: VesselPosition): SituationTone {
  switch (vessel.vessel_class) {
    case 'tanker':
    case 'tug':
    case 'service':
      return 'amber';
    case 'cargo':
      return 'cyan';
    case 'passenger':
    case 'fishing':
    case 'pleasure':
      return 'green';
    default:
      return 'dim';
  }
}

function makeVesselEvent(
  vessel: VesselPosition,
  distanceKm: number | null,
  scope: SituationScope,
): SituationEvent {
  const detail = [
    vessel.type_label,
    vessel.speed_kn !== null ? `${formatNumber(vessel.speed_kn, 1)} kn` : 'speed not stated',
    vessel.nav_status_label ?? '',
    vessel.destination ? `dest ${vessel.destination}` : '',
    distanceKm !== null ? `${distanceKm} km from label point` : '',
  ]
    .filter(Boolean)
    .join(' · ');
  return {
    id: `vessel:${vessel.mmsi}`,
    source: 'vessel',
    badge: VESSEL_CLASS_LABELS[vessel.vessel_class].toUpperCase().slice(0, 16),
    tone: vesselTone(vessel),
    time: timeOf(vessel.observed_at),
    title: vessel.name,
    detail,
    url: DIGITRAFFIC_DOCS_URL,
    scope,
    cc: countryAt(vessel.lat, vessel.lon),
  };
}

const VESSEL_CLASS_ORDER: VesselClass[] = [
  'tanker',
  'cargo',
  'passenger',
  'tug',
  'service',
  'fishing',
  'pleasure',
  'other',
];

function makeVesselSnapshotEvent(vessels: readonly VesselPosition[]): SituationEvent | null {
  if (vessels.length === 0) return null;
  const counts = new Map<VesselClass, number>();
  let newest: number | null = null;
  for (const vessel of vessels) {
    counts.set(vessel.vessel_class, (counts.get(vessel.vessel_class) ?? 0) + 1);
    const time = timeOf(vessel.observed_at);
    if (time !== null && (newest === null || time > newest)) newest = time;
  }
  const classText = VESSEL_CLASS_ORDER.filter((vesselClass) => (counts.get(vesselClass) ?? 0) > 0)
    .map((vesselClass) => `${VESSEL_CLASS_LABELS[vesselClass]} ${counts.get(vesselClass)}`)
    .join(' · ');
  return {
    id: 'vessel:snapshot',
    source: 'vessel',
    badge: 'AIS',
    tone: 'cyan',
    time: newest,
    title: `AIS snapshot · ${formatNumber(vessels.length, 0)} vessels in Finnish waters`,
    detail: `${classText} · Digitraffic AIS (Baltic Sea coverage)`,
    url: DIGITRAFFIC_DOCS_URL,
    scope: 'global',
    cc: null,
  };
}

/* ------------------------------------------------------------------------ */
/* Result assembly                                                           */
/* ------------------------------------------------------------------------ */

function sortEvents(events: SituationEvent[]): SituationEvent[] {
  return [...events].sort((a, b) => {
    if (a.time === null && b.time === null) return a.id.localeCompare(b.id);
    if (a.time === null) return 1;
    if (b.time === null) return -1;
    if (b.time !== a.time) return b.time - a.time;
    return a.id.localeCompare(b.id);
  });
}

/** Associate geolocated hazard rows and country-mentioned headlines. A
 * local news edition alone is not evidence of the headline's subject.
 * Atlas coordinates can snap near borders/coasts; label as map attribution.
 * Global BGP, routine weather, AIS and daily transit counts are excluded. */
function attachAssociations(events: SituationEvent[], selected?: string): SituationEvent[] {
  const ccSet = new Set<string>();
  if (selected) ccSet.add(selected);
  const mapped = events.map(event => {
    if (event.source === 'quake' || event.source === 'gdacs' || event.source === 'eonet') {
      if (event.cc) {
        ccSet.add(event.cc);
        return { ...event, associations: [{ cc: event.cc, basis: 'map-point' as const }] };
      }
    }
    for (const association of event.associations ?? []) ccSet.add(association.cc);
    return event;
  });
  const aliases = [...ccSet].filter(cc => !selected || cc === selected)
    .map(cc => ({ cc, aliases: countryAliases(cc, getCountryName(cc)) }));
  return mapped.map(event => {
    if (event.source !== 'news') return event;
    const matches = aliases.filter(candidate => textMentionsCountry(event.title, candidate.aliases));
    return matches.length ? {
      ...event,
      associations: matches.map(({ cc }) => ({ cc, basis: 'headline-mention' as const })),
    } : event;
  });
}

function assemble(
  events: SituationEvent[],
  issues: string[],
  limits: SituationLimit[] = [],
  selectedCountry?: string,
): SituationResult {
  const sorted = sortEvents(attachAssociations(events, selectedCountry));
  const counts = SITUATION_SOURCES.reduce(
    (acc, source) => {
      acc[source] = 0;
      return acc;
    },
    {} as Record<SituationSource, number>,
  );
  for (const event of sorted) counts[event.source] += 1;
  return { events: sorted, counts, limits, issues: [...new Set(issues)] };
}

function collectSpace(
  events: SituationEvent[],
  limits: SituationLimit[],
  space: MarketSourceResult<SpaceWeather> | null | undefined,
  alertLimit: number,
): void {
  const data = okData(space);
  if (!data) return;
  const kpEvent = makeSpaceKpEvent(data);
  if (kpEvent) events.push(kpEvent);
  const shown = data.alerts.slice(0, Math.max(0, alertLimit));
  recordLimit(limits, 'SWPC ALERTS', shown.length, data.alerts.length);
  for (const alert of shown) {
    events.push(makeSpaceAlertEvent(alert));
  }
}

function pushNews(
  events: SituationEvent[],
  item: SnapshotNewsItem,
  scope: SituationScope,
  idPrefix: string,
  cc: string | null,
  seen: Set<string>,
): boolean {
  const key = (item.url ?? item.title).trim().toLowerCase();
  if (!key || seen.has(key)) return false;
  const event = makeNewsEvent(item, scope, idPrefix, cc);
  if (!event) return false;
  seen.add(key);
  events.push(event);
  return true;
}

/* ------------------------------------------------------------------------ */
/* Country situation                                                         */
/* ------------------------------------------------------------------------ */

/**
 * Merged, newest-first situation list for one country. Country-linked rows
 * (nearby quakes, GDACS/EONET in or near the country, outages touching it,
 * local/world news naming it, weather at the label point, nearby chokepoints
 * and vessels) mix with clearly-scoped GLOBAL context rows (space weather and
 * recent BGP events). Feeds with status error or missing add no rows and go
 * to `issues`; caps that hide rows are listed in `limits`.
 */
export function buildCountrySituation(input: SituationInput): SituationResult {
  const events: SituationEvent[] = [];
  const issues: string[] = [];
  const limits: SituationLimit[] = [];
  const cc = (input.country ?? '').trim().toUpperCase();
  if (!/^[A-Z]{2}$/.test(cc)) return assemble(events, issues, limits);

  const overview = input.overview;
  const market = input.market;
  const snapshot = okData(market?.snapshot);
  const center = getCountryCenter(cc);
  const name = getCountryName(cc) || countryDisplayName(cc, overview, snapshot) || cc;
  const aliases = countryAliases(cc, name);

  // USGS quakes within 1000 km of the label point (nearest first, capped).
  const usgsResult = market?.usgs;
  if (feedFailed(usgsResult)) issues.push('USGS quakes');
  const quakeNear = nearestWithin(
    resultRows<EarthquakeEvent>(usgsResult),
    center,
    (quake) => ({ lat: quake.lat, lon: quake.lon }),
    NEARBY_QUAKE_RADIUS_KM,
    SITUATION_NEARBY_QUAKE_LIMIT,
  );
  recordLimit(limits, 'QUAKES', quakeNear.entries.length, quakeNear.total);
  for (const entry of quakeNear.entries) {
    events.push(makeQuakeEvent(entry.item, entry.distance_km, 'nearby'));
  }

  // GDACS alerts in the country, naming the country, or within 1000 km.
  const gdacsResult = input.hazards?.gdacs;
  if (feedFailed(gdacsResult)) issues.push('GDACS');
  for (const alert of resultRows<DisasterAlert>(gdacsResult)) {
    const distance = distanceFrom(center, alert.lat, alert.lon);
    const inCountry = countryAt(alert.lat, alert.lon) === cc;
    const named = countryListMatches(alert.country, aliases);
    const nearby = distance !== null && distance <= SITUATION_HAZARD_RADIUS_KM;
    if (!inCountry && !named && !nearby) continue;
    events.push(makeGdacsEvent(alert, nearby ? distance : null, inCountry || named ? 'local' : 'nearby'));
  }

  // NASA EONET open events in the country, naming it, or within 1000 km.
  const eonetResult = input.hazards?.eonet;
  if (feedFailed(eonetResult)) issues.push('NASA EONET');
  for (const event of resultRows<NaturalEvent>(eonetResult)) {
    const distance = distanceFrom(center, event.lat, event.lon);
    const inCountry = countryAt(event.lat, event.lon) === cc;
    const named = textMentionsCountry(event.title, aliases);
    const nearby = distance !== null && distance <= SITUATION_HAZARD_RADIUS_KM;
    if (!inCountry && !named && !nearby) continue;
    events.push(makeEonetEvent(event, nearby ? distance : null, inCountry || named ? 'local' : 'nearby'));
  }

  // IODA outage annotations touching the country.
  for (const outage of overview?.outages ?? []) {
    const touches = outage.locations.some(
      (location) =>
        location.trim().toUpperCase() === cc ||
        countryListMatches(location, aliases) ||
        textMentionsCountry(location, aliases),
    );
    if (touches) events.push(makeOutageEvent(outage, 'local'));
  }

  // Recent BGP events have no country field: newest rows as GLOBAL context.
  const bgpRows = overview?.bgp_events ?? [];
  const bgpShown = newestBgpEvents(bgpRows, SITUATION_COUNTRY_BGP_CONTEXT);
  recordLimit(limits, 'BGP EVENTS', bgpShown.length, bgpRows.length);
  for (const event of bgpShown) {
    events.push(makeBgpEvent(event, 'global'));
  }

  // Snapshot news: local headlines for the country + world headlines naming it.
  const snapshotResult = market?.snapshot;
  if (feedFailed(snapshotResult)) issues.push('News snapshot');
  if (snapshot) {
    const seen = new Set<string>();
    for (const item of localNewsForCountry(snapshot, cc)) {
      pushNews(events, item, 'local', 'local-news', cc, seen);
    }
    const candidateKeys = new Set<string>();
    const candidates: SnapshotNewsItem[] = [];
    for (const item of snapshot.news) {
      if (
        !textMentionsCountry(item.title, aliases) &&
        !countryListMatches(item.country, aliases)
      ) {
        continue;
      }
      const key = (item.url ?? item.title).trim().toLowerCase();
      if (!key || seen.has(key) || candidateKeys.has(key)) continue;
      candidateKeys.add(key);
      candidates.push(item);
    }
    const selected = candidates.slice(0, SITUATION_COUNTRY_WORLD_NEWS_LIMIT);
    let shown = 0;
    for (const item of selected) {
      if (pushNews(events, item, 'local', 'news', null, seen)) shown += 1;
    }
    recordLimit(limits, 'WORLD NEWS MENTIONS', shown, candidates.length);
  }

  // Open-Meteo weather at the label point (only when it belongs to this country).
  const weatherResult = input.countryWeather;
  if (feedFailed(weatherResult)) issues.push('Open-Meteo weather');
  const weatherCountry = (input.weatherCountry ?? cc).trim().toUpperCase();
  if (weatherCountry === cc) {
    const weatherEvent = makeWeatherEvent(weatherResult, cc, 'local');
    if (weatherEvent) events.push(weatherEvent);
  }

  // NOAA SWPC space weather: always global context.
  const spaceResult = input.space;
  if (feedFailed(spaceResult)) issues.push('NOAA SWPC');
  collectSpace(events, limits, spaceResult, SITUATION_COUNTRY_SPACE_ALERT_LIMIT);

  // IMF PortWatch chokepoints within 2500 km of the label point.
  const portwatchResult = market?.portwatch;
  if (feedFailed(portwatchResult)) issues.push('IMF PortWatch');
  const chokepointNear = nearestWithin(
    resultRows<ChokepointTransit>(portwatchResult),
    center,
    (row) => ({ lat: row.lat, lon: row.lon }),
    NEARBY_CHOKEPOINT_RADIUS_KM,
    SITUATION_NEARBY_CHOKEPOINT_LIMIT,
  );
  recordLimit(limits, 'CHOKEPOINTS', chokepointNear.entries.length, chokepointNear.total);
  for (const entry of chokepointNear.entries) {
    events.push(makeChokepointEvent(entry.item, entry.distance_km, 'nearby'));
  }

  // Digitraffic vessels within 1500 km of the label point (nearest first, capped).
  const vesselsResult = market?.vessels;
  if (feedFailed(vesselsResult)) issues.push('Digitraffic AIS');
  const vesselNear = nearestWithin(
    resultRows<VesselPosition>(vesselsResult),
    center,
    (vessel) => ({ lat: vessel.lat, lon: vessel.lon }),
    SITUATION_VESSEL_RADIUS_KM,
    SITUATION_NEARBY_VESSEL_LIMIT,
  );
  recordLimit(limits, 'VESSELS', vesselNear.entries.length, vesselNear.total);
  for (const entry of vesselNear.entries) {
    events.push(makeVesselEvent(entry.item, entry.distance_km, 'nearby'));
  }

  return assemble(events, issues, limits, cc);
}

/* ------------------------------------------------------------------------ */
/* Global event timeline                                                     */
/* ------------------------------------------------------------------------ */

/**
 * Newest-first merged timeline for the whole world from every loaded feed.
 * Vessels appear as one Digitraffic AIS snapshot row (not one row per ship);
 * chokepoints appear as daily rows dated 00:00 UTC; local headlines appear
 * only in the country view. Weather appears for the selected country only,
 * because Open-Meteo is fetched on demand for that country.
 */
export function buildGlobalTimeline(input: SituationInput): SituationResult {
  const events: SituationEvent[] = [];
  const issues: string[] = [];
  const limits: SituationLimit[] = [];
  const overview = input.overview;
  const market = input.market;

  // USGS quakes.
  const usgsResult = market?.usgs;
  if (feedFailed(usgsResult)) issues.push('USGS quakes');
  for (const quake of resultRows<EarthquakeEvent>(usgsResult)) {
    events.push(makeQuakeEvent(quake, null, 'global'));
  }

  // GDACS alerts (all loaded rows).
  const gdacsResult = input.hazards?.gdacs;
  if (feedFailed(gdacsResult)) issues.push('GDACS');
  for (const alert of resultRows<DisasterAlert>(gdacsResult)) {
    events.push(makeGdacsEvent(alert, null, 'global'));
  }

  // NASA EONET events (all loaded rows).
  const eonetResult = input.hazards?.eonet;
  if (feedFailed(eonetResult)) issues.push('NASA EONET');
  for (const event of resultRows<NaturalEvent>(eonetResult)) {
    events.push(makeEonetEvent(event, null, 'global'));
  }

  // IODA outage annotations.
  for (const outage of overview?.outages ?? []) {
    events.push(makeOutageEvent(outage, 'global'));
  }

  // Recent BGP events, newest first, capped.
  const bgpRows = overview?.bgp_events ?? [];
  const bgpShown = newestBgpEvents(bgpRows, SITUATION_GLOBAL_BGP_LIMIT);
  recordLimit(limits, 'BGP EVENTS', bgpShown.length, bgpRows.length);
  for (const event of bgpShown) {
    events.push(makeBgpEvent(event, 'global'));
  }

  // World headlines from the snapshot.
  const snapshotResult = market?.snapshot;
  if (feedFailed(snapshotResult)) issues.push('News snapshot');
  const snapshot = okData(snapshotResult);
  if (snapshot) {
    const seen = new Set<string>();
    for (const item of snapshot.news) {
      pushNews(events, item, 'global', 'news', null, seen);
    }
  }

  // NOAA SWPC space weather.
  const spaceResult = input.space;
  if (feedFailed(spaceResult)) issues.push('NOAA SWPC');
  collectSpace(events, limits, spaceResult, 15);

  // Open-Meteo weather for the selected country, when loaded.
  const weatherResult = input.countryWeather;
  if (feedFailed(weatherResult)) issues.push('Open-Meteo weather');
  const weatherCountry = (input.weatherCountry ?? '').trim().toUpperCase() || null;
  if (weatherCountry) {
    const weatherEvent = makeWeatherEvent(weatherResult, weatherCountry, 'global');
    if (weatherEvent) events.push(weatherEvent);
  }

  // IMF PortWatch chokepoints (daily rows).
  const portwatchResult = market?.portwatch;
  if (feedFailed(portwatchResult)) issues.push('IMF PortWatch');
  for (const row of resultRows<ChokepointTransit>(portwatchResult)) {
    events.push(makeChokepointEvent(row, null, 'global'));
  }

  // Digitraffic AIS as one feed snapshot row.
  const vesselsResult = market?.vessels;
  if (feedFailed(vesselsResult)) issues.push('Digitraffic AIS');
  const vesselSnapshot = makeVesselSnapshotEvent(resultRows<VesselPosition>(vesselsResult));
  if (vesselSnapshot) events.push(vesselSnapshot);

  return assemble(events, issues, limits);
}

/** Apply a source filter to a built timeline. */
export function filterSituation(
  events: readonly SituationEvent[],
  filter: SituationFilter,
): SituationEvent[] {
  return filter === 'all' ? [...events] : events.filter((event) => event.source === filter);
}
