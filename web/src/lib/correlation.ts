// Evidence-linked country/time co-occurrence. No causal graph, risk score or
// inferred attack. Type-only dependency keeps the engine separately testable.
import type { SituationEvent, SituationSource } from './situation';

const HOUR = 3_600_000;
export const CORRELATION_WINDOWS = [6, 24, 72] as const;
export type CorrelationWindow = (typeof CORRELATION_WINDOWS)[number];
export const CORRELATION_LOOKBACK_HOURS = 7 * 24;
export const CORRELATION_LIMIT = 12;
export const CORRELATION_EVIDENCE_LIMIT = 8;
export type AssociationBasis = 'map-point' | 'source-location-code' | 'headline-mention';
export interface CountryAssociation { cc: string; basis: AssociationBasis }

export type CorrelationSource = Extract<SituationSource, 'quake' | 'gdacs' | 'eonet' | 'outage' | 'news'>;
const SOURCES: readonly CorrelationSource[] = ['quake', 'gdacs', 'eonet', 'outage', 'news'];
export interface CorrelationEvidence {
  event: SituationEvent;
  basis: AssociationBasis;
  time: number;
  source: CorrelationSource;
}
export interface CorrelationGroup {
  id: string;
  country: string;
  first: number;
  last: number;
  sources: CorrelationSource[];
  /** Total distinct observations in this window, not a confirmation count. */
  count: number;
  /** Representative observations (at least one per feed, then newest first). */
  evidence: CorrelationEvidence[];
}
export interface CorrelationResult {
  groups: CorrelationGroup[];
  totalGroups: number;
  eligibleObservations: number;
  eligibleCountries: number;
  windowHours: CorrelationWindow;
}

function validSource(source: SituationSource): source is CorrelationSource {
  return (SOURCES as readonly SituationSource[]).includes(source);
}

function validBasis(source: CorrelationSource, basis: AssociationBasis): boolean {
  if (source === 'news') return basis === 'headline-mention';
  if (source === 'outage') return basis === 'source-location-code';
  return basis === 'map-point';
}

/**
 * Partition by explicit country association. Within each country, find the
 * newest qualifying trailing window, consume its rows once, repeat backwards.
 * The maximum span is the selected window; transitive chains cannot extend it.
 * Unmatched recent rows are skipped, so they do not hide older valid groups.
 * Sorting is O(n log n); scanning and counting is O(n) per country.
 */
export function correlateSituation(
  events: readonly SituationEvent[],
  nowMs: number,
  windowHours: CorrelationWindow = 24,
  country?: string | null,
): CorrelationResult {
  const window = CORRELATION_WINDOWS.includes(windowHours) ? windowHours : 24;
  const result: CorrelationResult = { groups: [], totalGroups: 0, eligibleObservations: 0, eligibleCountries: 0, windowHours: window };
  if (!Number.isFinite(nowMs) || nowMs <= 0) return result;
  const selected = country?.trim().toUpperCase() || null;
  if (selected !== null && !/^[A-Z]{2}$/.test(selected)) return result;
  const byCountry = new Map<string, Map<string, CorrelationEvidence>>();
  const minTime = nowMs - CORRELATION_LOOKBACK_HOURS * HOUR;
  for (const event of events) {
    if (!event.id || !validSource(event.source) || typeof event.time !== 'number' ||
        !Number.isFinite(event.time) || event.time < minTime || event.time > nowMs) continue;
    for (const association of event.associations ?? []) {
      const cc = association.cc;
      if (!/^[A-Z]{2}$/.test(cc) || (selected && cc !== selected) || !validBasis(event.source, association.basis)) continue;
      let observations = byCountry.get(cc);
      if (!observations) { observations = new Map(); byCountry.set(cc, observations); }
      const key = `${event.source}:${event.id}`;
      const candidate = { event, time: event.time, source: event.source, basis: association.basis };
      const old = observations.get(key);
      // A repeated ID cannot create additional evidence. Prefer the newest
      // timestamp, then lexicographic title for deterministic ties.
      if (!old || candidate.time > old.time ||
          (candidate.time === old.time && candidate.event.title < old.event.title)) observations.set(key, candidate);
    }
  }
  result.eligibleCountries = byCountry.size;
  const all: CorrelationGroup[] = [];
  const observationKeys = new Set<string>();
  for (const [cc, observations] of byCountry) {
    for (const key of observations.keys()) observationKeys.add(key);
    const rows = [...observations.values()].sort((a, b) =>
      b.time - a.time || a.source.localeCompare(b.source) || a.event.id.localeCompare(b.event.id));
    const counts = new Map<CorrelationSource, number>();
    let end = 0;
    function remove(row: CorrelationEvidence): void {
      const remaining = (counts.get(row.source) ?? 0) - 1;
      if (remaining > 0) counts.set(row.source, remaining);
      else counts.delete(row.source);
    }
    for (let start = 0; start < rows.length;) {
      while (end < rows.length && rows[start].time - rows[end].time <= window * HOUR) {
        const source = rows[end].source;
        counts.set(source, (counts.get(source) ?? 0) + 1);
        end++;
      }
      if (counts.size >= 2) {
        const members = rows.slice(start, end);
        const sources = SOURCES.filter(source => counts.has(source));
        const representative = sources.map(source => members.find(row => row.source === source)!);
        const ids = new Set(representative.map(row => `${row.source}:${row.event.id}`));
        for (const row of members) {
          if (representative.length >= CORRELATION_EVIDENCE_LIMIT) break;
          if (!ids.has(`${row.source}:${row.event.id}`)) representative.push(row);
        }
        representative.sort((a, b) => b.time - a.time || a.source.localeCompare(b.source) || a.event.id.localeCompare(b.event.id));
        all.push({
          id: `${cc}:${rows[start].event.id}:${rows[start].time}:${window}`, country: cc,
          first: rows[end - 1].time, last: rows[start].time,
          sources, count: members.length, evidence: representative,
        });
        start = end;
        counts.clear();
      } else {
        remove(rows[start]);
        start++;
      }
    }
  }
  result.eligibleObservations = observationKeys.size;
  all.sort((a, b) => b.last - a.last || a.country.localeCompare(b.country) || a.id.localeCompare(b.id));
  result.totalGroups = all.length;
  result.groups = all.slice(0, CORRELATION_LIMIT);
  return result;
}
