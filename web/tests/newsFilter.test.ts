import { describe, expect, it } from 'vitest';
import {
  ALL_NEWS_SOURCES,
  filterNewsByQuery,
  filterNewsBySource,
  filterNewsItems,
  newsItemCountryCode,
  newsItemMatches,
  newsSourceIds,
  normalizeNewsQuery,
} from '../src/lib/newsFilter';
import type {
  MarketSnapshot,
  SnapshotLocalNewsItem,
  SnapshotNewsItem,
} from '../src/lib/marketLive';

function item(overrides: Partial<SnapshotNewsItem> & { id: string }): SnapshotNewsItem {
  return {
    source_id: 'bbc',
    source: 'BBC News',
    title: 'Headline',
    url: null,
    domain: null,
    published_at: null,
    country: null,
    language: null,
    ...overrides,
  };
}

function local(overrides: Partial<SnapshotLocalNewsItem> & { id: string }): SnapshotLocalNewsItem {
  return {
    source_id: 'local',
    source: 'Google News',
    title: 'Local headline',
    url: null,
    domain: null,
    published_at: null,
    country: 'Germany',
    country_code: 'DE',
    language: 'de',
    ...overrides,
  };
}

const WORLD: SnapshotNewsItem[] = [
  item({
    id: 'fed:1',
    source_id: 'fed',
    source: 'Federal Reserve',
    title: 'Federal Reserve issues FOMC statement',
    domain: 'federalreserve.gov',
  }),
  item({
    id: 'bbc:1',
    source_id: 'bbc',
    source: 'BBC News',
    title: 'Ceasefire talks resume in Geneva',
    domain: 'bbc.co.uk',
  }),
  item({
    id: 'gdelt:1',
    source_id: 'gdelt',
    source: 'GDELT',
    title: 'Port strike enters second week',
    domain: null,
  }),
];

describe('news query normalization', () => {
  it('trims, lowercases and treats blank input as no query', () => {
    expect(normalizeNewsQuery('  FOMC  ')).toBe('fomc');
    expect(normalizeNewsQuery('   ')).toBe('');
    expect(normalizeNewsQuery('')).toBe('');
  });
});

describe('headline query filtering', () => {
  it('returns every item in order for an empty or whitespace query', () => {
    expect(filterNewsByQuery(WORLD, '').map((row) => row.id)).toEqual([
      'fed:1',
      'bbc:1',
      'gdelt:1',
    ]);
    expect(filterNewsByQuery(WORLD, '   ').map((row) => row.id)).toEqual([
      'fed:1',
      'bbc:1',
      'gdelt:1',
    ]);
    expect(filterNewsByQuery([], 'anything')).toEqual([]);
  });

  it('matches the title case-insensitively', () => {
    expect(filterNewsByQuery(WORLD, 'fomc').map((row) => row.id)).toEqual(['fed:1']);
    expect(filterNewsByQuery(WORLD, '  CEASEFIRE ').map((row) => row.id)).toEqual(['bbc:1']);
  });

  it('matches the source label and the domain', () => {
    expect(filterNewsByQuery(WORLD, 'bbc news').map((row) => row.id)).toEqual(['bbc:1']);
    expect(filterNewsByQuery(WORLD, 'federalreserve.gov').map((row) => row.id)).toEqual(['fed:1']);
    expect(filterNewsByQuery(WORLD, 'GDELT').map((row) => row.id)).toEqual(['gdelt:1']);
  });

  it('returns no rows when nothing matches', () => {
    expect(filterNewsByQuery(WORLD, 'zzzz-no-match')).toEqual([]);
    expect(newsItemMatches(WORLD[2], 'bbc')).toBe(false);
  });

  it('filters local country headlines by query too', () => {
    const DE = [
      local({ id: 'local:DE:1', title: 'Berliner Senat beschließt Haushalt', domain: 'tagesspiegel.de' }),
      local({ id: 'local:DE:2', title: 'Bundesliga: Union gewinnt', domain: 'sportschau.de' }),
    ];
    expect(filterNewsByQuery(DE, 'BERLIN').map((row) => row.id)).toEqual(['local:DE:1']);
    expect(filterNewsByQuery(DE, 'sportschau').map((row) => row.id)).toEqual(['local:DE:2']);
    expect(filterNewsByQuery(DE, 'united states')).toEqual([]);
  });
});

function snapshotOf(localRows: SnapshotLocalNewsItem[]): MarketSnapshot {
  return {
    schema_version: 1,
    fetched_at: 1_700_000_000_000,
    checked_at: 1_700_000_000_000,
    notice: 'test snapshot',
    news: [],
    local_news: localRows,
    quotes: [],
    sources: {},
  };
}

describe('news to map country links', () => {
  const SNAPSHOT = snapshotOf([
    local({ id: 'local:DE:1', country: 'Germany', country_code: 'DE' }),
    local({ id: 'local:CA:1', country: 'Canada', country_code: 'CA' }),
    local({ id: 'local:US:1', country: 'United States of America', country_code: 'US' }),
    local({ id: 'local:CN:1', country: "People's Republic of China", country_code: 'CN' }),
    local({ id: 'local:GB:1', country: 'United Kingdom', country_code: 'GB' }),
  ]);

  it('uses the country code of a local headline', () => {
    expect(newsItemCountryCode(local({ id: 'local:DE:2' }), SNAPSHOT)).toBe('DE');
  });

  it('resolves a world headline country name against the snapshot', () => {
    const canada = item({ id: 'gdelt:ca', source_id: 'gdelt', country: 'Canada' });
    expect(newsItemCountryCode(canada, SNAPSHOT)).toBe('CA');
  });

  it('maps common country-name variants to the snapshot code', () => {
    const us = item({ id: 'gdelt:us', source_id: 'gdelt', country: 'United States' });
    const china = item({ id: 'gdelt:cn', source_id: 'gdelt', country: 'China' });
    const uk = item({ id: 'gdelt:gb', source_id: 'gdelt', country: 'UK' });
    expect(newsItemCountryCode(us, SNAPSHOT)).toBe('US');
    expect(newsItemCountryCode(china, SNAPSHOT)).toBe('CN');
    expect(newsItemCountryCode(uk, SNAPSHOT)).toBe('GB');
  });

  it('maps further GDELT country-name variants to snapshot codes', () => {
    const VARIANT_SNAPSHOT = snapshotOf([
      local({ id: 'local:BS:1', country: 'The Bahamas', country_code: 'BS' }),
      local({ id: 'local:GM:1', country: 'The Gambia', country_code: 'GM' }),
      local({ id: 'local:SZ:1', country: 'Eswatini', country_code: 'SZ' }),
      local({ id: 'local:MK:1', country: 'North Macedonia', country_code: 'MK' }),
      local({ id: 'local:CD:1', country: 'Democratic Republic of the Congo', country_code: 'CD' }),
      local({ id: 'local:CG:1', country: 'Republic of the Congo', country_code: 'CG' }),
      local({ id: 'local:TL:1', country: 'East Timor', country_code: 'TL' }),
      local({ id: 'local:VN:1', country: 'Vietnam', country_code: 'VN' }),
      local({ id: 'local:CI:1', country: 'Ivory Coast', country_code: 'CI' }),
      local({ id: 'local:TR:1', country: 'Turkey', country_code: 'TR' }),
      local({ id: 'local:CZ:1', country: 'Czech Republic', country_code: 'CZ' }),
      local({ id: 'local:MM:1', country: 'Myanmar', country_code: 'MM' }),
    ]);
    const cases: Array<[string, string]> = [
      ['Bahamas', 'BS'],
      ['Gambia', 'GM'],
      ['Swaziland', 'SZ'],
      ['Macedonia', 'MK'],
      ['DR Congo', 'CD'],
      ['Congo', 'CG'],
      ['Timor-Leste', 'TL'],
      ['Viet Nam', 'VN'],
      ["Cote d'Ivoire", 'CI'],
      ['Türkiye', 'TR'],
      ['Czechia', 'CZ'],
      ['Burma', 'MM'],
    ];
    for (const [country, code] of cases) {
      const row = item({ id: `gdelt:${code}`, source_id: 'gdelt', country });
      expect(newsItemCountryCode(row, VARIANT_SNAPSHOT)).toBe(code);
    }
  });

  it('returns null when no map country matches', () => {
    expect(newsItemCountryCode(WORLD[0], SNAPSHOT)).toBeNull();
    const unknown = item({ id: 'gdelt:xx', source_id: 'gdelt', country: 'Atlantis' });
    expect(newsItemCountryCode(unknown, SNAPSHOT)).toBeNull();
    const unknownCode = local({ id: 'local:ZZ:1', country: 'Nowhere', country_code: 'ZZ' });
    expect(newsItemCountryCode(unknownCode, SNAPSHOT)).toBeNull();
  });

  it('returns null without a snapshot or local countries', () => {
    const canada = item({ id: 'gdelt:ca', source_id: 'gdelt', country: 'Canada' });
    expect(newsItemCountryCode(canada, null)).toBeNull();
    expect(newsItemCountryCode(canada, snapshotOf([]))).toBeNull();
  });
});

describe('headline source filtering', () => {
  it('keeps all items for ALL and filters by source id otherwise', () => {
    expect(filterNewsBySource(WORLD, ALL_NEWS_SOURCES).map((row) => row.id)).toEqual([
      'fed:1',
      'bbc:1',
      'gdelt:1',
    ]);
    expect(filterNewsBySource(WORLD, 'bbc').map((row) => row.id)).toEqual(['bbc:1']);
    expect(filterNewsBySource(WORLD, 'cnbc')).toEqual([]);
  });

  it('lists unique source ids in first-appearance order', () => {
    expect(newsSourceIds(WORLD)).toEqual(['fed', 'bbc', 'gdelt']);
    const repeated = [item({ id: 'a', source_id: 'bbc' }), item({ id: 'b', source_id: 'fed' }), item({ id: 'c', source_id: 'bbc' })];
    expect(newsSourceIds(repeated)).toEqual(['bbc', 'fed']);
    expect(newsSourceIds([])).toEqual([]);
  });

  it('combines query and source filters for the world list', () => {
    expect(filterNewsItems(WORLD, 'ceasefire', 'bbc').map((row) => row.id)).toEqual(['bbc:1']);
    expect(filterNewsItems(WORLD, 'ceasefire', 'fed')).toEqual([]);
    expect(filterNewsItems(WORLD, '', 'fed').map((row) => row.id)).toEqual(['fed:1']);
    expect(filterNewsItems(WORLD, '', ALL_NEWS_SOURCES)).toHaveLength(3);
  });
});
