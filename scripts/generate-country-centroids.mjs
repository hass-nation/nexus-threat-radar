#!/usr/bin/env node
// Generates data/country_centroids.json from Natural Earth 1:110m Admin 0
// Countries (public domain). We use the Natural Earth label points (LABEL_X,
// LABEL_Y) only as country-level representative coordinates for H3 cell
// aggregation and globe arcs. They are not attack locations.
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const SOURCE =
  'https://raw.githubusercontent.com/nvkelso/natural-earth-vector/master/geojson/ne_110m_admin_0_countries.geojson';
const here = dirname(fileURLToPath(import.meta.url));
const out = resolve(here, '..', 'data', 'country_centroids.json');

const response = await fetch(SOURCE);
if (!response.ok) {
  throw new Error(`Natural Earth download failed: HTTP ${response.status}`);
}
const geojson = await response.json();

const byCc = new Map();
for (const feature of geojson.features) {
  const p = feature.properties ?? {};
  // Natural Earth uses the "-99" sentinel for missing ISO codes. `??` does
  // not fall through on a sentinel string — it strips to "" and the feature
  // would be silently dropped even when a later candidate is a valid code.
  // Take the first candidate that is a real alpha-2 code.
  const cc = [p.ISO_A2_EH, p.ISO_A2, p.WB_A2]
    .map((v) => String(v ?? '').toUpperCase().trim())
    .find((v) => /^[A-Z]{2}$/.test(v)) ?? '';
  if (cc.length !== 2 || cc === 'AQ') continue;
  const lat = Number(p.LABEL_Y ?? p.LATITUDE);
  const lon = Number(p.LABEL_X ?? p.LONGITUDE);
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
  if (lat < -90 || lat > 90 || lon < -180 || lon > 180) continue;
  const name = String(p.NAME_EN ?? p.ADMIN ?? p.NAME ?? cc);
  if (!byCc.has(cc)) {
    byCc.set(cc, {
      cc,
      name,
      lat: Number(lat.toFixed(4)),
      lon: Number(lon.toFixed(4)),
    });
  }
}

const countries = [...byCc.values()].sort((a, b) => a.cc.localeCompare(b.cc));
const payload = {
  source: 'Natural Earth 1:110m Admin 0 Countries (public domain)',
  source_url: SOURCE,
  coordinates: 'Natural Earth label points (LABEL_X, LABEL_Y); representative country positions, not geolocated events',
  count: countries.length,
  countries,
};
mkdirSync(dirname(out), { recursive: true });
writeFileSync(out, JSON.stringify(payload, null, 2) + '\n');
console.log(`wrote ${countries.length} country label points to ${out}`);
