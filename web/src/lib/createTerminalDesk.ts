// Shared controller for the multi-API NEXUS terminal desk.
//
// Feeds load lazily on first open, refresh on per-source TTLs while the terminal
// screen is open, keep the last good rows on a failed refresh, and stop polling
// when the screen is left. Lookups (IP / CVE / ticker) and text search run on
// demand.

import { createEffect, createMemo, createSignal, onCleanup } from 'solid-js';
import {
  TERMINAL_LOADERS,
  TERMINAL_SOURCE_DEFS,
  TERMINAL_SOURCE_KEYS,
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

export interface TerminalDeskOptions {
  now?: () => number;
}

export type TerminalLookupState =
  | { status: 'idle' }
  | { status: 'searching'; query: string }
  | { status: 'done'; outcome: TerminalLookupOutcome }
  | { status: 'error'; query: string; error: string };

const TICK_MS = 5_000;
const FAILURE_RETRY_MS = 60_000;

/** Sources with fresh data and no error, warning or last-good fallback. */
export function countOkSources(results: TerminalResults): number {
  return TERMINAL_SOURCE_KEYS.filter((key) => {
    const result = results[key];
    return result?.status === 'ok' && result.data !== null && !result.error && !result.warning;
  }).length;
}

export function createTerminalDesk(options: TerminalDeskOptions = {}) {
  const now = options.now ?? (() => Date.now());
  const [active, setActiveSignal] = createSignal(false);
  const [results, setResults] = createSignal<TerminalResults>({});
  const [loadingKeys, setLoadingKeys] = createSignal<TerminalSourceKey[]>([]);
  const [command, setCommand] = createSignal('');
  const [lookup, setLookup] = createSignal<TerminalLookupState>({ status: 'idle' });
  const lastAttempt = new Map<TerminalSourceKey, number>();
  const inFlight = new Set<TerminalSourceKey>();
  let lookupSeq = 0;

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

  async function refreshSource<K extends TerminalSourceKey>(key: K, force = false): Promise<void> {
    if (inFlight.has(key)) return;
    const def = TERMINAL_SOURCE_DEFS[key];
    const current = now();
    const previous = results()[key];
    const last = lastAttempt.get(key);
    const since = last === undefined ? Number.POSITIVE_INFINITY : current - last;
    const due =
      previous?.status === 'ok' && !previous.error
        ? since >= def.ttl_ms
        : since >= Math.max(def.ttl_ms, FAILURE_RETRY_MS);
    if (!force && !due) return;

    inFlight.add(key);
    setLoadingKey(key, true);
    try {
      const loader = TERMINAL_LOADERS[key] as () => Promise<TerminalFetchPayload<TerminalDataMap[K]>>;
      const payload = await loader();
      const at = now();
      lastAttempt.set(key, at);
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
    } catch (error) {
      const at = now();
      lastAttempt.set(key, at);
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

  /** Start or stop polling; called when the terminal screen opens or closes. */
  function setActive(value: boolean): void {
    if (active() === value) return;
    setActiveSignal(value);
  }

  createEffect(() => {
    if (!active()) return;
    void refreshAll(false);
    if (typeof window === 'undefined') return;
    const timer = window.setInterval(() => {
      void refreshAll(false);
    }, TICK_MS);
    onCleanup(() => window.clearInterval(timer));
  });

  function clearCommand(): void {
    lookupSeq += 1;
    setCommand('');
    setLookup({ status: 'idle' });
  }

  async function runCommand(rawInput: string): Promise<void> {
    const raw = rawInput.trim();
    const parsed = parseTerminalCommand(raw);
    setCommand(raw);
    if (!parsed) {
      lookupSeq += 1;
      setLookup({ status: 'idle' });
      return;
    }
    if (parsed.kind === 'clear') {
      clearCommand();
      return;
    }
    if (parsed.kind === 'refresh') {
      lookupSeq += 1;
      setLookup({ status: 'idle' });
      void refreshAll(true);
      return;
    }
    if (parsed.kind === 'help') {
      lookupSeq += 1;
      setLookup({ status: 'done', outcome: { kind: 'help' } });
      return;
    }
    if (parsed.kind === 'search') {
      lookupSeq += 1;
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
    command,
    setCommand,
    lookup,
    runCommand,
    clearCommand,
    okCount,
    totalCount: TERMINAL_SOURCE_KEYS.length,
    lastUpdated,
  };
}

export type TerminalDesk = ReturnType<typeof createTerminalDesk>;
