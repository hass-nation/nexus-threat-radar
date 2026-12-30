// Shared controller for the multi-API NEXUS terminal desk.
//
// Feeds load lazily on first open, refresh on per-source TTLs while the terminal
// screen is open, keep the last good rows on a failed refresh, restore the last
// good rows from this browser after a reload (always labelled LAST GOOD), and
// stop polling when the screen is left or the browser tab is hidden. Lookups
// (IP / CVE / ticker) and text search run on demand. Saved lookups and command
// history stay in this browser only.

import { createMemo, createSignal, onCleanup } from 'solid-js';
import {
  MAX_RETRY_AFTER_MS,
  TERMINAL_LOADERS,
  TERMINAL_SOURCE_DEFS,
  TERMINAL_SOURCE_KEYS,
  TerminalFetchError,
  lookupCve,
  lookupIp,
  lookupTicker,
  parseTerminalCommand,
  searchTerminalResults,
  terminalErrorText,
  type TerminalDataMap,
  type TerminalFetchPayload,
  type TerminalLookupOutcome,
  type TerminalResults,
  type TerminalSourceKey,
  type TerminalSourceResult,
} from './terminal';
import {
  COMMAND_HISTORY_LIMIT,
  COMMAND_HISTORY_MAX_CHARS,
  SAVED_LOOKUP_LIMIT,
  loadCommandHistory,
  loadSavedLookups,
  localStorageOrNull,
  readTerminalCache,
  saveCommandHistory,
  saveSavedLookups,
  writeTerminalCache,
  type StorageLike,
} from './terminalStore';

export interface TerminalDeskOptions {
  now?: () => number;
  /** localStorage-compatible store; pass null to disable browser storage. */
  storage?: StorageLike | null;
  /** True while the browser tab is hidden (defaults to document.visibilityState). */
  isHidden?: () => boolean;
  /** Random source for retry jitter (tests inject 0.5 for a 1.0 factor). */
  random?: () => number;
}

export type TerminalLookupState =
  | { status: 'idle' }
  | { status: 'searching'; query: string }
  | { status: 'done'; outcome: TerminalLookupOutcome }
  | { status: 'error'; query: string; error: string };

const TICK_MS = 5_000;
/** First failure wait; HTTP 429 and 5xx double it up to MAX_BACKOFF_MS. */
const FAILURE_RETRY_MS = 60_000;
const MAX_BACKOFF_MS = 15 * 60_000;
/** Spread the first requests of a terminal visit instead of firing all at once. */
const STAGGER_MS = 120;

function defaultIsHidden(): boolean {
  return typeof document !== 'undefined' && document.visibilityState === 'hidden';
}

/** Sources with fresh data and no error, warning, cache or last-good fallback. */
export function countOkSources(results: TerminalResults): number {
  return TERMINAL_SOURCE_KEYS.filter((key) => {
    const result = results[key];
    return (
      result?.status === 'ok' &&
      result.data !== null &&
      !result.error &&
      !result.warning &&
      !result.cached
    );
  }).length;
}

export function createTerminalDesk(options: TerminalDeskOptions = {}) {
  const now = options.now ?? (() => Date.now());
  const storage = options.storage !== undefined ? options.storage : localStorageOrNull();
  const isHidden = options.isHidden ?? defaultIsHidden;
  const random = options.random ?? Math.random;

  const [active, setActiveSignal] = createSignal(false);
  const [results, setResults] = createSignal<TerminalResults>(restoreCache());
  const [loadingKeys, setLoadingKeys] = createSignal<TerminalSourceKey[]>([]);
  const [command, setCommand] = createSignal('');
  const [lookup, setLookup] = createSignal<TerminalLookupState>({ status: 'idle' });
  /** Normalized query behind the current lookup; null for help/refresh/clear. */
  const [lookupQuery, setLookupQuery] = createSignal<string | null>(null);
  const [saved, setSaved] = createSignal<string[]>(loadSavedLookups(storage));
  const [history, setHistory] = createSignal<string[]>(loadCommandHistory(storage));
  const lastAttempt = new Map<TerminalSourceKey, number>();
  const nextAttemptAt = new Map<TerminalSourceKey, number>();
  const failures = new Map<TerminalSourceKey, number>();
  const inFlight = new Set<TerminalSourceKey>();
  let lookupSeq = 0;

  function restoreCache(): TerminalResults {
    const rows = readTerminalCache(storage, now());
    const out: Record<string, TerminalSourceResult<unknown>> = {};
    for (const key of TERMINAL_SOURCE_KEYS) {
      const row = rows[key];
      if (!row) continue;
      out[key] = {
        status: 'ok',
        data: row.data,
        error: null,
        warning: row.warning,
        fetched_at: row.fetched_at,
        observed_at: row.observed_at,
        last_attempt_at: row.fetched_at,
        cached: true,
      };
    }
    return out as TerminalResults;
  }

  function persistCache(): void {
    writeTerminalCache(storage, results(), now());
  }

  const okCount = createMemo(() => countOkSources(results()));

  const lastUpdated = createMemo<number | null>(() => {
    let latest = 0;
    for (const key of TERMINAL_SOURCE_KEYS) {
      const stamp = results()[key]?.fetched_at ?? 0;
      if (stamp > latest) latest = stamp;
    }
    return latest > 0 ? latest : null;
  });

  const loading = (key: TerminalSourceKey): boolean => loadingKeys().includes(key);

  const data = <K extends TerminalSourceKey>(key: K): TerminalDataMap[K] | null => {
    const result = results()[key];
    return result && result.status === 'ok' ? result.data : null;
  };

  function setLoadingKey(key: TerminalSourceKey, on: boolean): void {
    setLoadingKeys((previous) =>
      on ? (previous.includes(key) ? previous : [...previous, key]) : previous.filter((item) => item !== key),
    );
  }

  /** Wait before the next automatic attempt after a failed refresh. */
  function failureDelayMs(error: unknown, attempt: number): number {
    const retryable =
      error instanceof TerminalFetchError && (error.status === 429 || error.status >= 500);
    let delay = FAILURE_RETRY_MS;
    if (retryable) {
      const base = Math.min(MAX_BACKOFF_MS, FAILURE_RETRY_MS * 2 ** Math.max(0, attempt - 1));
      // Jitter spreads retries of several failed sources (0.8 .. 1.2), clamped
      // to the 60 s floor and the 15-minute ceiling.
      const jittered = Math.round(base * (0.8 + random() * 0.4));
      delay = Math.min(MAX_BACKOFF_MS, Math.max(FAILURE_RETRY_MS, jittered));
    }
    const retryAfter = error instanceof TerminalFetchError ? error.retry_after_ms : null;
    if (retryAfter !== null && retryAfter !== undefined) {
      delay = Math.max(delay, Math.min(retryAfter, MAX_RETRY_AFTER_MS));
    }
    return delay;
  }

  async function refreshSource<K extends TerminalSourceKey>(key: K, force = false): Promise<void> {
    if (inFlight.has(key)) return;
    const def = TERMINAL_SOURCE_DEFS[key];
    const current = now();
    const previous = results()[key];
    const last = lastAttempt.get(key);
    const since = last === undefined ? Number.POSITIVE_INFINITY : current - last;
    const previousOk = previous?.status === 'ok' && !previous.error;
    let due: boolean;
    if (previousOk) {
      due = since >= def.ttl_ms;
    } else {
      const gate = nextAttemptAt.get(key);
      due = gate === undefined ? since >= Math.max(def.ttl_ms, FAILURE_RETRY_MS) : current >= gate;
    }
    if (!force && !due) return;

    inFlight.add(key);
    setLoadingKey(key, true);
    try {
      const loader = TERMINAL_LOADERS[key] as () => Promise<TerminalFetchPayload<TerminalDataMap[K]>>;
      const payload = await loader();
      const at = now();
      lastAttempt.set(key, at);
      failures.delete(key);
      nextAttemptAt.delete(key);
      const next: TerminalSourceResult<TerminalDataMap[K]> = {
        status: 'ok',
        data: payload.data,
        error: null,
        warning: payload.warning ?? null,
        fetched_at: at,
        observed_at: payload.observed_at,
        last_attempt_at: at,
      };
      setResults((prev) => ({ ...prev, [key]: next }) as TerminalResults);
      persistCache();
    } catch (error) {
      const at = now();
      lastAttempt.set(key, at);
      const attempts = (failures.get(key) ?? 0) + 1;
      failures.set(key, attempts);
      nextAttemptAt.set(key, at + failureDelayMs(error, attempts));
      const message = terminalErrorText(error);
      setResults((prev) => {
        const before = prev[key];
        const next: TerminalSourceResult<TerminalDataMap[K]> =
          before && before.status === 'ok' && before.data !== null
            ? { ...before, error: message, warning: before.warning ?? null, last_attempt_at: at }
            : {
                status: 'error',
                data: null,
                error: message,
                warning: null,
                fetched_at: null,
                observed_at: null,
                last_attempt_at: at,
              };
        return { ...prev, [key]: next } as TerminalResults;
      });
    } finally {
      inFlight.delete(key);
      setLoadingKey(key, false);
    }
  }

  async function refreshAll(force = false): Promise<void> {
    await Promise.all(TERMINAL_SOURCE_KEYS.map((key) => refreshSource(key, force)));
  }

  /** Refresh one panel's sources now (per-panel refresh button). */
  async function refreshSources(keys: readonly TerminalSourceKey[]): Promise<void> {
    await Promise.all(keys.map((key) => refreshSource(key, true)));
  }

  let stopTimers: (() => void) | null = null;

  function startTimers(): void {
    stopTimers?.();
    // Spread the first requests of this visit; each source still obeys its TTL
    // and failure gate, so a quick reopen does not refetch fresh rows.
    const staggerTimers = TERMINAL_SOURCE_KEYS.map((key, index) =>
      setTimeout(() => {
        if (!isHidden()) void refreshSource(key, false);
      }, index * STAGGER_MS),
    );
    const timer = setInterval(() => {
      if (isHidden()) return;
      void refreshAll(false);
    }, TICK_MS);
    const onVisibility = (): void => {
      if (active() && !isHidden()) void refreshAll(false);
    };
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', onVisibility);
    }
    stopTimers = () => {
      for (const handle of staggerTimers) clearTimeout(handle);
      clearInterval(timer);
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', onVisibility);
      }
      stopTimers = null;
    };
  }

  /** Start or stop polling; called when the terminal screen opens or closes. */
  function setActive(value: boolean): void {
    if (active() === value) return;
    setActiveSignal(value);
    if (value) startTimers();
    else stopTimers?.();
  }

  onCleanup(() => stopTimers?.());

  function recordHistory(raw: string): void {
    const clean = raw.replace(/\s+/g, ' ').trim().slice(0, COMMAND_HISTORY_MAX_CHARS);
    if (!clean) return;
    const folded = clean.toLowerCase();
    const next = [clean, ...history().filter((item) => item.toLowerCase() !== folded)].slice(
      0,
      COMMAND_HISTORY_LIMIT,
    );
    setHistory(next);
    saveCommandHistory(storage, next);
  }

  /** Save the current lookup as a chip in this browser. */
  function saveCurrentLookup(): void {
    const query = lookupQuery();
    if (!query) return;
    if (saved().some((item) => item.toLowerCase() === query.toLowerCase())) return;
    const next = [...saved(), query].slice(-SAVED_LOOKUP_LIMIT);
    setSaved(next);
    saveSavedLookups(storage, next);
  }

  function removeSavedLookup(query: string): void {
    const folded = query.trim().toLowerCase();
    const next = saved().filter((item) => item.toLowerCase() !== folded);
    setSaved(next);
    saveSavedLookups(storage, next);
  }

  function clearCommand(): void {
    lookupSeq += 1;
    setCommand('');
    setLookupQuery(null);
    setLookup({ status: 'idle' });
  }

  async function runCommand(rawInput: string): Promise<void> {
    const raw = rawInput.trim();
    const parsed = parseTerminalCommand(raw);
    setCommand(raw);
    if (!parsed) {
      lookupSeq += 1;
      setLookupQuery(null);
      setLookup({ status: 'idle' });
      return;
    }
    if (parsed.kind === 'clear') {
      clearCommand();
      return;
    }
    recordHistory(raw);
    if (parsed.kind === 'refresh') {
      lookupSeq += 1;
      setLookupQuery(null);
      setLookup({ status: 'idle' });
      void refreshAll(true);
      return;
    }
    if (parsed.kind === 'help') {
      lookupSeq += 1;
      setLookupQuery(null);
      setLookup({ status: 'done', outcome: { kind: 'help' } });
      return;
    }
    if (parsed.kind === 'search') {
      lookupSeq += 1;
      setLookupQuery(parsed.value);
      const loadingFeeds = TERMINAL_SOURCE_KEYS.some((key) => loading(key) || !results()[key]);
      setLookup({
        status: 'done',
        outcome: {
          kind: 'search',
          query: parsed.value,
          hits: searchTerminalResults(results(), parsed.value),
          loadingFeeds,
        },
      });
      return;
    }

    lookupSeq += 1;
    const seq = lookupSeq;
    setLookupQuery(parsed.value);
    setLookup({ status: 'searching', query: parsed.value });
    try {
      let outcome: TerminalLookupOutcome;
      if (parsed.kind === 'ip') outcome = { kind: 'ip', data: await lookupIp(parsed.value) };
      else if (parsed.kind === 'cve') outcome = { kind: 'cve', data: await lookupCve(parsed.value) };
      else outcome = { kind: 'ticker', data: await lookupTicker(parsed.value) };
      if (seq === lookupSeq) setLookup({ status: 'done', outcome });
    } catch (error) {
      if (seq === lookupSeq) {
        setLookup({ status: 'error', query: parsed.value, error: terminalErrorText(error) });
      }
    }
  }

  return {
    active,
    setActive,
    results,
    loading,
    data,
    refreshAll,
    refreshSource,
    refreshSources,
    command,
    setCommand,
    lookup,
    lookupQuery,
    runCommand,
    clearCommand,
    saved,
    saveCurrentLookup,
    removeSavedLookup,
    history,
    okCount,
    totalCount: TERMINAL_SOURCE_KEYS.length,
    lastUpdated,
  };
}

export type TerminalDesk = ReturnType<typeof createTerminalDesk>;
