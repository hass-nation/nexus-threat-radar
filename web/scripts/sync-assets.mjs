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
  // Note: data/country_centroids.json is intentionally not synced — the
  // Rust backend embeds it (nexus-core centroid.rs) and the web terminal
  // receives coordinates inside gateway geo rows; nothing fetched it.
];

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
