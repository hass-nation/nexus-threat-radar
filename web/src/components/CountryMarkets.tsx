import { For, Show, createMemo, createResource } from 'solid-js';
import { formatNumber } from '../lib/format';
import { getCountryFeatures, getCountryName } from '../lib/countryGeometry';
import { countryFx, fetchCountryMacro, latestMacro, MACRO_INDICATORS } from '../lib/countryMacro';
import type { FxRate } from '../lib/marketLive';
import { formatFxRate } from '../lib/marketView';

export function CountryMarkets(props: { country: string | null; rates: FxRate[]; onSelectCountry: (code: string) => void }) {
  const countries = [...new Map(getCountryFeatures().flatMap(c => c.cc ? [[c.cc, c.name] as const] : [])).entries()].sort((a, b) => a[1].localeCompare(b[1]));
  const code = () => (props.country ?? '').trim().toUpperCase();
  const [result, { refetch }] = createResource(
    () => /^[A-Z]{2}$/.test(code()) ? code() : false,
    cc => fetchCountryMacro(cc),
  );
  // Solid resources can keep the preceding result while refetching. Never
  // display one country's observations under another country's heading.
  const current = createMemo(() => result()?.country === code() ? result() : undefined);
  const fx = () => countryFx(code(), props.rates);
  return (
    <section class="country-markets" aria-label="Selected country economic context">
      <label class="local-picker country-market-picker"><span>COUNTRY</span>
        <select aria-label="Select country for economic indicators" value={code()} onChange={event => props.onSelectCountry(event.currentTarget.value)}>
          <option value="" disabled>SELECT COUNTRY…</option>
          <Show when={code() && !countries.some(c => c[0] === code())}><option value={code()}>{code()}</option></Show>
          <For each={countries}>{([cc, name]) => <option value={cc}>{name}</option>}</For>
        </select>
      </label>
      <Show when={code()} fallback={<p class="pane-note">Select a country on the map to view its economic indicators.</p>}>
        <div class="pane-label-row">
          <span class="section-label">COUNTRY ECONOMY · {code()}</span>
          <span class="pane-source">WORLD BANK WDI</span>
        </div>
        <h3 class="country-market-name">{getCountryName(code()) ?? code()}</h3>
        <Show when={fx()} fallback={<div class="pane-note">No matching USD reference rate in the loaded FX feed.</div>}>
          {(rate) => <article class="country-fx">
            <span>USD/{rate().code}</span>
            <strong>{formatFxRate(rate().rate, rate().code)}</strong>
            <span class="pane-source">ECB · {rate().date || 'DATE UNKNOWN'}</span>
          </article>}
        </Show>
        <p class="pane-note">Annual historical observations; individual series may have different latest years. Not live market prices or forecasts.</p>
        <Show when={result.loading}><div role="status" class="pane-note">Loading country indicators…</div></Show>
        <Show when={!result.loading && current()?.status === 'error'}>
          <div class="inline-warn" role="status">World Bank request unavailable: {current()?.error}
            {' '}<button class="mini-button" type="button" onClick={() => void refetch()}>RETRY</button>
          </div>
        </Show>
        <Show when={!result.loading && current()?.status === 'empty'}>
          <div class="empty-inline">No reported annual observations in this window.</div>
        </Show>
        <Show when={current()?.status === 'ok'}>
          <div class="country-macro-grid">
            <For each={MACRO_INDICATORS}>{def => {
              const series = () => current()?.series.find(s => s.id === def.id);
              const summary = () => latestMacro(series()?.points ?? []);
              return <article class="country-macro-cell">
                <a href={`https://data.worldbank.org/indicator/${def.id}?locations=${code()}`} target="_blank" rel="noopener noreferrer">{def.label} ↗</a>
                <Show when={summary()} fallback={<span class="pane-note">NOT REPORTED</span>}>
                  {(s) => <>
                    <strong>{formatNumber(s().latest.value, 2)}{def.unit}</strong>
                    <span class="pane-source">{s().latest.year} · {s().delta === null ? 'NO PRIOR-YEAR DATA' : `${s().delta! > 0 ? '+' : ''}${formatNumber(s().delta!, 2)} pp vs ${s().latest.year - 1}`}</span>
                    <details><summary>Annual observations</summary>
                      <dl class="macro-history"><For each={series()?.points}>{point => <div><dt>{point.year}</dt><dd>{formatNumber(point.value, 2)}{def.unit}</dd></div>}</For></dl>
                    </details>
                  </>}
                </Show>
              </article>;
            }}</For>
          </div>
          <a class="pane-note" href={current()?.sourceUrl} target="_blank" rel="noopener noreferrer">View source data (World Bank API) ↗</a>
        </Show>
      </Show>
    </section>
  );
}
