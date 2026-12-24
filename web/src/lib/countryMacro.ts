// Country macro indicators: annual historical WDI observations, never live quotes.
// World Bank V2 API: https://datahelpdesk.worldbank.org/knowledgebase/articles/898581-api-basic-call-structures
export const MACRO_INDICATORS = [
  { id: 'NY.GDP.MKTP.KD.ZG', label: 'Real GDP growth', unit: '%' },
  { id: 'FP.CPI.TOTL.ZG', label: 'Consumer price inflation', unit: '%' },
  { id: 'SL.UEM.TOTL.ZS', label: 'Unemployment (modelled ILO)', unit: '%' },
  { id: 'BN.CAB.XOKA.GD.ZS', label: 'Current account / GDP', unit: '%' },
  { id: 'NE.EXP.GNFS.ZS', label: 'Exports / GDP', unit: '%' },
] as const;
export type MacroId = (typeof MACRO_INDICATORS)[number]['id'];
export interface MacroPoint { year: number; value: number }
export interface MacroSeries { id: MacroId; points: MacroPoint[] }
export interface CountryMacro {
  country: string;
  status: 'ok' | 'empty' | 'error';
  sourceUrl: string;
  fetchedAt: number;
  series: MacroSeries[];
  error?: string;
}

export function countryMacroUrl(country: string, year: number): string {
  const cc = country.trim().toUpperCase();
  if (!/^[A-Z]{2}$/.test(cc) || !Number.isInteger(year) || year < 1966 || year > 9999) {
    throw new Error('Invalid country or observation window');
  }
  return `https://api.worldbank.org/v2/country/${cc}/indicator/${MACRO_INDICATORS.map(d => d.id).join(';')}?source=2&format=json&date=${year - 6}:${year}&per_page=100`;
}

function record(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown> : {};
}

/** Reject mismatched countries, missing/invalid years, nulls and non-numeric data.
 * Conflicting observations for the same series/year are excluded, not guessed. */
export function parseCountryMacro(raw: unknown, country: string, year: number): MacroSeries[] {
  const cc = country.trim().toUpperCase();
  if (!Array.isArray(raw) || raw.length !== 2 || !Array.isArray(raw[1])) {
    throw new Error('Unexpected World Bank response');
  }
  const header = record(raw[0]);
  if (Number(header.pages) > 1) throw new Error('Incomplete World Bank response');
  const grouped = new Map<string, Map<number, number | null>>();
  for (const item of raw[1]) {
    const row = record(item);
    if (record(row.country).id !== cc) continue;
    const id = record(row.indicator).id;
    if (typeof id !== 'string' || !MACRO_INDICATORS.some(d => d.id === id)) continue;
    const y = typeof row.date === 'string' && /^\d{4}$/.test(row.date) ? Number(row.date) : NaN;
    if (!Number.isInteger(y) || y < year - 6 || y > year) continue;
    if (typeof row.value !== 'number' || !Number.isFinite(row.value)) continue;
    let points = grouped.get(id);
    if (!points) { points = new Map(); grouped.set(id, points); }
    if (!points.has(y)) points.set(y, row.value);
    else if (points.get(y) !== row.value) points.set(y, null);
  }
  return MACRO_INDICATORS.map(({id}) => ({
    id,
    points: [...(grouped.get(id) ?? new Map<number, number | null>()).entries()]
      .filter((entry): entry is [number, number] => entry[1] !== null)
      .map(([year, value]) => ({ year, value }))
      .sort((a, b) => a.year - b.year),
  }));
}

/** Only exact consecutive annual observations support a year-on-year pp difference. */
export function latestMacro(points: readonly MacroPoint[]): { latest: MacroPoint; delta: number | null } | null {
  const latest = points.at(-1);
  if (!latest) return null;
  const previous = points.at(-2);
  return { latest, delta: previous && previous.year === latest.year - 1 ? latest.value - previous.value : null };
}

// Currencies present in the existing Frankfurter coverage. No unobserved rates.
const FX_COUNTRIES: Record<string, string> = {
  CN: 'CNY', GB: 'GBP', JP: 'JPY', CH: 'CHF', CA: 'CAD', AU: 'AUD', IN: 'INR',
  KR: 'KRW', BR: 'BRL', MX: 'MXN', ZA: 'ZAR',
  AT: 'EUR', BE: 'EUR', CY: 'EUR', DE: 'EUR', EE: 'EUR', ES: 'EUR', FI: 'EUR',
  FR: 'EUR', GR: 'EUR', HR: 'EUR', IE: 'EUR', IT: 'EUR', LT: 'EUR', LU: 'EUR',
  LV: 'EUR', MT: 'EUR', NL: 'EUR', PT: 'EUR', SI: 'EUR', SK: 'EUR',
};
export function countryFx<T extends { base: string; code: string; rate: number }>(country: string, rates: readonly T[]): T | null {
  const currency = FX_COUNTRIES[country.trim().toUpperCase()];
  return currency ? rates.find(r => r.base === 'USD' && r.code === currency && Number.isFinite(r.rate) && r.rate > 0) ?? null : null;
}

const cache = new Map<string, CountryMacro>();
const TTL_MS = 15 * 60_000;
const MAX_CACHE = 64;

export async function fetchCountryMacro(country: string, now = Date.now(), fetcher: typeof fetch = fetch): Promise<CountryMacro> {
  const cc = country.trim().toUpperCase();
  const year = new Date(now).getUTCFullYear();
  const sourceUrl = countryMacroUrl(cc, year);
  const cached = cache.get(cc);
  if (cached && cached.sourceUrl === sourceUrl && now >= cached.fetchedAt && now - cached.fetchedAt < TTL_MS) return cached;
  try {
    const response = await fetcher(sourceUrl, { signal: AbortSignal.timeout(12000), credentials: 'omit' });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const series = parseCountryMacro(await response.json(), cc, year);
    const result: CountryMacro = { country: cc, sourceUrl, fetchedAt: now, series,
      status: series.some(s => s.points.length) ? 'ok' : 'empty' };
    if (cache.size >= MAX_CACHE) cache.delete(cache.keys().next().value!);
    cache.set(cc, result);
    return result;
  } catch (error) {
    return { country: cc, sourceUrl, fetchedAt: now, series: [], status: 'error',
      error: error instanceof Error ? error.message : 'Request failed' };
  }
}
