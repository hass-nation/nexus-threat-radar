// Pure country brief builder for the COUNTRY tab.
//
// A brief contains only data already loaded into the browser: aggregate rows
// from the gateway buffer and local headlines from the static snapshot.
// Missing sections stay explicitly empty; nothing is estimated or invented.
// DOM, clipboard and download code lives in the component, not here.

import { isHttpUrl } from './format';
import {
  localNewsForCountry,
  snapshotLocalCountries,
  type ChokepointTransit,
  type EarthquakeEvent,
  type MarketSnapshot,
  type SnapshotLocalNewsItem,
} from './marketLive';
import type { GeoDensity, Outage, Overview } from './types';

export const COUNTRY_BRIEF_NOTICE =
  'Aggregate public telemetry and scheduled news headlines. Informational only — not investment advice. No values are estimated or invented.';

/** Straight-line radius from the country label point for nearby USGS events. */
export const NEARBY_QUAKE_RADIUS_KM = 1000;
/** Straight-line radius from the country label point for nearby chokepoints. */
export const NEARBY_CHOKEPOINT_RADIUS_KM = 2500;
export const NEARBY_QUAKE_LIMIT = 5;
export const NEARBY_CHOKEPOINT_LIMIT = 3;

export interface CountryBriefGeo {
  layer: string;
  direction: string;
  value: number;
  unit: string;
}

export interface CountryBriefOutage {
  id: string;
  event_type: string;
  cause: string | null;
  type: string | null;
  description: string | null;
  start_date: string;
  end_date: string | null;
  locations: string[];
  data_source: string;
  linked_url: string | null;
}

export interface CountryBriefQuake {
  id: string;
  magnitude: number;
  place: string;
  time: number;
  depth_km: number | null;
  tsunami: boolean;
  url: string | null;
  /** Straight-line distance from the country label point. */
  distance_km: number;
}

export interface CountryBriefChokepoint {
  portid: string;
  portname: string;
  date: string;
  tanker_transits: number;
  total_transits: number;
  /** Straight-line distance from the country label point. */
  distance_km: number;
}

export interface CountryBriefNewsItem {
  title: string;
  source: string;
  source_id: string;
  domain: string | null;
  url: string;
  published_at: number | null;
  country: string;
}

export interface CountryBrief {
  cc: string;
  name: string;
  generated_at: number;
  notice: string;
  has_telemetry: boolean;
  has_local_news: boolean;
  /** Country label point used for nearby distances, or null when unavailable. */
  center: { lat: number; lon: number } | null;
  geo: CountryBriefGeo[];
  outages: CountryBriefOutage[];
  quakes: CountryBriefQuake[];
  chokepoints: CountryBriefChokepoint[];
  local_news: CountryBriefNewsItem[];
}

export interface CountryBriefInput {
  cc: string;
  overview: Overview | null;
  snapshot: MarketSnapshot | null;
  /** Optional override; when omitted, local headlines are read from the snapshot. */
  localNews?: SnapshotLocalNewsItem[];
  /** USGS M>=4.5 events currently loaded (optional). */
  quakes?: EarthquakeEvent[];
  /** IMF PortWatch chokepoint rows currently loaded (optional). */
  chokepoints?: ChokepointTransit[];
  /** Country label point; without it nearby sections stay explicitly empty. */
  center?: { lat: number; lon: number } | null;
  generatedAt: number;
}

/** `YYYY-MM-DD HH:MM UTC` for brief headers and headline rows. */
export function formatBriefTimestamp(ms: number): string {
  if (typeof ms !== 'number' || !Number.isFinite(ms) || ms <= 0) return '—';
  const d = new Date(ms);
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ${pad(
    d.getUTCHours(),
  )}:${pad(d.getUTCMinutes())} UTC`;
}

/** Local-news country name from the snapshot, or null when absent. */
export function localNewsCountryName(snapshot: MarketSnapshot | null, cc: string): string | null {
  const code = cc.trim().toUpperCase();
  if (!snapshot || code.length !== 2) return null;
  const match = snapshotLocalCountries(snapshot).find((entry) => entry.code === code);
  return match ? match.name : null;
}

/**
 * Display name for a country. Fallback order: local-news country name from the
 * snapshot, geo row name, flow endpoint name, then the raw country code.
 */
export function countryDisplayName(
  cc: string,
  overview: Overview | null,
  snapshot: MarketSnapshot | null,
): string {
  const code = cc.trim().toUpperCase();
  if (!code) return '';
  const local = localNewsCountryName(snapshot, code);
  if (local) return local;
  const geo = (overview?.geo ?? []).find((row) => row.cc === code && row.name.trim());
  if (geo) return geo.name;
  for (const flow of overview?.flows ?? []) {
    if (flow.origin_cc === code && flow.origin_name.trim()) return flow.origin_name;
    if (flow.target_cc === code && flow.target_name.trim()) return flow.target_name;
  }
  return code;
}

/** Download file name: `nexus-brief-<CC>-<YYYYMMDD>.json` (UTC date). */
export function briefFilename(cc: string, generatedAt: number): string {
  const code = cc.trim().toUpperCase().replace(/[^A-Z0-9]/g, '') || 'XX';
  const d = new Date(typeof generatedAt === 'number' && Number.isFinite(generatedAt) ? generatedAt : 0);
  const pad = (value: number) => String(value).padStart(2, '0');
  const day = `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}`;
  return `nexus-brief-${code}-${day}.json`;
}

function briefGeoRow(row: GeoDensity): CountryBriefGeo {
  return {
    layer: row.layer,
    direction: row.direction,
    value: row.value,
    unit: row.unit,
  };
}

function briefOutage(row: Outage): CountryBriefOutage {
  return {
    id: row.id,
    event_type: row.event_type,
    cause: row.outage_cause,
    type: row.outage_type,
    description: row.description,
    start_date: row.start_date,
    end_date: row.end_date,
    locations: [...row.locations],
    data_source: row.data_source,
    linked_url: isHttpUrl(row.linked_url) ? row.linked_url : null,
  };
}

/** Great-circle distance in kilometres between two WGS84 points. */
export function haversineKm(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const toRad = Math.PI / 180;
  const dLat = (lat2 - lat1) * toRad;
  const dLon = (lon2 - lon1) * toRad;
  const h =
    Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * toRad) * Math.cos(lat2 * toRad) * Math.sin(dLon / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.min(1, Math.sqrt(h)));
}

function validCenter(center: { lat: number; lon: number } | null | undefined): { lat: number; lon: number } | null {
  if (!center) return null;
  const { lat, lon } = center;
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  if (lat < -90 || lat > 90 || lon < -180 || lon > 180) return null;
  return { lat, lon };
}

/** Nearest USGS events within the radius, sorted by distance then time. */
export function nearbyQuakes(
  center: { lat: number; lon: number } | null,
  quakes: readonly EarthquakeEvent[] | null | undefined,
  radiusKm = NEARBY_QUAKE_RADIUS_KM,
  limit = NEARBY_QUAKE_LIMIT,
): CountryBriefQuake[] {
  const at = validCenter(center);
  if (!at || !Array.isArray(quakes)) return [];
  const out: CountryBriefQuake[] = [];
  for (const event of quakes) {
    if (!Number.isFinite(event.lat) || !Number.isFinite(event.lon) || !Number.isFinite(event.magnitude)) continue;
    const distance = haversineKm(at.lat, at.lon, event.lat, event.lon);
    if (distance > radiusKm) continue;
    out.push({
      id: event.id,
      magnitude: event.magnitude,
      place: event.place,
      time: event.time,
      depth_km: event.depth_km,
      tsunami: event.tsunami,
      url: isHttpUrl(event.url) ? event.url : null,
      distance_km: Math.round(distance),
    });
  }
  out.sort((a, b) => a.distance_km - b.distance_km || b.time - a.time);
  return out.slice(0, Math.max(0, limit));
}

/** Nearest chokepoints with a reference point within the radius. */
export function nearbyChokepoints(
  center: { lat: number; lon: number } | null,
  chokepoints: readonly ChokepointTransit[] | null | undefined,
  radiusKm = NEARBY_CHOKEPOINT_RADIUS_KM,
  limit = NEARBY_CHOKEPOINT_LIMIT,
): CountryBriefChokepoint[] {
  const at = validCenter(center);
  if (!at || !Array.isArray(chokepoints)) return [];
  const out: CountryBriefChokepoint[] = [];
  for (const row of chokepoints) {
    if (row.lat === null || row.lon === null) continue;
    if (!Number.isFinite(row.lat) || !Number.isFinite(row.lon)) continue;
    const distance = haversineKm(at.lat, at.lon, row.lat, row.lon);
    if (distance > radiusKm) continue;
    out.push({
      portid: row.portid,
      portname: row.portname,
      date: row.date,
      tanker_transits: row.tanker_transits,
      total_transits: row.total_transits,
      distance_km: Math.round(distance),
    });
  }
  out.sort((a, b) => a.distance_km - b.distance_km || a.portname.localeCompare(b.portname));
  return out.slice(0, Math.max(0, limit));
}

/**
 * Build a country brief from loaded data only. Local headlines without an
 * http(s) URL are dropped; no placeholder rows are added.
 */
export function buildCountryBrief(input: CountryBriefInput): CountryBrief {
  const code = input.cc.trim().toUpperCase();
  const overview = input.overview;
  const snapshot = input.snapshot;
  const name = countryDisplayName(code, overview, snapshot);
  const geo = (overview?.geo ?? [])
    .filter((row) => row.cc === code)
    .sort((a, b) => b.value - a.value)
    .map(briefGeoRow);
  const outages = (overview?.outages ?? [])
    .filter((row) => row.locations.some((loc) => loc.toUpperCase() === code))
    .map(briefOutage);
  const sourceNews = input.localNews ?? (snapshot ? localNewsForCountry(snapshot, code) : []);
  const localNews: CountryBriefNewsItem[] = [];
  for (const item of sourceNews) {
    if (item.country_code.trim().toUpperCase() !== code) continue;
    const title = item.title.trim();
    if (!title || !isHttpUrl(item.url)) continue;
    localNews.push({
      title,
      source: item.source,
      source_id: item.source_id,
      domain: item.domain,
      url: item.url,
      published_at: item.published_at,
      country: item.country,
    });
  }
  const center = validCenter(input.center);
  const quakes = nearbyQuakes(center, input.quakes);
  const chokepoints = nearbyChokepoints(center, input.chokepoints);
  return {
    cc: code,
    name,
    generated_at: input.generatedAt,
    notice: COUNTRY_BRIEF_NOTICE,
    has_telemetry: geo.length > 0 || outages.length > 0,
    has_local_news: localNews.length > 0,
    center,
    geo,
    outages,
    quakes,
    chokepoints,
    local_news: localNews,
  };
}

function formatPercent(value: number): string {
  return `${Number.isFinite(value) ? value.toFixed(2) : '—'}%`;
}

function formatDistance(km: number): string {
  return Number.isFinite(km) ? `${km >= 10 ? Math.round(km) : km.toFixed(1)} km` : '—';
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function htmlLink(url: string, label: string): string {
  if (!isHttpUrl(url)) return escapeHtml(label);
  return `<a href="${escapeHtml(url)}">${escapeHtml(label)}</a>`;
}

/**
 * Self-contained printable dossier (A4/Letter friendly). All text is escaped,
 * links are http(s) only, and empty sections say so explicitly. Used for the
 * PRINT / PDF button through a hidden iframe.
 */
export function formatCountryBriefHtml(brief: CountryBrief): string {
  const geoRows =
    brief.geo.length > 0
      ? `<table><thead><tr><th>Layer</th><th>Direction</th><th>Value</th><th>Unit</th></tr></thead><tbody>${brief.geo
          .map(
            (row) =>
              `<tr><td>${escapeHtml(row.layer)}</td><td>${escapeHtml(row.direction.toUpperCase())}</td><td>${formatPercent(row.value)}</td><td>${escapeHtml(row.unit)}</td></tr>`,
          )
          .join('')}</tbody></table>`
      : `<p class="none">NO COUNTRY-LEVEL TELEMETRY FOR ${escapeHtml(brief.cc)}</p>`;

  const outageRows =
    brief.outages.length > 0
      ? `<ul>${brief.outages
          .map((outage) => {
            const meta = [
              outage.event_type,
              outage.cause || 'cause not stated',
              outage.type || 'type not stated',
            ]
              .map(escapeHtml)
              .join(' · ');
            const dates = `Start: ${escapeHtml(outage.start_date || 'unknown')} · End: ${escapeHtml(outage.end_date || 'not stated / ongoing')}`;
            const desc = outage.description ? `<div>${escapeHtml(outage.description)}</div>` : '';
            const ref = outage.linked_url ? `<div>${htmlLink(outage.linked_url, outage.linked_url)}</div>` : '';
            return `<li><strong>${meta}</strong><div>Location: ${escapeHtml(outage.locations.length ? outage.locations.join(', ') : 'not stated')}</div><div>${dates}</div>${desc}<div>Source: ${escapeHtml(outage.data_source || 'not stated')}</div>${ref}</li>`;
          })
          .join('')}</ul>`
      : `<p class="none">NO OUTAGE ANNOTATIONS FOR ${escapeHtml(brief.cc)}</p>`;

  const quakeRows =
    !brief.center
      ? `<p class="none">NO COUNTRY LABEL POINT — NEARBY DISTANCE NOT COMPUTED</p>`
      : brief.quakes.length > 0
        ? `<ul>${brief.quakes
            .map((quake) => {
              const depth = quake.depth_km !== null ? ` · ${formatDistance(quake.depth_km)} deep` : '';
              const tsunami = quake.tsunami ? ' · TSUNAMI FLAG' : '';
              const link = quake.url ? ` · ${htmlLink(quake.url, 'USGS event')}` : '';
              return `<li><strong>M${quake.magnitude.toFixed(1)}</strong> · ${quake.distance_km} km from label point${depth} · ${escapeHtml(quake.place)} · ${escapeHtml(formatBriefTimestamp(quake.time))}${tsunami}${link}</li>`;
            })
            .join('')}</ul>`
        : `<p class="none">NO M≥4.5 EARTHQUAKES WITHIN ${NEARBY_QUAKE_RADIUS_KM} KM OF THE LABEL POINT IN THE CURRENT USGS FEED</p>`;

  const portRows =
    !brief.center
      ? `<p class="none">NO COUNTRY LABEL POINT — NEARBY DISTANCE NOT COMPUTED</p>`
      : brief.chokepoints.length > 0
        ? `<ul>${brief.chokepoints
            .map(
              (port) =>
                `<li><strong>${escapeHtml(port.portname)}</strong> · ${port.distance_km} km from label point · ${port.tanker_transits} tankers / ${port.total_transits} total transits · ${escapeHtml(port.date)}</li>`,
            )
            .join('')}</ul>`
        : `<p class="none">NO CHOKEPOINT WITH A REFERENCE POINT WITHIN ${NEARBY_CHOKEPOINT_RADIUS_KM} KM OF THE LABEL POINT</p>`;

  const newsRows =
    brief.local_news.length > 0
      ? `<ol>${brief.local_news
          .map((item) => {
            const meta = [item.source, item.domain, formatBriefTimestamp(item.published_at ?? NaN)]
              .filter((part): part is string => Boolean(part && part !== '—'))
              .map(escapeHtml)
              .join(' · ');
            return `<li><div>${htmlLink(item.url, item.title)}</div><div class="meta">${meta}</div></li>`;
          })
          .join('')}</ol>`
      : `<p class="none">NO LOCAL HEADLINES FOR ${escapeHtml(brief.cc)}</p>`;

  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>NEXUS COUNTRY BRIEF — ${escapeHtml(brief.name)} (${escapeHtml(brief.cc)})</title>
<style>
  @page { margin: 16mm; }
  body { font-family: "Segoe UI", Arial, sans-serif; color: #111; margin: 0; font-size: 11pt; line-height: 1.45; }
  h1 { font-size: 20pt; margin: 0 0 2mm; letter-spacing: 0.04em; }
  h2 { font-size: 11pt; margin: 7mm 0 2mm; padding-bottom: 1mm; border-bottom: 1.5px solid #111; text-transform: uppercase; letter-spacing: 0.06em; }
  .sub { color: #444; font-size: 9pt; }
  .notice { margin: 3mm 0; padding: 2mm 3mm; border: 1px solid #999; font-size: 9pt; }
  table { border-collapse: collapse; width: 100%; font-size: 10pt; }
  th, td { border: 1px solid #999; padding: 1.2mm 2mm; text-align: left; }
  th { background: #eee; }
  ul, ol { margin: 0; padding-left: 5mm; }
  li { margin-bottom: 2mm; }
  .none { color: #555; font-style: italic; }
  .meta { color: #555; font-size: 8.5pt; }
  a { color: #0645ad; text-decoration: none; word-break: break-all; }
  footer { margin-top: 8mm; border-top: 1px solid #999; padding-top: 2mm; color: #555; font-size: 8pt; }
  @media print { h2 { break-after: avoid; } li, tr { break-inside: avoid; } a { color: #0645ad; } }
</style></head><body>
<h1>NEXUS COUNTRY BRIEF — ${escapeHtml(brief.name)} (${escapeHtml(brief.cc)})</h1>
<div class="sub">Generated ${escapeHtml(formatBriefTimestamp(brief.generated_at))} · Country label point ${
    brief.center ? `${brief.center.lat.toFixed(2)}, ${brief.center.lon.toFixed(2)}` : 'not available'
  }</div>
<div class="notice">${escapeHtml(brief.notice)}</div>
<h2>Country telemetry · aggregate (${escapeHtml(brief.cc)})</h2>${geoRows}
<h2>Outage annotations touching ${escapeHtml(brief.cc)}</h2>${outageRows}
<h2>Nearby earthquakes · USGS M≥4.5 (within ${NEARBY_QUAKE_RADIUS_KM} km)</h2>${quakeRows}
<h2>Nearest chokepoints · IMF PortWatch (within ${NEARBY_CHOKEPOINT_RADIUS_KM} km)</h2>${portRows}
<h2>Local headlines · Google News (${escapeHtml(brief.cc)})</h2>${newsRows}
<footer>NEXUS // threat radar · distances are straight-line from the Natural Earth country label point, not event boundaries. Headlines and links only. Not investment advice.</footer>
</body></html>`;
}

/** Compact plain-text brief with explicit NO DATA markers. */
export function formatCountryBriefText(brief: CountryBrief): string {
  const lines: string[] = [];
  lines.push(`NEXUS COUNTRY BRIEF — ${brief.name.toUpperCase()} (${brief.cc})`);
  lines.push(`Generated: ${formatBriefTimestamp(brief.generated_at)}`);
  lines.push(`Notice: ${brief.notice}`);
  lines.push('');

  lines.push(`== COUNTRY TELEMETRY · AGGREGATE (${brief.cc}) ==`);
  if (brief.geo.length > 0) {
    for (const row of brief.geo) {
      lines.push(`- ${row.layer} ${row.direction.toUpperCase()}: ${formatPercent(row.value)} (${row.unit})`);
    }
  } else {
    lines.push(`NO COUNTRY-LEVEL TELEMETRY FOR ${brief.cc}`);
  }
  lines.push('');

  lines.push(`== OUTAGE ANNOTATIONS TOUCHING ${brief.cc} ==`);
  if (brief.outages.length > 0) {
    for (const outage of brief.outages) {
      const cause = outage.cause || 'cause not stated';
      const type = outage.type || 'type not stated';
      const end = outage.end_date || 'not stated / ongoing';
      lines.push(`- ${outage.event_type} · ${cause} · ${type}`);
      lines.push(`  Location: ${outage.locations.length > 0 ? outage.locations.join(', ') : 'not stated'}`);
      lines.push(`  Start: ${outage.start_date || 'unknown'} · End: ${end}`);
      if (outage.description) lines.push(`  Note: ${outage.description}`);
      lines.push(`  Source: ${outage.data_source || 'not stated'}`);
      if (outage.linked_url) lines.push(`  Reference: ${outage.linked_url}`);
    }
  } else {
    lines.push(`NO OUTAGE ANNOTATIONS FOR ${brief.cc}`);
  }
  lines.push('');

  lines.push(`== NEARBY EARTHQUAKES · USGS M≥4.5 (WITHIN ${NEARBY_QUAKE_RADIUS_KM} KM OF LABEL POINT) ==`);
  if (!brief.center) {
    lines.push(`NO COUNTRY LABEL POINT FOR ${brief.cc} — NEARBY DISTANCE NOT COMPUTED`);
  } else if (brief.quakes.length > 0) {
    for (const quake of brief.quakes) {
      const depth = quake.depth_km !== null ? ` · ${formatDistance(quake.depth_km)} deep` : '';
      const tsunami = quake.tsunami ? ' · TSUNAMI FLAG' : '';
      lines.push(
        `- M${quake.magnitude.toFixed(1)} · ${quake.distance_km} km from label point${depth} · ${quake.place} · ${formatBriefTimestamp(quake.time)}${tsunami}`,
      );
      if (quake.url) lines.push(`  ${quake.url}`);
    }
  } else {
    lines.push(`NO M≥4.5 EARTHQUAKES WITHIN ${NEARBY_QUAKE_RADIUS_KM} KM OF THE LABEL POINT IN THE CURRENT USGS FEED`);
  }
  lines.push('');

  lines.push(`== NEAREST CHOKEPOINTS · IMF PORTWATCH (WITHIN ${NEARBY_CHOKEPOINT_RADIUS_KM} KM OF LABEL POINT) ==`);
  if (!brief.center) {
    lines.push(`NO COUNTRY LABEL POINT FOR ${brief.cc} — NEARBY DISTANCE NOT COMPUTED`);
  } else if (brief.chokepoints.length > 0) {
    for (const port of brief.chokepoints) {
      lines.push(
        `- ${port.portname} · ${port.distance_km} km from label point · ${port.tanker_transits} tankers / ${port.total_transits} total transits · ${port.date}`,
      );
    }
  } else {
    lines.push(`NO CHOKEPOINT WITH A REFERENCE POINT WITHIN ${NEARBY_CHOKEPOINT_RADIUS_KM} KM OF THE LABEL POINT`);
  }
  lines.push('');

  lines.push(`== LOCAL HEADLINES · GOOGLE NEWS (${brief.cc}) ==`);
  if (brief.local_news.length > 0) {
    brief.local_news.forEach((item, index) => {
      lines.push(`${index + 1}. ${item.title}`);
      const meta = [item.source, item.domain, formatBriefTimestamp(item.published_at ?? NaN)]
        .filter((part) => part && part !== '—');
      if (meta.length > 0) lines.push(`   ${meta.join(' · ')}`);
      lines.push(`   ${item.url}`);
    });
  } else {
    lines.push(`NO LOCAL HEADLINES FOR ${brief.cc}`);
  }
  return lines.join('\n');
}
