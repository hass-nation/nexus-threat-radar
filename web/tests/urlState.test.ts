import { describe, expect, it } from 'vitest';
import { buildUrlSearch, parseUrlState, RIGHT_TABS } from '../src/lib/urlState';

describe('parseUrlState', () => {
  it('returns null state for an empty query string', () => {
    expect(parseUrlState('')).toEqual({ country: null, tab: null });
  });

  it('accepts a valid country code and uppercases it', () => {
    expect(parseUrlState('?country=de')).toEqual({ country: 'DE', tab: null });
    expect(parseUrlState('?country=fr&tab=news')).toEqual({ country: 'FR', tab: 'news' });
  });

  it('ignores an invalid country code', () => {
    expect(parseUrlState('?country=DEU').country).toBeNull();
    expect(parseUrlState('?country=D1').country).toBeNull();
    expect(parseUrlState('?country=').country).toBeNull();
  });

  it('ignores an invalid tab', () => {
    expect(parseUrlState('?tab=unknown').tab).toBeNull();
    expect(parseUrlState('?tab=').tab).toBeNull();
  });

  it('accepts every known tab', () => {
    for (const tab of RIGHT_TABS) {
      expect(parseUrlState(`?tab=${tab}`).tab).toBe(tab);
    }
  });

  it('does not throw on malformed input', () => {
    expect(parseUrlState('?%E0%A4%A=broken&&country=us')).toEqual({ country: 'US', tab: null });
    expect(parseUrlState('not-a-query')).toEqual({ country: null, tab: null });
  });
});

describe('buildUrlSearch', () => {
  it('returns empty string for empty state and no current search', () => {
    expect(buildUrlSearch({ country: null, tab: null })).toBe('');
  });

  it('sets country and tab parameters', () => {
    expect(buildUrlSearch({ country: 'de', tab: 'news' })).toBe('?country=DE&tab=news');
  });

  it('removes country and tab when state is cleared', () => {
    expect(buildUrlSearch({ country: null, tab: null }, '?country=DE&tab=news')).toBe('');
  });

  it('preserves unrelated parameters', () => {
    const search = buildUrlSearch({ country: 'DE', tab: null }, '?utm_source=test&tab=news&x=1');
    const params = new URLSearchParams(search);
    expect(params.get('country')).toBe('DE');
    expect(params.get('tab')).toBeNull();
    expect(params.get('utm_source')).toBe('test');
    expect(params.get('x')).toBe('1');
    expect(search.startsWith('?')).toBe(true);
  });

  it('ignores invalid country and tab values', () => {
    expect(buildUrlSearch({ country: 'X', tab: null }, '?country=DE')).toBe('');
    expect(buildUrlSearch({ country: null, tab: 'bogus' as never }, '?tab=news')).toBe('');
  });
});
