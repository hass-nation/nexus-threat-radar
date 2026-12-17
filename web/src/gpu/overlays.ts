// Builders that turn real gateway aggregates into GPU instance buffers.
// They never synthesise live telemetry; missing or invalid rows are skipped.

import type { Flow, GeoDensity, Outage } from '../lib/types';
import { hash01, latLonToVec3, normalize3 } from './math';

export interface SanitizedGeo {
  cc: string;
  name: string;
  lat: number;
  lon: number;
  value: number;
  layer: string;
  direction: string;
}

export function sanitizeGeo(rows: GeoDensity[]): SanitizedGeo[] {
  const out: SanitizedGeo[] = [];
  if (!Array.isArray(rows)) return out;
  for (const row of rows) {
    const cc = String(row.cc ?? '').toUpperCase();
    const lat = Number(row.lat);
    const lon = Number(row.lon);
    if (cc.length !== 2 || !Number.isFinite(lat) || !Number.isFinite(lon)) continue;
    if (lat < -90 || lat > 90 || lon < -180 || lon > 180) continue;
    out.push({
      cc,
      name: String(row.name ?? cc),
      lat,
      lon,
      value: Number.isFinite(Number(row.value)) ? Number(row.value) : 0,
      layer: String(row.layer ?? ''),
      direction: String(row.direction ?? ''),
    });
  }
  return out;
}

/**
 * Flow storage buffer layout (32 bytes per arc):
 *   a = (origin xyz, normalised value)
 *   b = (target xyz, deterministic phase)
 */
export function buildFlowInstances(flows: Flow[]): { data: Float32Array; count: number; maxValue: number } {
  if (!Array.isArray(flows) || flows.length === 0) return { data: new Float32Array(0), count: 0, maxValue: 0 };
  const valid: Array<{ origin: [number, number, number]; target: [number, number, number]; value: number; index: number }> = [];
  let maxValue = 0;
  for (let i = 0; i < flows.length; i++) {
    const f = flows[i];
    const olat = Number(f.origin_lat);
    const olon = Number(f.origin_lon);
    const tlat = Number(f.target_lat);
    const tlon = Number(f.target_lon);
    const value = Number(f.value);
    if (![olat, olon, tlat, tlon, value].every(Number.isFinite)) continue;
    if (olat < -90 || olat > 90 || tlat < -90 || tlat > 90) continue;
    if (olon < -180 || olon > 180 || tlon < -180 || tlon > 180) continue;
    if (value < 0) continue;
    const origin = latLonToVec3(olat, olon, 1.002);
    const target = latLonToVec3(tlat, tlon, 1.002);
    valid.push({ origin, target, value, index: i });
    if (value > maxValue) maxValue = value;
  }
  if (valid.length === 0) return { data: new Float32Array(0), count: 0, maxValue: 0 };
  const data = new Float32Array(valid.length * 8);
  for (let i = 0; i < valid.length; i++) {
    const f = valid[i];
    const valueNorm = Math.min(1, Math.max(0, f.value / Math.max(maxValue, 1e-9)));
    const o = f.index * 8;
    data[o] = f.origin[0];
    data[o + 1] = f.origin[1];
    data[o + 2] = f.origin[2];
    data[o + 3] = valueNorm;
    data[o + 4] = f.target[0];
    data[o + 5] = f.target[1];
    data[o + 6] = f.target[2];
    data[o + 7] = hash01(i + 17);
  }
  return { data, count: valid.length, maxValue };
}

/**
 * Outage marker storage buffer (32 bytes per marker):
 *   a = (unit position xyz, severity 0=amber 1=crimson)
 *   b = (phase, 0, 0, 0)
 *
 * Cloudflare outage annotations carry location codes, not coordinates. We
 * reuse the country label points from the latest GeoDensity rows to place a
 * pulse marker for each unique listed location; unknown locations are skipped.
 */
export function buildMarkerInstances(outages: Outage[], geo: SanitizedGeo[]): { data: Float32Array; count: number } {
  if (!Array.isArray(outages) || outages.length === 0 || geo.length === 0) {
    return { data: new Float32Array(0), count: 0 };
  }
  const byCc = new Map<string, SanitizedGeo>();
  for (const g of geo) if (!byCc.has(g.cc)) byCc.set(g.cc, g);

  const seen = new Set<string>();
  const markers: Array<{ pos: [number, number, number]; severity: number; phase: number }> = [];
  let cursor = 0;
  for (const outage of outages) {
    const locations = Array.isArray(outage.locations) ? outage.locations : [];
    const isActive = outage.end_date === null || outage.end_date === undefined || outage.end_date === '';
    for (const raw of locations) {
      const cc = String(raw ?? '').toUpperCase();
      if (cc.length !== 2 || seen.has(cc)) continue;
      const g = byCc.get(cc);
      if (!g) continue;
      seen.add(cc);
      const pos = normalize3(latLonToVec3(g.lat, g.lon, 1));
      markers.push({ pos, severity: isActive ? 1 : 0, phase: hash01(cursor + 3) });
      cursor++;
    }
  }
  const data = new Float32Array(markers.length * 8);
  for (let i = 0; i < markers.length; i++) {
    const m = markers[i];
    const o = i * 8;
    data[o] = m.pos[0];
    data[o + 1] = m.pos[1];
    data[o + 2] = m.pos[2];
    data[o + 3] = m.severity;
    data[o + 4] = m.phase;
  }
  return { data, count: markers.length };
}
