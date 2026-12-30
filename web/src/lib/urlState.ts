/**
 * Shareable deep-link state for the static NEXUS terminal.
 *
 * The query string encodes the whole view: selected country, open tab and
 * screen (dashboard or the dedicated terminal), the terminal lookup, map, tilt, globe or flights
 * mode, map layers (chokepoints, quakes,
 * vessels, hazards), map zoom box, globe camera, compare country, local alert rules
 * and the news text/source filter. Every helper is pure, validates its
 * inputs and never throws on malformed values.
 */

import {
  DEFAULT_ALERT_RULES,
  clampStaleSeconds,
  clampZThreshold,
  rulesEqual,
  type AlertRuleConfig,
} from './alerts';
import { MAP_HEIGHT, MAP_WIDTH, baseMapView, clampMapView, type MapView } from './worldMap';

export const RIGHT_TABS = [
  'ddos',
  'outages',
  'bgp',
  'country',
  'timeline',
  'graph',
  'alerts',
  'provenance',
  'news',
  'maritime',
  'vessels',
  'hazards',
  'space',
  'markets',
  'cyber',
] as const;

export type RightTab = (typeof RIGHT_TABS)[number];
export type ViewMode = 'map' | 'tilt' | 'globe' | 'flights';

/** Top-level views: the dashboard, or the dedicated multi-API terminal screen. */
export type Screen = 'dashboard' | 'terminal';
/** URL form of the screen: null means the dashboard. */
export type UrlScreen = 'terminal' | null;

/** Globe orbit camera in radians. */
export interface UrlGlobeView {
  yaw: number;
  pitch: number;
  distance: number;
}

export interface UrlState {
  country: string | null;
  tab: RightTab | null;
  /** `?screen=terminal` (or the legacy `?tab=terminal`) opens the dedicated terminal screen. */
  screen: UrlScreen;
  /** `?lookup=CVE-2024-3094` runs this query desk lookup on the terminal screen. */
  lookup: string | null;
  view: ViewMode | null;
  /** null = default (layer on); true/false = explicit layer state. */
  chokepoints: boolean | null;
  quakes: boolean | null;
  vessels: boolean | null;
  hazards: boolean | null;
  map: MapView | null;
  globe: UrlGlobeView | null;
  compare: string | null;
  rules: AlertRuleConfig | null;
  query: string | null;
  source: string | null;
}

export interface UrlStateInput {
  country?: string | null;
  tab?: RightTab | null;
  screen?: UrlScreen;
  lookup?: string | null;
  view?: ViewMode | null;
  chokepoints?: boolean | null;
  quakes?: boolean | null;
  vessels?: boolean | null;
  hazards?: boolean | null;
  map?: MapView | null;
  globe?: UrlGlobeView | null;
  compare?: string | null;
  rules?: AlertRuleConfig | null;
  query?: string | null;
  source?: string | null;
}

const COUNTRY_RE = /^[A-Za-z]{2}$/;
const SOURCE_RE = /^[a-z0-9][a-z0-9_-]{0,23}$/;
const MAX_QUERY_CHARS = 80;

const DEFAULT_CAMERA: UrlGlobeView = { yaw: 0.18, pitch: 0.27, distance: 2.72 };
const CAMERA_MIN_DISTANCE = 2.02;
const CAMERA_MAX_DISTANCE = 5.6;
const CAMERA_MAX_PITCH = 1.22;

function isRightTab(value: string): value is RightTab {
  return (RIGHT_TABS as readonly string[]).includes(value);
}

function finite(value: number): boolean {
  return typeof value === 'number' && Number.isFinite(value);
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function cleanQuery(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const clean = value.replace(/\s+/g, ' ').trim().slice(0, MAX_QUERY_CHARS);
  return clean || null;
}

function parseBoolParam(raw: string | null): boolean | null {
  if (raw === '0') return false;
  if (raw === '1') return true;
  return null;
}

/** `x,y,w` in view-box units; values are clamped into the valid map range. */
export function parseMapParam(raw: string | null): MapView | null {
  if (!raw) return null;
  const parts = raw.split(',');
  if (parts.length !== 3) return null;
  const nums = parts.map((part) => Number(part));
  if (nums.some((n) => !Number.isFinite(n))) return null;
  const [x, y, w] = nums;
  if (w <= 0) return null;
  return clampMapView({ x, y, w, h: w / 2 });
}

/** `yawDeg,pitchDeg,distance` (degrees in the URL, radians in the app). */
export function parseCameraParam(raw: string | null): UrlGlobeView | null {
  if (!raw) return null;
  const parts = raw.split(',');
  if (parts.length !== 3) return null;
  const nums = parts.map((part) => Number(part));
  if (nums.some((n) => !Number.isFinite(n))) return null;
  const [yawDeg, pitchDeg, distance] = nums;
  if (distance < CAMERA_MIN_DISTANCE - 0.001 || distance > CAMERA_MAX_DISTANCE + 0.001) return null;
  if (Math.abs(pitchDeg) > 75) return null;
  let yaw = (yawDeg * Math.PI) / 180;
  // Keep yaw in (-PI, PI].
  yaw = ((((yaw + Math.PI) % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2)) - Math.PI;
  return {
    yaw,
    pitch: clamp((pitchDeg * Math.PI) / 180, -CAMERA_MAX_PITCH, CAMERA_MAX_PITCH),
    distance: clamp(distance, CAMERA_MIN_DISTANCE, CAMERA_MAX_DISTANCE),
  };
}

/** `zThreshold,staleSeconds,anomaly,outage,bgp,stale` with 0/1 flags. */
export function parseRulesParam(raw: string | null): AlertRuleConfig | null {
  if (!raw) return null;
  const parts = raw.split(',');
  if (parts.length !== 6) return null;
  const z = Number(parts[0]);
  const stale = Number(parts[1]);
  if (!Number.isFinite(z) || !Number.isFinite(stale)) return null;
  const flags = parts.slice(2).map((part) => part.trim());
  if (flags.some((flag) => flag !== '0' && flag !== '1')) return null;
  return {
    zThreshold: clampZThreshold(z),
    staleSeconds: clampStaleSeconds(stale),
    anomalyEnabled: flags[0] === '1',
    outageEnabled: flags[1] === '1',
    bgpEnabled: flags[2] === '1',
    staleEnabled: flags[3] === '1',
  };
}

/** Parse all view parameters from a query string. Invalid values become null. */
export function parseUrlState(search: string): UrlState {
  let params: URLSearchParams;
  try {
    params = new URLSearchParams(search ?? '');
  } catch {
    return {
      country: null,
      tab: null,
      screen: null,
      lookup: null,
      view: null,
      chokepoints: null,
      quakes: null,
      vessels: null,
      hazards: null,
      map: null,
      globe: null,
      compare: null,
      rules: null,
      query: null,
      source: null,
    };
  }

  const rawCountry = (params.get('country') ?? '').trim();
  const country = COUNTRY_RE.test(rawCountry) ? rawCountry.toUpperCase() : null;

  const rawTabInput = (params.get('tab') ?? '').trim().toLowerCase();
  // Legacy alias: the tankers tab is now the all-vessel tab.
  const rawTab = rawTabInput === 'tankers' ? 'vessels' : rawTabInput;
  // The terminal is a separate screen now; `?tab=terminal` is a legacy alias.
  const rawScreen = (params.get('screen') ?? '').trim().toLowerCase();
  const screen: UrlScreen = rawScreen === 'terminal' || rawTab === 'terminal' ? 'terminal' : null;
  const tab = isRightTab(rawTab) ? rawTab : null;

  const rawView = (params.get('view') ?? '').trim().toLowerCase();
  const view: ViewMode | null =
    rawView === 'map' || rawView === 'tilt' || rawView === 'globe' || rawView === 'flights'
      ? (rawView as ViewMode)
      : null;

  const rawCompare = (params.get('compare') ?? '').trim();
  const compare = COUNTRY_RE.test(rawCompare) ? rawCompare.toUpperCase() : null;

  const rawSource = (params.get('src') ?? '').trim().toLowerCase();
  const source = SOURCE_RE.test(rawSource) ? rawSource : null;

  const rawVessels = params.get('vessels');
  const legacyVessels = params.get('tankers');

  return {
    country,
    tab,
    screen,
    lookup: cleanQuery(params.get('lookup')),
    view,
    chokepoints: parseBoolParam((params.get('choke') ?? '').trim()),
    quakes: parseBoolParam((params.get('quakes') ?? '').trim()),
    vessels: parseBoolParam(((rawVessels ?? legacyVessels) ?? '').trim()),
    hazards: parseBoolParam((params.get('hazards') ?? '').trim()),
    map: parseMapParam(params.get('map')),
    globe: parseCameraParam(params.get('cam')),
    compare,
    rules: parseRulesParam(params.get('rules')),
    query: cleanQuery(params.get('q')),
    source,
  };
}

/** Screen named by a query string. Anything except the terminal aliases is the dashboard. */
export function screenFromSearch(search: string): Screen {
  return parseUrlState(search).screen === 'terminal' ? 'terminal' : 'dashboard';
}

/** True when this browser history entry was pushed when the terminal screen opened. */
export function isTerminalHistoryEntry(state: unknown): boolean {
  return (
    typeof state === 'object' &&
    state !== null &&
    (state as { nexusScreen?: unknown }).nexusScreen === 'terminal'
  );
}

function formatDegrees(radians: number): string {
  return ((radians * 180) / Math.PI).toFixed(1);
}

function camToString(cam: UrlGlobeView): string {
  return `${formatDegrees(cam.yaw)},${formatDegrees(cam.pitch)},${cam.distance.toFixed(2)}`;
}

function sameCamera(a: UrlGlobeView, b: UrlGlobeView): boolean {
  return (
    Math.abs(a.yaw - b.yaw) < 0.01 &&
    Math.abs(a.pitch - b.pitch) < 0.01 &&
    Math.abs(a.distance - b.distance) < 0.01
  );
}

function mapToString(view: MapView): string {
  return `${view.x.toFixed(1)},${view.y.toFixed(1)},${view.w.toFixed(1)}`;
}

function isBaseMap(view: MapView): boolean {
  const base = baseMapView();
  return (
    Math.abs(view.x - base.x) < 0.1 &&
    Math.abs(view.y - base.y) < 0.1 &&
    Math.abs(view.w - base.w) < 0.1
  );
}

function rulesToString(rules: AlertRuleConfig): string {
  const flag = (value: boolean) => (value ? '1' : '0');
  return [
    clampZThreshold(rules.zThreshold).toFixed(2).replace(/\.?0+$/, '') || '0',
    String(clampStaleSeconds(rules.staleSeconds)),
    flag(rules.anomalyEnabled),
    flag(rules.outageEnabled),
    flag(rules.bgpEnabled),
    flag(rules.staleEnabled),
  ].join(',');
}

/**
 * Build a query string that carries the given view state while keeping any
 * unrelated parameters from `currentSearch`. Defaults are omitted so a plain
 * view has a clean URL. Returns '' when no parameters remain.
 */
export function buildUrlSearch(state: UrlStateInput, currentSearch = ''): string {
  const params = new URLSearchParams(currentSearch ?? '');

  const setOrDelete = (key: string, value: string | null) => {
    if (value === null) params.delete(key);
    else params.set(key, value);
  };

  const rawCountry = (state.country ?? '').trim();
  setOrDelete('country', COUNTRY_RE.test(rawCountry) ? rawCountry.toUpperCase() : null);

  const rawTab = (state.tab ?? '').trim().toLowerCase();
  setOrDelete('tab', state.tab && isRightTab(rawTab) ? rawTab : null);
  setOrDelete('screen', state.screen === 'terminal' ? 'terminal' : null);
  // The lookup belongs to the terminal screen; dashboard URLs stay clean.
  setOrDelete('lookup', state.screen === 'terminal' ? cleanQuery(state.lookup) : null);

  setOrDelete(
    'view',
    state.view === 'globe' || state.view === 'tilt' || state.view === 'flights' ? state.view : null,
  );

  // Layer on (true) is the default and is omitted; only an explicit off is encoded.
  setOrDelete('choke', state.chokepoints === false ? '0' : null);
  setOrDelete('quakes', state.quakes === false ? '0' : null);
  setOrDelete('vessels', state.vessels === false ? '0' : null);
  setOrDelete('hazards', state.hazards === false ? '0' : null);
  // The legacy tankers layer parameter is replaced by vessels.
  params.delete('tankers');

  if (state.map && finite(state.map.x) && finite(state.map.y) && finite(state.map.w) && state.map.w > 0) {
    const clamped = clampMapView(state.map);
    setOrDelete('map', isBaseMap(clamped) ? null : mapToString(clamped));
  } else {
    params.delete('map');
  }

  if (state.globe && finite(state.globe.yaw) && finite(state.globe.pitch) && finite(state.globe.distance)) {
    const cam: UrlGlobeView = {
      yaw: state.globe.yaw,
      pitch: clamp(state.globe.pitch, -CAMERA_MAX_PITCH, CAMERA_MAX_PITCH),
      distance: clamp(state.globe.distance, CAMERA_MIN_DISTANCE, CAMERA_MAX_DISTANCE),
    };
    setOrDelete('cam', sameCamera(cam, DEFAULT_CAMERA) ? null : camToString(cam));
  } else {
    params.delete('cam');
  }

  const rawCompare = (state.compare ?? '').trim();
  setOrDelete('compare', COUNTRY_RE.test(rawCompare) ? rawCompare.toUpperCase() : null);

  if (state.rules && !rulesEqual(state.rules, DEFAULT_ALERT_RULES)) {
    setOrDelete('rules', rulesToString(state.rules));
  } else {
    params.delete('rules');
  }

  setOrDelete('q', cleanQuery(state.query));

  const rawSource = (state.source ?? '').trim().toLowerCase();
  setOrDelete('src', rawSource && rawSource !== 'all' && SOURCE_RE.test(rawSource) ? rawSource : null);

  const query = params.toString();
  return query ? `?${query}` : '';
}
