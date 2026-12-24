#!/usr/bin/env node
// Copies runtime assets that are owned by sibling workspaces into web/public.
// Missing optional assets are reported but never break the build: the UI shows
// an explicit OFFLINE status for the corresponding subsystem instead.
import { copyFileSync, existsSync, mkdirSync, statSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const webRoot = resolve(here, '..');
const repoRoot = resolve(webRoot, '..');
const publicDir = resolve(webRoot, 'public');

const assets = [
  {
    label: 'WASM analytics engine',
    from: resolve(repoRoot, 'analytics-wasm', 'pkg', 'nexus_analytics.wasm'),
    to: resolve(publicDir, 'wasm', 'nexus_analytics.wasm'),
    required: false,
  },
  {
    // Static Pages demo snapshot (synthetic fixture capture; see
    // docs/followups.md). Committed at web/data/demo-overview.json and
    // only fetched when built with VITE_STATIC_DEMO=1.
    label: 'Static demo snapshot',
    from: resolve(webRoot, 'data', 'demo-overview.json'),
    to: resolve(publicDir, 'data', 'demo-overview.json'),
    required: false,
  },
  {
    // Scheduled static market snapshot (news, oil, macro) written by
    // .github/workflows/market-snapshot.yml. Optional: the UI shows an honest
    // snapshot-unavailable state until the first snapshot exists.
    label: 'Static market snapshot',
    from: resolve(webRoot, 'data', 'market-snapshot.json'),
    to: resolve(publicDir, 'data', 'market-snapshot.json'),
    required: false,
  },
  {
    // Country label points for the live public-API mode, which maps IODA
    // country codes to globe coordinates in the browser. (Gateway mode
    // receives coordinates inside geo rows and does not fetch this.)
    label: 'Natural Earth label points (live mode)',
    from: resolve(repoRoot, 'data', 'country_centroids.json'),
    to: resolve(publicDir, 'data', 'country_centroids.json'),
    required: false,
  },
];

assets.push({
  // Daily history layer written next to the market snapshot by the same job.
  label: 'Static daily history',
  from: resolve(webRoot, 'data', 'history.json'),
  to: resolve(publicDir, 'data', 'history.json'),
  required: false,
});

assets.push({
  label: 'Recorded country intelligence archive',
  from: resolve(webRoot, 'data', 'country-history.json'),
  to: resolve(publicDir, 'data', 'country-history.json'),
  required: false,
});

assets.push({
  label: 'UN Comtrade annual graph sample',
  from: resolve(webRoot, 'data', 'trade-graph.json'),
  to: resolve(publicDir, 'data', 'trade-graph.json'),
  required: false,
});

assets.push({
  // Daily FIRST EPSS scores for KEV CVEs, written by .github/workflows/epss-snapshot.yml.
  label: 'EPSS scores for KEV CVEs',
  from: resolve(webRoot, 'data', 'epss-kev.json'),
  to: resolve(publicDir, 'data', 'epss-kev.json'),
  required: false,
});

for (const asset of assets) {
  if (!existsSync(asset.from)) {
    console.warn(`[sync-assets] ${asset.label}: source missing (${asset.from}); continuing without it`);
    continue;
  }
  mkdirSync(dirname(asset.to), { recursive: true });
  copyFileSync(asset.from, asset.to);
  const bytes = statSync(asset.to).size;
  console.log(`[sync-assets] ${asset.label}: ${bytes} bytes -> ${asset.to}`);
}
