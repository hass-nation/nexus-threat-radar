/** Independently recorded scheduled checks; absent checks are not failures or successes. */
export const OPERATIONS_URL = `${import.meta.env.BASE_URL}data/operations-history.json`;
export const CHECK_LIMIT = 672;
export const CHECK_STALE_MS = 2 * 60 * 60 * 1000;
export const SOURCE_IDS = ['fed','ecb','eia','bbc','guardian','aljazeera','un','un_sanctions','cnbc','gdelt','local','oil','macro','vol'] as const;
export type CheckStatus = 'ok' | 'error';
export type CheckOutcome = 'written' | 'unchanged' | 'all-sources-failed' | 'invalid-snapshot';
export interface SourceCheck {
  status: CheckStatus;
  last_success_at: number | null;
  observed_at: number | null;
}
export interface OperationsCheck {
  checked_at: number;
  outcome: CheckOutcome;
  sources: Record<string, SourceCheck>;
  local_configured: number | null;
  local_successful: number | null;
  published_country_coverage: number | null;
  published_news: number | null;
  published_quotes: number | null;
  country_archive: string;
  daily_history: string;
}
const record = (v: unknown): Record<string, unknown> =>
  v !== null && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : {};
const count = (v: unknown): number | null => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 ? v : null;
const timestamp = (v: unknown): number | null => {
  const n = count(v);
  return n !== null && n > 0 && n <= 8.64e15 ? n : null;
};
const layer = (v: unknown): string => v === 'written' || v === 'error' || v === 'not-updated' ? v : 'unknown';
export function normalizeOperations(value: unknown, now = Date.now()): OperationsCheck[] {
  const root = record(value);
  if (root.schema_version !== 1 || !Array.isArray(root.checks)) throw new Error('Unsupported operations ledger');
  const rows = new Map<number, OperationsCheck>();
  for (const raw of root.checks.slice(-CHECK_LIMIT * 2)) {
    const row = record(raw);
    const at = timestamp(row.checked_at);
    const outcome = row.outcome;
    if (at === null || at > now + 5 * 60_000 || at < now - 14 * 86_400_000 ||
        (outcome !== 'written' && outcome !== 'unchanged' && outcome !== 'all-sources-failed' && outcome !== 'invalid-snapshot')) continue;
    const sources: Record<string, SourceCheck> = {};
    const entries = record(row.sources);
    for (const id of SOURCE_IDS) {
      const src = record(entries[id]);
      if (src.status !== 'ok' && src.status !== 'error') continue;
      sources[id] = { status: src.status, last_success_at: timestamp(src.last_success_at), observed_at: timestamp(src.observed_at) };
    }
    if (!Object.keys(sources).length) continue;
    const configured = count(row.local_configured);
    const successful = count(row.local_successful);
    rows.set(at, {
      checked_at: at, outcome, sources, local_configured: configured,
      local_successful: configured !== null && successful !== null && successful <= configured ? successful : null,
      published_country_coverage: count(row.published_country_coverage),
      published_news: count(row.published_news), published_quotes: count(row.published_quotes),
      country_archive: layer(row.country_archive), daily_history: layer(row.daily_history),
    });
  }
  return [...rows.values()].sort((a,b) => a.checked_at - b.checked_at).slice(-CHECK_LIMIT);
}
export function sourceAvailability(checks: OperationsCheck[], id: string, since: number, now: number) {
  const samples = checks.filter(c => c.checked_at >= since && c.checked_at <= now && c.sources[id]);
  const successes = samples.filter(c => c.sources[id].status === 'ok').length;
  return { successes, failures: samples.length - successes, total: samples.length,
    rate: samples.length ? successes / samples.length : null,
    last: samples.at(-1)?.sources[id] ?? null };
}
export async function fetchOperations(signal: AbortSignal): Promise<OperationsCheck[]> {
  const response = await fetch(OPERATIONS_URL, { signal, cache: 'no-cache' });
  if (!response.ok) throw new Error(`Operations ledger unavailable (HTTP ${response.status})`);
  return normalizeOperations(await response.json());
}
