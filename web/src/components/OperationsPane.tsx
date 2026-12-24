import { createMemo, createResource, createSignal, For, onCleanup, Show } from 'solid-js';
import { CHECK_STALE_MS, fetchOperations, sourceAvailability, SOURCE_IDS } from '../lib/operations';
import { fmtAge, fmtUtcCompact } from '../lib/format';
import { snapshotSourceHealthList, type MarketOverview, type MarketSourceResult } from '../lib/marketLive';
import type { CountryWeather, HazardOverview, SpaceWeather } from '../lib/environment';
import type { Overview } from '../lib/types';
import type { MarketHistory } from '../lib/history';

interface Props {
  nowMs: number;
  overview: Overview | null;
  usingReplay: boolean;
  market: MarketOverview | null;
  hazards: HazardOverview | null;
  space: MarketSourceResult<SpaceWeather> | null;
  weather: MarketSourceResult<CountryWeather> | null;
  history: MarketSourceResult<MarketHistory> | null;
}
const label = (id: string) => ({fed:'Federal Reserve',ecb:'ECB',eia:'EIA news',bbc:'BBC',guardian:'Guardian',aljazeera:'Al Jazeera',un:'UN News',un_sanctions:'UN sanctions',cnbc:'CNBC',gdelt:'GDELT',local:'Google News',oil:'EIA oil',macro:'US Treasury',vol:'Cboe VIX'} as Record<string,string>)[id] ?? id;
const metric = (n: number | null | undefined) => n == null ? '—' : n.toLocaleString();
export function OperationsPane(props: Props) {
  const [days, setDays] = createSignal(7);
  let controller: AbortController | undefined;
  const [ledger, { refetch }] = createResource(async () => {
    controller?.abort();
    controller = new AbortController();
    const request = controller;
    const timer = setTimeout(() => request.abort(), 12_000);
    try {
      return { checks: await fetchOperations(request.signal), error: null };
    } catch (error) {
      return { checks: [], error: error instanceof Error ? error.message : 'Operations ledger unavailable' };
    } finally { clearTimeout(timer); }
  });
  onCleanup(() => controller?.abort());
  const checks = () => ledger()?.checks ?? [];
  const latest = () => checks().at(-1);
  const stale = () => !latest() || props.nowMs - latest()!.checked_at > CHECK_STALE_MS;
  const current = createMemo(() => {
    const snapshot = props.market?.snapshot.data;
    return snapshot ? snapshotSourceHealthList(snapshot, props.nowMs) : [];
  });
  const live = createMemo(() => [
    ['IMF PortWatch', props.market?.portwatch], ['AIS vessel feed', props.market?.vessels],
    ['Frankfurter FX', props.market?.frankfurter], ['CoinGecko', props.market?.coingecko],
    ['USGS earthquakes', props.market?.usgs], ['Market snapshot file', props.market?.snapshot],
    ['GDACS', props.hazards?.gdacs], ['NASA EONET', props.hazards?.eonet],
    ['NOAA space weather', props.space], ['Selected-country weather', props.weather],
    ['Daily history file', props.history],
  ] as const);
  const time = (at: number | null | undefined) => at == null ? '—' : fmtUtcCompact(at);
  return <div class="tab-pane operations-pane">
    <div class="section-head">
      <span class="section-label">SCHEDULED SOURCE CHECKS</span>
      <button type="button" class="mini-chip tone-cyan" onClick={() => void refetch()} disabled={ledger.loading}>REFRESH</button>
    </div>
    <Show when={ledger.loading}><div class="ops-note" role="status">Loading operations ledger…</div></Show>
    <Show when={ledger()?.error}><div class="ops-note" role="status">{ledger()?.error}. Showing available snapshot health instead; no check history inferred.</div></Show>
    <Show when={latest()} fallback={<p class="ops-note">No recorded checks yet. History starts with the first completed scheduler run.</p>}>{row =>
      <>
        <div class="ops-summary">
          <span class={`mini-chip tone-${stale() ? 'amber' : row().outcome === 'all-sources-failed' || row().outcome === 'invalid-snapshot' ? 'red' : 'green'}`}>
            {stale() ? 'CHECK OVERDUE' : row().outcome.toUpperCase()}</span>
          <span>Last check {time(row().checked_at)} · {fmtAge(row().checked_at, props.nowMs)}</span>
          <div>Local feed success: <strong>{metric(row().local_successful)} / {metric(row().local_configured)}</strong></div>
          <div>Countries in retained market file: <strong>{metric(row().published_country_coverage)}</strong></div>
          <div>Market file: {metric(row().published_news)} headlines · {metric(row().published_quotes)} quotes</div>
          <div>Archive: {row().country_archive} · daily history: {row().daily_history}</div>
        </div>
      </>
    }</Show>
    <div class="ops-controls" aria-label="Availability window">
      <For each={[1,7,14]}>{d => <button type="button" class="tab-button" classList={{active: days() === d}} aria-pressed={days() === d} onClick={() => setDays(d)}>{d}D</button>}</For>
    </div>
    <p class="ops-note">Success rate counts recorded source checks only, not continuous uptime. Missing runs are not counted. Last success is distinct from observation time; local news may partially succeed.</p>
    <div class="ops-list">
      <For each={SOURCE_IDS}>{id => {
        const stats = createMemo(() => sourceAvailability(checks(), id, props.nowMs - days() * 86_400_000, props.nowMs));
        const last = () => latest()?.sources[id];
        const snapshot = () => current().find(item => item.id === id);
        const status = () => last()?.status ?? snapshot()?.status ?? 'missing';
        const samples = () => checks().filter(c => c.checked_at >= props.nowMs - days() * 86_400_000 && c.checked_at <= props.nowMs).slice(-24);
        return <article class="ops-source">
          <div class="ops-source-head"><strong>{label(id)}</strong><span class={`mini-chip tone-${status() === 'error' ? 'red' : status() === 'ok' && !stale() ? 'green' : 'amber'}`}>{status().toUpperCase()}</span></div>
          <div class="ops-stats"><span>{stats().rate == null ? '—' : (stats().rate! * 100).toFixed(1) + '%'} · {stats().successes}/{stats().total} checks</span><span>{stats().failures} errors</span></div>
          <div class="ops-track" aria-label="Last up to 24 recorded checks">
            <For each={samples()}>{check => <span classList={{good:check.sources[id]?.status === 'ok',bad:check.sources[id]?.status === 'error'}} title={`${time(check.checked_at)}: ${check.sources[id]?.status ?? 'not checked'}`}/>}</For>
          </div>
          <div class="ops-note">Last success {time(last()?.last_success_at ?? snapshot()?.fetched_at)} · observation {time(last()?.observed_at ?? snapshot()?.observed_at)}</div>
          <Show when={snapshot()?.error}><div class="ops-note">Published snapshot: {snapshot()?.error}</div></Show>
        </article>;
      }}</For>
    </div>
    <div class="section-head"><span class="section-label">CURRENT BROWSER / STATIC FILE STATUS</span></div>
    <p class="ops-note">Independent of the scheduled ledger. Not loaded means no result in this session; freshness is reported by the existing feed adapter.</p>
    <For each={live()}>{([name, result]) => <article class="ops-source">
      <div class="ops-source-head"><strong>{name}</strong><span class={`mini-chip tone-${result?.status === 'error' ? 'red' : result?.status === 'ok' ? 'cyan' : 'amber'}`}>{result?.status.toUpperCase() ?? 'NOT LOADED'}</span></div>
      <div class="ops-note">{result?.freshness.label ?? 'No result'} · observed {time(result?.observed_at)}</div>
      <Show when={result?.error}><div class="ops-note">{result?.error}</div></Show>
    </article>}</For>
    <div class="section-head"><span class="section-label">CYBER / NETWORK PROVENANCE</span></div>
    <Show when={!props.usingReplay} fallback={<p class="ops-note">Replay active: these rows describe historical observations, not current source checks.</p>}>
      <Show when={props.overview?.provenance.length} fallback={<p class="ops-note">No network provenance available in the current overview.</p>}>
        <For each={props.overview?.provenance ?? []}>{row => <article class="ops-source">
          <div class="ops-source-head"><strong>{row.source} · {row.kind}</strong><span class={`mini-chip tone-${row.stale === true ? 'amber' : 'cyan'}`}>{row.stale === true ? 'STALE' : 'REPORTED'}</span></div>
          <div class="ops-note">Fetched {time(row.fetched_at)} · observed {time(row.observed_at)}</div>
        </article>}</For>
      </Show>
    </Show>
  </div>;
}
