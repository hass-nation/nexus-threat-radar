// Browser-local state for the multi-API terminal screen.
//
// Everything here stays in this browser: the last good rows of each feed
// (so a reload can show them as LAST GOOD with their true age), saved
// lookups, command history and the UTC/local time display mode. Nothing is
// sent to a server, and restored rows are never shown as LIVE.

import {
  TERMINAL_SOURCE_KEYS,
  type TerminalResults,
  type TerminalSourceKey,
  type TerminalTimeMode,
} from './terminal';

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem?(key: string): void;
}

export const TERMINAL_CACHE_KEY = 'nexus.terminal.cache.v1';
export const TERMINAL_LOOKUPS_KEY = 'nexus.terminal.lookups.v1';
export const TERMINAL_HISTORY_KEY = 'nexus.terminal.history.v1';
export const TERMINAL_TIME_KEY = 'nexus.terminal.time.v1';

/** Cached rows older than this are dropped when the terminal opens. */
export const TERMINAL_CACHE_MAX_AGE_MS = 24 * 60 * 60 * 1000;
export const SAVED_LOOKUP_LIMIT = 12;
export const SAVED_LOOKUP_MAX_CHARS = 60;
export const COMMAND_HISTORY_LIMIT = 20;
export const COMMAND_HISTORY_MAX_CHARS = 80;

/** localStorage when it is usable (private modes can throw), otherwise null. */
export function localStorageOrNull(): StorageLike | null {
  try {
    return typeof window !== 'undefined' ? window.localStorage : null;
  } catch {
    return null;
  }
}

export interface CachedSourceRow {
  data: unknown;
  warning: string | null;
  fetched_at: number;
  observed_at: number | null;
}

export type TerminalCacheRows = Partial<Record<TerminalSourceKey, CachedSourceRow>>;

const ARRAY_SOURCES: ReadonlySet<TerminalSourceKey> = new Set<TerminalSourceKey>([
  'binance',
  'defi',
  'venues',
  'polymarket',
  'fiscalRates',
  'metals',
  'fema',
  'nws',
  'nvd',
  'hn',
  'wikimedia',
  'launches',
  'spaceNews',
]);

function hasPlausibleShape(key: TerminalSourceKey, data: unknown): boolean {
  if (ARRAY_SOURCES.has(key)) return Array.isArray(data);
  return data !== null && typeof data === 'object' && !Array.isArray(data);
}

/** Read cached last-good rows. Invalid, future or expired rows are dropped. */
export function readTerminalCache(
  storage: StorageLike | null | undefined,
  nowMs: number,
): TerminalCacheRows {
  if (!storage) return {};
  let parsed: unknown;
  try {
    const raw = storage.getItem(TERMINAL_CACHE_KEY);
    if (!raw) return {};
    parsed = JSON.parse(raw) as unknown;
  } catch {
    return {};
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
  const root = parsed as { version?: unknown; sources?: unknown };
  if (root.version !== 1 || root.sources === null || typeof root.sources !== 'object') return {};
  if (Array.isArray(root.sources)) return {};
  const sources = root.sources as Record<string, unknown>;
  const out: TerminalCacheRows = {};
  for (const key of TERMINAL_SOURCE_KEYS) {
    const entry = sources[key];
    if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) continue;
    const row = entry as Record<string, unknown>;
    const data = row.data;
    const fetchedAt = row.fetched_at;
    const observedAt = row.observed_at;
    const warning = row.warning;
    if (typeof fetchedAt !== 'number' || !Number.isFinite(fetchedAt)) continue;
    const age = nowMs - fetchedAt;
    if (age > TERMINAL_CACHE_MAX_AGE_MS || age < -5 * 60 * 1000) continue;
    if (observedAt !== null && (typeof observedAt !== 'number' || !Number.isFinite(observedAt))) continue;
    if (warning !== null && typeof warning !== 'string') continue;
    if (!hasPlausibleShape(key, data)) continue;
    out[key] = {
      data,
      warning: warning ? warning : null,
      fetched_at: fetchedAt,
      observed_at: observedAt,
    };
  }
  return out;
}

/** Store the current successful rows with their real fetch time. */
export function writeTerminalCache(
  storage: StorageLike | null | undefined,
  results: TerminalResults,
  nowMs: number,
): void {
  if (!storage) return;
  const sources: Record<string, CachedSourceRow> = {};
  for (const key of TERMINAL_SOURCE_KEYS) {
    const result = results[key];
    if (!result || result.status !== 'ok' || result.data === null || result.fetched_at === null) continue;
    if (nowMs - result.fetched_at > TERMINAL_CACHE_MAX_AGE_MS) continue;
    sources[key] = {
      data: result.data,
      warning: result.warning ?? null,
      fetched_at: result.fetched_at,
      observed_at: result.observed_at ?? null,
    };
  }
  try {
    if (Object.keys(sources).length === 0) {
      if (storage.removeItem) storage.removeItem(TERMINAL_CACHE_KEY);
      else storage.setItem(TERMINAL_CACHE_KEY, JSON.stringify({ version: 1, sources: {} }));
      return;
    }
    storage.setItem(TERMINAL_CACHE_KEY, JSON.stringify({ version: 1, sources }));
  } catch {
    // Storage can be full or blocked; caching is optional.
  }
}

export function cleanLookupQuery(value: unknown, maxChars = SAVED_LOOKUP_MAX_CHARS): string | null {
  if (typeof value !== 'string') return null;
  const clean = value.replace(/\s+/g, ' ').trim().slice(0, maxChars);
  return clean || null;
}

function readStringList(
  storage: StorageLike | null | undefined,
  key: string,
  maxChars: number,
  limit: number,
): string[] {
  if (!storage) return [];
  let parsed: unknown;
  try {
    const raw = storage.getItem(key);
    if (!raw) return [];
    parsed = JSON.parse(raw) as unknown;
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of parsed) {
    const clean = cleanLookupQuery(item, maxChars);
    if (!clean) continue;
    const folded = clean.toLowerCase();
    if (seen.has(folded)) continue;
    seen.add(folded);
    out.push(clean);
    if (out.length >= limit) break;
  }
  return out;
}

function writeStringList(
  storage: StorageLike | null | undefined,
  key: string,
  values: string[],
  maxChars: number,
  limit: number,
): void {
  if (!storage) return;
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of values) {
    const clean = cleanLookupQuery(item, maxChars);
    if (!clean) continue;
    const folded = clean.toLowerCase();
    if (seen.has(folded)) continue;
    seen.add(folded);
    out.push(clean);
    if (out.length >= limit) break;
  }
  try {
    if (out.length === 0) {
      if (storage.removeItem) storage.removeItem(key);
      else storage.setItem(key, '[]');
      return;
    }
    storage.setItem(key, JSON.stringify(out));
  } catch {
    // Storage can be full or blocked; saved state is optional.
  }
}

export function loadSavedLookups(storage: StorageLike | null | undefined): string[] {
  return readStringList(storage, TERMINAL_LOOKUPS_KEY, SAVED_LOOKUP_MAX_CHARS, SAVED_LOOKUP_LIMIT);
}

export function saveSavedLookups(storage: StorageLike | null | undefined, lookups: string[]): void {
  writeStringList(storage, TERMINAL_LOOKUPS_KEY, lookups, SAVED_LOOKUP_MAX_CHARS, SAVED_LOOKUP_LIMIT);
}

export function loadCommandHistory(storage: StorageLike | null | undefined): string[] {
  return readStringList(storage, TERMINAL_HISTORY_KEY, COMMAND_HISTORY_MAX_CHARS, COMMAND_HISTORY_LIMIT);
}

export function saveCommandHistory(storage: StorageLike | null | undefined, history: string[]): void {
  writeStringList(storage, TERMINAL_HISTORY_KEY, history, COMMAND_HISTORY_MAX_CHARS, COMMAND_HISTORY_LIMIT);
}

export function loadTimeMode(storage: StorageLike | null | undefined): TerminalTimeMode {
  if (!storage) return 'utc';
  try {
    return storage.getItem(TERMINAL_TIME_KEY) === 'local' ? 'local' : 'utc';
  } catch {
    return 'utc';
  }
}

export function saveTimeMode(storage: StorageLike | null | undefined, mode: TerminalTimeMode): void {
  if (!storage) return;
  try {
    storage.setItem(TERMINAL_TIME_KEY, mode);
  } catch {
    // Storage can be full or blocked; the toggle still works in this session.
  }
}
