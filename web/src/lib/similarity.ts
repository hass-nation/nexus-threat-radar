// Local headline similarity with a small browser embedding model.
//
// This module holds only pure helpers. The model runs in a Web Worker
// (workers/similarity.worker.ts); no title is sent to a server. The model
// file is downloaded from Hugging Face on first use and cached by the browser;
// the ONNX Runtime Web files are served from this site. A similarity score is
// text similarity, not a risk score.

import type { SituationEvent, SituationSource } from './situation';

export const SIMILARITY_MODEL_ID = 'Xenova/all-MiniLM-L6-v2';
export const SIMILARITY_MODEL_NAME = 'all-MiniLM-L6-v2';
export const SIMILARITY_MODEL_LICENSE = 'Apache-2.0';
export const SIMILARITY_MODEL_HOST = 'huggingface.co';
export const SIMILARITY_THRESHOLD = 0.5;
export const SIMILARITY_TIMEOUT_MS = 180_000;
export const SIMILARITY_MAX_TITLES = 120;
export const SIMILARITY_MAX_MATCHES = 20;
export const SIMILARITY_MIN_TITLE_CHARS = 8;

/** Text-rich sources that take part in local similarity. */
export const SIMILARITY_SOURCES: readonly SituationSource[] = [
  'quake',
  'gdacs',
  'eonet',
  'outage',
  'bgp',
  'news',
  'space',
];

export const SIMILARITY_SOURCE_TEXT =
  'NEWS, QUAKES, GDACS, EONET, OUTAGES, BGP AND SWPC TITLES';

const SIMILARITY_SOURCE_SET = new Set<SituationSource>(SIMILARITY_SOURCES);

export interface SimilarityPool {
  /** Rows to embed (newest eligible rows, plus the seed when needed). */
  items: SituationEvent[];
  /** Number of eligible rows in the input before the cap. */
  eligibleTotal: number;
}

export interface SimilarityMatch {
  event: SituationEvent;
  /** Cosine similarity between two title vectors (about -1 to 1). */
  score: number;
}

export interface SimilarityRanking {
  /** Best matches, highest score first, limited to maxMatches. */
  matches: SimilarityMatch[];
  /** Number of rows at or above the threshold before the limit. */
  totalMatches: number;
}

/** True when a row has a title that can be embedded. */
export function isSimilarityRow(event: SituationEvent): boolean {
  return (
    SIMILARITY_SOURCE_SET.has(event.source) &&
    event.title.trim().length >= SIMILARITY_MIN_TITLE_CHARS
  );
}

/**
 * Pick the rows to embed: newest eligible rows up to the cap. If the seed
 * row falls outside the cap, include it and drop the oldest other row so the
 * view can always compare the selected row.
 */
export function buildSimilarityPool(
  events: readonly SituationEvent[],
  seedId: string,
  limit = SIMILARITY_MAX_TITLES,
): SimilarityPool {
  const max = Math.max(1, Math.floor(limit));
  const eligible = events.filter(isSimilarityRow);
  const items = eligible.slice(0, max);
  if (seedId && !items.some((event) => event.id === seedId)) {
    const seed = eligible.find((event) => event.id === seedId);
    if (seed) {
      if (items.length >= max) items.pop();
      items.push(seed);
    }
  }
  return { items, eligibleTotal: eligible.length };
}

/** Cosine similarity; returns 0 for empty, zero or mismatched vectors. */
export function cosineSimilarity(a: readonly number[], b: readonly number[]): number {
  if (a.length === 0 || a.length !== b.length) return 0;
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i += 1) {
    const av = a[i];
    const bv = b[i];
    if (!Number.isFinite(av) || !Number.isFinite(bv)) return 0;
    dot += av * bv;
    normA += av * av;
    normB += bv * bv;
  }
  if (!(normA > 0) || !(normB > 0)) return 0;
  const score = dot / Math.sqrt(normA * normB);
  return Number.isFinite(score) ? score : 0;
}

/** Rank rows similar to the seed by title vector cosine similarity. */
export function rankSimilarEvents(
  events: readonly SituationEvent[],
  vectors: readonly (readonly number[])[],
  seedId: string,
  options: { threshold?: number; maxMatches?: number } = {},
): SimilarityRanking {
  const threshold = options.threshold ?? SIMILARITY_THRESHOLD;
  const maxMatches = Math.max(0, options.maxMatches ?? SIMILARITY_MAX_MATCHES);
  const seedIndex = events.findIndex((event) => event.id === seedId);
  if (seedIndex < 0 || vectors.length !== events.length) {
    return { matches: [], totalMatches: 0 };
  }
  const seedVector = vectors[seedIndex];
  if (!seedVector || seedVector.length === 0) {
    return { matches: [], totalMatches: 0 };
  }
  const matches: SimilarityMatch[] = [];
  for (let i = 0; i < events.length; i += 1) {
    if (i === seedIndex) continue;
    const vector = vectors[i];
    if (!vector || vector.length !== seedVector.length) continue;
    const score = cosineSimilarity(seedVector, vector);
    if (score >= threshold) matches.push({ event: events[i], score });
  }
  matches.sort((a, b) => b.score - a.score || a.event.id.localeCompare(b.event.id));
  return { matches: matches.slice(0, maxMatches), totalMatches: matches.length };
}

/** Two-decimal display for a cosine similarity score. */
export function formatSimilarityScore(score: number): string {
  return Number.isFinite(score) ? score.toFixed(2) : '0.00';
}
