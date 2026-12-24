import { describe, expect, it, vi } from 'vitest';
import { countryFx, countryMacroUrl, fetchCountryMacro, latestMacro, MACRO_INDICATORS, parseCountryMacro } from '../src/lib/countryMacro';

const row = (id: string, date: string, value: unknown, cc = 'CN') =>
  ({ indicator: { id }, country: { id: cc }, date, value });
const gdp = MACRO_INDICATORS[0].id;
const payload = (...rows: unknown[]) => [{ pages: 1 }, rows];

describe('country economic observations', () => {
  it('requests only the selected country and bounded WDI window', () => {
    expect(countryMacroUrl('cn', 2026)).toContain('/country/CN/indicator/');
    expect(countryMacroUrl('CN', 2026)).toContain('source=2&format=json&date=2020:2026');
    expect(() => countryMacroUrl('../all', 2026)).toThrow();
  });
  it('sorts annual observations without filling gaps and preserves zero/negative values', () => {
    const s = parseCountryMacro(payload(row(gdp, '2025', 0), row(gdp, '2022', -1), row(gdp, '2024', null)), 'CN', 2026);
    expect(s[0].points).toEqual([{ year: 2022, value: -1 }, { year: 2025, value: 0 }]);
    expect(latestMacro(s[0].points)?.delta).toBeNull();
    expect(s[1].points).toEqual([]);
  });
  it('ignores other countries, malformed years, future values, strings and conflicting duplicates', () => {
    const s = parseCountryMacro(payload(row(gdp, '2025', 1, 'US'), row(gdp, '2027', 2), row(gdp, '2023', '3'),
      row(gdp, '2024', 4), row(gdp, '2024', 5), row(gdp, '2022', 0), row(gdp, 'bad', 7)), 'CN', 2026);
    expect(s[0].points).toEqual([{ year: 2022, value: 0 }]);
  });
  it('rejects error payloads and paginated incomplete responses', () => {
    expect(() => parseCountryMacro([{ message: 'bad' }], 'CN', 2026)).toThrow();
    expect(() => parseCountryMacro([{ pages: 2 }, []], 'CN', 2026)).toThrow();
  });
  it('reports changes in percentage points only for adjacent years', () => {
    expect(latestMacro([{ year: 2024, value: 3 }, { year: 2025, value: 2 }])?.delta).toBe(-1);
    expect(latestMacro([])).toBeNull();
  });
  it('matches supported national currency to observed USD reference rate only', () => {
    const rates = [{ base: 'USD', code: 'CNY', rate: 7 }, { base: 'USD', code: 'EUR', rate: 0.9 }];
    expect(countryFx('cn', rates)).toEqual(rates[0]);
    expect(countryFx('FR', rates)).toEqual(rates[1]);
    expect(countryFx('PK', rates)).toBeNull();
    expect(countryFx('CN', [{ base: 'EUR', code: 'CNY', rate: 7 }])).toBeNull();
  });
  it('caches successful observations, isolates country results and surfaces unavailable sources', async () => {
    const f = vi.fn(async () => new Response(JSON.stringify(payload(row(gdp, '2025', 3, 'JP')))));
    const now = Date.UTC(2026, 0, 1);
    const first = await fetchCountryMacro('JP', now, f);
    expect(first.status).toBe('ok');
    expect(await fetchCountryMacro('JP', now + 1000, f)).toEqual(first);
    expect(f).toHaveBeenCalledTimes(1);
    const failed = await fetchCountryMacro('IN', now, async () => new Response('', { status: 429 }));
    expect(failed).toMatchObject({ country: 'IN', status: 'error', error: 'HTTP 429', series: [] });
  });
});
