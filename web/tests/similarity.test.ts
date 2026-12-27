import { describe, expect, it } from 'vitest';
import {
  SIMILARITY_MAX_TITLES,
  SIMILARITY_THRESHOLD,
  buildSimilarityPool,
  cosineSimilarity,
  formatSimilarityScore,
  isSimilarityRow,
  rankSimilarEvents,
} from '../src/lib/similarity';
import type { SituationEvent } from '../src/lib/situation';

function row(overrides: Partial<SituationEvent> & { id: string }): SituationEvent {
  return {
    source: 'news',
    badge: 'NEWS',
    tone: 'cyan',
    time: null,
    title: 'Test headline text',
    detail: 'test detail',
    url: null,
    scope: 'global',
    cc: null,
    ...overrides,
  };
}

describe('local similarity helpers', () => {
  it('selects only text-rich source rows with a usable title', () => {
    expect(isSimilarityRow(row({ id: 'news' }))).toBe(true);
    expect(isSimilarityRow(row({ id: 'quake', source: 'quake', title: 'M5.2 · 10 km from test' }))).toBe(true);
    expect(isSimilarityRow(row({ id: 'gdacs', source: 'gdacs' }))).toBe(true);
    expect(isSimilarityRow(row({ id: 'eonet', source: 'eonet' }))).toBe(true);
    expect(isSimilarityRow(row({ id: 'outage', source: 'outage' }))).toBe(true);
    expect(isSimilarityRow(row({ id: 'bgp', source: 'bgp', title: 'HIJACK · 203.0.113.0/24' }))).toBe(true);
    expect(isSimilarityRow(row({ id: 'space', source: 'space', title: 'Planetary K index 4.00 · Active' }))).toBe(true);
    expect(isSimilarityRow(row({ id: 'vessel', source: 'vessel', title: 'VESSEL ONE' }))).toBe(false);
    expect(isSimilarityRow(row({ id: 'chokepoint', source: 'chokepoint', title: 'Hormuz · 12 tankers' }))).toBe(false);
    expect(isSimilarityRow(row({ id: 'weather', source: 'weather', title: '5 °C · Overcast' }))).toBe(false);
    expect(isSimilarityRow(row({ id: 'short', title: 'Short' }))).toBe(false);
    expect(isSimilarityRow(row({ id: 'blank', title: '         ' }))).toBe(false);
  });

  it('builds a capped pool of newest eligible rows', () => {
    const events = [
      row({ id: 'n1' }),
      row({ id: 'n2' }),
      row({ id: 'v1', source: 'vessel', title: 'VESSEL ONE' }),
      row({ id: 'n3' }),
      row({ id: 'n4' }),
      row({ id: 'n5' }),
      row({ id: 'c1', source: 'chokepoint', title: 'Test Strait · 12 tankers' }),
    ];
    const pool = buildSimilarityPool(events, 'n1', 3);
    expect(pool.items.map((event) => event.id)).toEqual(['n1', 'n2', 'n3']);
    expect(pool.eligibleTotal).toBe(5);
  });

  it('keeps an older seed row inside the pool', () => {
    const events = [row({ id: 'n1' }), row({ id: 'n2' }), row({ id: 'n3' }), row({ id: 'n4' })];
    const pool = buildSimilarityPool(events, 'n4', 3);
    expect(pool.items.map((event) => event.id)).toEqual(['n1', 'n2', 'n4']);
    expect(pool.eligibleTotal).toBe(4);

    const single = buildSimilarityPool(events, 'n4', 1);
    expect(single.items.map((event) => event.id)).toEqual(['n4']);
  });

  it('does not add a seed row that cannot take part', () => {
    const events = [
      row({ id: 'n1' }),
      row({ id: 'n2' }),
      row({ id: 'n3' }),
      row({ id: 'v1', source: 'vessel', title: 'VESSEL ONE' }),
    ];
    const pool = buildSimilarityPool(events, 'v1', 2);
    expect(pool.items.map((event) => event.id)).toEqual(['n1', 'n2']);
    expect(pool.eligibleTotal).toBe(3);
  });

  it('caps the default pool and still includes a seed beyond the cap', () => {
    const events = Array.from({ length: SIMILARITY_MAX_TITLES + 5 }, (_, i) =>
      row({ id: `n${i + 1}` }),
    );
    const capped = buildSimilarityPool(events, 'n1');
    expect(capped.items).toHaveLength(SIMILARITY_MAX_TITLES);
    expect(capped.eligibleTotal).toBe(SIMILARITY_MAX_TITLES + 5);

    const lastId = `n${events.length}`;
    const withSeed = buildSimilarityPool(events, lastId);
    expect(withSeed.items).toHaveLength(SIMILARITY_MAX_TITLES);
    expect(withSeed.items[withSeed.items.length - 1].id).toBe(lastId);
    expect(withSeed.items.some((event) => event.id === 'n1')).toBe(true);
  });

  it('computes cosine similarity safely', () => {
    expect(cosineSimilarity([1, 0], [1, 0])).toBeCloseTo(1);
    expect(cosineSimilarity([1, 0], [0, 1])).toBeCloseTo(0);
    expect(cosineSimilarity([1, 0], [-1, 0])).toBeCloseTo(-1);
    expect(cosineSimilarity([3, 4], [6, 8])).toBeCloseTo(1);
    expect(cosineSimilarity([0, 0], [1, 0])).toBe(0);
    expect(cosineSimilarity([], [])).toBe(0);
    expect(cosineSimilarity([1, 0], [1, 0, 0])).toBe(0);
    expect(cosineSimilarity([1, Number.NaN], [1, 0])).toBe(0);
  });

  it('ranks matches above the threshold without the seed row', () => {
    const events = [
      row({ id: 'seed' }),
      row({ id: 'b' }),
      row({ id: 'a' }),
      row({ id: 'low' }),
      row({ id: 'off' }),
      row({ id: 'opposite' }),
    ];
    const vectors = [
      [1, 0], // seed
      [0.6, 0.8], // b: 0.6
      [0.9, 0.1], // a: about 0.994
      [0.2, 0.98], // low: about 0.2
      [0, 1], // off: 0
      [-1, 0], // opposite: -1
    ];
    const ranking = rankSimilarEvents(events, vectors, 'seed');
    expect(ranking.totalMatches).toBe(2);
    expect(ranking.matches.map((match) => match.event.id)).toEqual(['a', 'b']);
    expect(ranking.matches[0].score).toBeGreaterThan(ranking.matches[1].score);
    expect(ranking.matches.every((match) => match.score >= SIMILARITY_THRESHOLD)).toBe(true);

    const limited = rankSimilarEvents(events, vectors, 'seed', { maxMatches: 1 });
    expect(limited.matches.map((match) => match.event.id)).toEqual(['a']);
    expect(limited.totalMatches).toBe(2);

    const strict = rankSimilarEvents(events, vectors, 'seed', { threshold: 0.99 });
    expect(strict.matches.map((match) => match.event.id)).toEqual(['a']);
  });

  it('breaks score ties by row id and skips malformed vectors', () => {
    const events = [row({ id: 'seed' }), row({ id: 'z' }), row({ id: 'a' }), row({ id: 'bad' })];
    const vectors = [
      [1, 0],
      [0.8, 0.6],
      [0.8, 0.6],
      [0.8], // wrong length
    ];
    const ranking = rankSimilarEvents(events, vectors, 'seed');
    expect(ranking.matches.map((match) => match.event.id)).toEqual(['a', 'z']);
    expect(ranking.totalMatches).toBe(2);
  });

  it('returns no matches for a missing seed or mismatched vector list', () => {
    const events = [row({ id: 'seed' }), row({ id: 'a' })];
    expect(rankSimilarEvents(events, [[1, 0], [1, 0]], 'missing')).toEqual({
      matches: [],
      totalMatches: 0,
    });
    expect(rankSimilarEvents(events, [[1, 0]], 'seed')).toEqual({
      matches: [],
      totalMatches: 0,
    });
    expect(rankSimilarEvents(events, [[], [1, 0]], 'seed')).toEqual({
      matches: [],
      totalMatches: 0,
    });
  });

  it('formats similarity scores with two decimals', () => {
    expect(formatSimilarityScore(0.8342)).toBe('0.83');
    expect(formatSimilarityScore(1)).toBe('1.00');
    expect(formatSimilarityScore(Number.NaN)).toBe('0.00');
  });
});
