import { For, Show, createEffect, createMemo, createSignal, on } from 'solid-js';
import {
  fmtRelativeTime,
  fmtUtcCompact,
  formatNumber,
  isHttpUrl,
} from '../lib/format';
import {
  HISTORY_NOTICE,
  historyTrend,
  sparklinePath,
  type HistoryTrendKey,
  type MarketHistory,
} from '../lib/history';
import { isNewSince } from '../lib/watchlist';
import {
  MARKET_NOTICE,
  SNAPSHOT_NEWS_SOURCE_IDS,
  localNewsForCountry,
  snapshotLocalCountries,
  snapshotSourceHealthList,
  type MarketOverview,
  type MarketSnapshot,
  type MarketSourceResult,
  type SnapshotNewsItem,
  type VesselClass,
  VESSEL_CLASS_LABELS,
} from '../lib/marketLive';
import { getCountryName } from '../lib/countryGeometry';
import {
  ALL_NEWS_SOURCES,
  filterNewsByQuery,
  filterNewsItems,
  newsItemCountryCode,
  newsSourceIds,
  normalizeNewsQuery,
} from '../lib/newsFilter';
import {
  formatFxRate,
  formatQuoteValue,
  formatSignedPercent,
  quoteView,
  snapshotHealthView,
  sourceFreshnessView,
} from '../lib/marketView';

import { CountryMarkets } from './CountryMarkets';

const NEWS_SOURCE_TAGS: Record<string, string> = {
  fed: 'FED',
  ecb: 'ECB',
  eia: 'EIA',
  bbc: 'BBC',
  guardian: 'GUARDIAN',
  aljazeera: 'AL JAZEERA',
  un: 'UN NEWS',
  un_sanctions: 'UN SANCTIONS',
  cnbc: 'CNBC',
  gdelt: 'GDELT',
  local: 'LOCAL',
};

function NewsRow(props: {
  item: SnapshotNewsItem;
  nowMs: number;
  lastVisit?: number | null;
  onLocate?: () => void;
}) {
  const isNew = () => isNewSince(props.item.published_at, props.lastVisit ?? null);
  return (
    <li class="news-row" classList={{ 'is-new': isNew() }}>
      <div class="news-meta">
        <span class="cat-badge">
          {NEWS_SOURCE_TAGS[props.item.source_id] ?? props.item.source_id.toUpperCase()}
        </span>
        <Show when={isNew()}>
          <span class="new-badge" title="Published since your last visit">
            NEW
          </span>
        </Show>
        <Show when={props.item.domain}>
          <span class="news-domain">{props.item.domain}</span>
        </Show>
        <Show when={props.onLocate}>
          <button
            type="button"
            class="news-locate"
            aria-label={`Show ${props.item.country ?? 'this country'} on the map`}
            title={`Show ${props.item.country ?? 'this country'} on the map`}
            onClick={() => props.onLocate?.()}
          >
            MAP
          </button>
        </Show>
        <span
          class="news-time"
          title={
            props.item.published_at !== null
              ? fmtUtcCompact(props.item.published_at)
              : 'published time unknown'
          }
        >
          {props.item.published_at !== null
            ? fmtRelativeTime(props.item.published_at, props.nowMs)
            : 'TIME UNKNOWN'}
        </span>
      </div>
      <Show
        when={isHttpUrl(props.item.url)}
        fallback={<span class="news-title">{props.item.title}</span>}
      >
        <a
          class="news-title news-link"
          href={props.item.url!}
          target="_blank"
          rel="noopener noreferrer"
          title={props.item.title}
        >
          {props.item.title} ↗
        </a>
      </Show>
    </li>
  );
}

export interface MarketPaneProps {
  market: MarketOverview | null;
  loading: boolean;
  error: string | null;
  nowMs: number;
  usingReplay: boolean;
  onRetry: () => void;
  selectedChokepoint: string | null;
  onSelectChokepoint: (portid: string | null) => void;
  /** Live AIS vessel selection (shared with the map layer). */
  selectedVessel?: string | null;
  onSelectVessel?: (mmsi: string | null) => void;
  selectedCountry: string | null;
  onSelectCountry: (cc: string) => void;
  /** Previous visit time for NEW markers (local browser only). */
  lastVisit?: number | null;
  /** Controlled news filters (owned by the shell so they are shareable). */
  query?: string;
  onQueryChange?: (value: string) => void;
  sourceFilter?: string;
  onSourceFilterChange?: (value: string) => void;
  /** Daily history file from the snapshot job. */
  history?: MarketSourceResult<MarketHistory> | null;
  historyLoading?: boolean;
  onHistoryRetry?: () => void;
}

function Badge(props: { label: string; tone: string; title?: string }) {
  return (
    <span class={`mini-chip tone-${props.tone}`} title={props.title}>
      {props.label}
    </span>
  );
}

function SnapshotEmpty(props: {
  loading: boolean;
  snapshotResult: MarketSourceResult<MarketSnapshot> | null;
  onRetry: () => void;
}) {
  return (
    <Show when={!props.loading}>
      <div class="empty-block tall">
        <div class="empty-title">
          {props.snapshotResult?.status === 'missing'
            ? 'SNAPSHOT NOT PUBLISHED YET'
            : 'MARKET SNAPSHOT UNAVAILABLE'}
        </div>
        <div class="empty-note">
          {props.snapshotResult?.error ??
            'The scheduled snapshot file is not loaded. Nothing is invented or filled in.'}
        </div>
        <button type="button" class="mini-button" onClick={() => props.onRetry()}>
          RETRY
        </button>
      </div>
    </Show>
  );
}

/* ------------------------------------------------------------------------ */
/* NEWS                                                                      */
/* ------------------------------------------------------------------------ */

export function NewsPane(props: MarketPaneProps) {
  const snapshotResult = () => props.market?.snapshot ?? null;
  const snapshot = () => (snapshotResult()?.status === 'ok' ? snapshotResult()!.data : null);
  const view = () => sourceFreshnessView(snapshotResult(), props.nowMs, props.loading);
  const health = () =>
    snapshot()
      ? snapshotSourceHealthList(snapshot()!, props.nowMs).filter((entry) =>
          (SNAPSHOT_NEWS_SOURCE_IDS as readonly string[]).includes(entry.id),
        )
      : [];
  const news = () => snapshot()?.news ?? [];
  const sanctions = () => news().filter(item => item.source_id === "un_sanctions");
  const localNews = () => snapshot()?.local_news ?? [];
  const localCountries = () => {
    const current = snapshot();
    return current ? snapshotLocalCountries(current) : [];
  };
  const [pickedCountry, setPickedCountry] = createSignal('');
  // Country selected on the map (may be a country without a local-news row).
  const mapSelected = () => (props.selectedCountry ?? '').trim().toUpperCase();
  // Country chosen on the map, when the snapshot has local news for it.
  const mapLinkedCode = () => {
    const linked = mapSelected();
    return linked && localCountries().some((country) => country.code === linked) ? linked : '';
  };
  // The map selection drives the local news country; the picker can also move
  // the map selection. A selected country with no snapshot rows keeps the
  // selection so the pane can say so instead of showing another country.
  const selectedCountry = () => {
    const linked = mapLinkedCode();
    if (linked) return linked;
    const mapped = mapSelected();
    if (mapped) return mapped;
    const countries = localCountries();
    const picked = pickedCountry();
    if (picked && countries.some((country) => country.code === picked)) return picked;
    return countries[0]?.code ?? '';
  };
  const selectedLocalNews = () => {
    const current = snapshot();
    const code = selectedCountry();
    return current && code ? localNewsForCountry(current, code) : [];
  };
  const [localQuery, setLocalQuery] = createSignal('');
  const [localSource, setLocalSource] = createSignal(ALL_NEWS_SOURCES);
  // The shell owns the filters when it passes them (so the URL carries them).
  const query = () => props.query ?? localQuery();
  const setQuery = (value: string) => (props.onQueryChange ? props.onQueryChange(value) : setLocalQuery(value));
  const sourceFilter = () => props.sourceFilter ?? localSource();
  const setSourceFilter = (value: string) =>
    props.onSourceFilterChange ? props.onSourceFilterChange(value) : setLocalSource(value);
  const queryActive = () => normalizeNewsQuery(query()) !== '';
  const filtersActive = () => queryActive() || sourceFilter() !== ALL_NEWS_SOURCES;
  const sourceOptions = () => {
    const labels = new Map(health().map((entry) => [entry.id, entry.label]));
    return newsSourceIds(news()).map((id) => ({
      id,
      label: labels.get(id) ?? id.toUpperCase(),
    }));
  };
  const filteredNews = () => filterNewsItems(news(), query(), sourceFilter());
  const filteredLocalNews = () => filterNewsByQuery(selectedLocalNews(), query());
  const clearFilters = () => {
    setQuery('');
    setSourceFilter(ALL_NEWS_SOURCES);
  };
  let localNewsSection!: HTMLElement;
  // When the map selection moves to a new country, show its local headlines:
  // clear a text filter that hides them all, and bring the block into view.
  createEffect(
    on(
      mapSelected,
      (code, previous) => {
        if (!code || code === previous) return;
        if (queryActive() && selectedLocalNews().length > 0 && filteredLocalNews().length === 0) {
          setQuery('');
        }
        localNewsSection?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
      },
      { defer: true },
    ),
  );

  return (
    <div class="tab-pane">
      <div class="pane-label-row">
        <span class="section-label">NEWS HEADLINES</span>
        <Badge label={view().label} tone={view().tone} title={view().title} />
      </div>
      <p class="pane-note">
        Scheduled snapshot refreshed by GitHub Actions from Federal Reserve, ECB, U.S. EIA, BBC
        News, The Guardian, Al Jazeera, UN News, UN sanctions updates and CNBC RSS feeds, Google News country feeds and
        GDELT. Headline and link only — no summaries or images. Local headlines follow the country
        selected on the map.
      </p>
      <Show when={props.usingReplay}>
        <div class="inline-warn">
          REPLAY REWINDS CYBER TELEMETRY ONLY · NEWS STAYS AT THE LATEST SNAPSHOT
        </div>
      </Show>
      <Show when={snapshot()}>
        <div class="source-chip-row" aria-label="News source status">
          <For each={health()}>
            {(entry) => {
              const healthView = () => snapshotHealthView(entry);
              return (
                <Badge
                  label={`${entry.label.toUpperCase()} · ${healthView().label.split(' · ')[0]}`}
                  tone={healthView().tone}
                  title={healthView().title}
                />
              );
            }}
          </For>
        </div>
        <For each={health().filter((entry) => entry.status === 'error')}>
          {(entry) => (
            <div class="inline-warn">
              {entry.label.toUpperCase()} FAILED: {entry.error ?? 'unknown error'} ·{' '}
              {entry.fetched_at !== null
                ? `showing last good items from ${fmtUtcCompact(entry.fetched_at)}`
                : 'no previous items retained'}
            </div>
          )}
        </For>
        <div class="news-filter-bar" role="search" aria-label="Filter headlines">
          <input
            type="search"
            class="news-filter-input"
            placeholder="Filter headlines…"
            aria-label="Filter headlines by text"
            value={query()}
            onInput={(event) => setQuery(event.currentTarget.value)}
          />
          <label class="local-picker news-source-picker">
            <span>SOURCE</span>
            <select
              aria-label="Filter headlines by source"
              value={sourceFilter()}
              onChange={(event) => setSourceFilter(event.currentTarget.value)}
            >
              <option value={ALL_NEWS_SOURCES}>ALL SOURCES</option>
              <For each={sourceOptions()}>
                {(option) => <option value={option.id}>{option.label}</option>}
              </For>
            </select>
          </label>
          <Show when={filtersActive()}>
            <button type="button" class="mini-button" onClick={clearFilters}>
              CLEAR
            </button>
          </Show>
        </div>
        <div class="news-filter-status" aria-live="polite">
          SHOWING {filteredNews().length}/{news().length} HEADLINES
          <Show when={queryActive()}>
            {' '}
            · {selectedCountry() || 'LOCAL'} LOCAL {filteredLocalNews().length}/
            {selectedLocalNews().length}
          </Show>
        </div>
        <section
          class="news-local-section"
          ref={localNewsSection}
          aria-label="Local news by country"
        >
          <div class="pane-label-row">
            <span class="section-label">LOCAL NEWS · BY COUNTRY</span>
            <span class="pane-source">
              {mapLinkedCode()
                ? `MAP · ${mapLinkedCode()} · GOOGLE NEWS`
                : mapSelected()
                  ? `MAP · ${mapSelected()} · NO LOCAL NEWS`
                  : 'GOOGLE NEWS'}
            </span>
          </div>
          <p class="pane-note">
            The scheduled snapshot has local headlines for 174 countries. Countries with a Google
            News edition show local headlines in the local language; other countries in the
            snapshot show recent Google News search results that mention the country. Pick a
            country to highlight it on the map; click a country on a map or the 3D globe to show
            its local headlines here. Countries without snapshot rows show NO LOCAL NEWS.
          </p>
          <Show
            when={localCountries().length > 0}
            fallback={<div class="empty-inline">NO LOCAL NEWS IN THE SNAPSHOT</div>}
          >
          <div class="local-picker-row">
            <label class="local-picker">
              <span>COUNTRY</span>
              <select
                aria-label="Select country for local news"
                value={selectedCountry()}
                onChange={(event) => {
                  const code = event.currentTarget.value;
                  setPickedCountry(code);
                  props.onSelectCountry(code);
                }}
              >
                <Show
                  when={
                    selectedCountry() !== '' &&
                    !localCountries().some((country) => country.code === selectedCountry())
                  }
                >
                  <option value={selectedCountry()}>
                    {getCountryName(selectedCountry()) ?? selectedCountry()}
                  </option>
                </Show>
                <For each={localCountries()}>
                  {(country) => <option value={country.code}>{country.name}</option>}
                </For>
              </select>
            </label>
            <button
              type="button"
              class="mini-button"
              disabled={!selectedCountry()}
              title="Highlight this country on the map"
              onClick={() => props.onSelectCountry(selectedCountry())}
            >
              LOCATE
            </button>
          </div>
          <Show
            when={selectedLocalNews().length > 0}
            fallback={
              <div class="empty-inline">NO LOCAL HEADLINES FOR THIS COUNTRY IN THE SNAPSHOT</div>
            }
          >
            <Show
              when={filteredLocalNews().length > 0}
              fallback={<div class="empty-inline">NO HEADLINES MATCH THE FILTER</div>}
            >
              <ul class="news-list">
                <For each={filteredLocalNews()}>
                  {(item) => (
                    <NewsRow
                      item={item}
                      nowMs={props.nowMs}
                      lastVisit={props.lastVisit}
                      onLocate={() => props.onSelectCountry(item.country_code)}
                    />
                  )}
                </For>
              </ul>
            </Show>
          </Show>
          </Show>
        </section>
        <div class="pane-divider" />
        <section aria-label="Official sanctions updates">
          <div class="pane-label-row">
            <span class="section-label">OFFICIAL SANCTIONS UPDATES</span>
            <Show when={health().find(entry => entry.id === 'un_sanctions')}>
              {entry => <Badge label={snapshotHealthView(entry()).label} tone={snapshotHealthView(entry()).tone} title={snapshotHealthView(entry()).title} />}
            </Show>
          </div>
          <p class="pane-note">UN Security Council consolidated list updates. A notice is not a country-wide sanction, risk rating or market signal. No notices shown does not mean no sanctions exist.</p>
          <Show when={sanctions().length > 0} fallback={<div class="empty-inline">NO OFFICIAL NOTICES IN SNAPSHOT</div>}>
            <ul class="news-list"><For each={sanctions()}>{item => <NewsRow item={item} nowMs={props.nowMs} lastVisit={props.lastVisit} />}</For></ul>
          </Show>
        </section>
        <div class="pane-divider" />
        <div class="pane-label-row">
          <span class="section-label">WORLD HEADLINES</span>
          <span class="pane-source">RSS · GDELT</span>
        </div>
        <Show
          when={news().length > 0}
          fallback={
            <div class="empty-block compact">
              <div class="empty-title">NO NEWS ITEMS</div>
              <div class="empty-note">The snapshot has no valid news rows right now.</div>
            </div>
          }
        >
          <Show
            when={filteredNews().length > 0}
            fallback={<div class="empty-inline">NO HEADLINES MATCH THE FILTER</div>}
          >
            <ul class="news-list">
              <For each={filteredNews()}>
                {(item) => {
                  const code = newsItemCountryCode(item, snapshot());
                  return (
                    <NewsRow
                      item={item}
                      nowMs={props.nowMs}
                      lastVisit={props.lastVisit}
                      onLocate={
                        code
                          ? () => {
                              setQuery('');
                              props.onSelectCountry(code);
                            }
                          : undefined
                      }
                    />
                  );
                }}
              </For>
            </ul>
          </Show>
        </Show>
        <div class="truth-note">
          HEADLINES + LINKS ONLY · NO SUMMARIES OR IMAGES · NOT INVESTMENT ADVICE
        </div>
      </Show>
      <Show when={!snapshot()}>
        <SnapshotEmpty
          loading={props.loading}
          snapshotResult={snapshotResult()}
          onRetry={props.onRetry}
        />
      </Show>
      <div class="pane-divider" />
      <div class="pane-label-row">
        <span class="section-label">ABOUT THIS SNAPSHOT</span>
        <span class="pane-source">GITHUB ACTIONS</span>
      </div>
      <p class="pane-note">{snapshot()?.notice ?? MARKET_NOTICE}</p>
    </div>
  );
}

export function CountryLocalNews(props: {
  market: MarketOverview | null;
  cc: string;
  nowMs: number;
  onLocate: (cc: string) => void;
  lastVisit?: number | null;
}) {
  const snapshot = () =>
    props.market?.snapshot.status === 'ok' ? props.market.snapshot.data : null;
  const items = () => {
    const current = snapshot();
    return current ? localNewsForCountry(current, props.cc) : [];
  };
  const label = () => items()[0]?.country ?? props.cc;
  return (
    <>
      <div class="section-label spaced">LOCAL NEWS · {label().toUpperCase()}</div>
      <Show
        when={items().length > 0}
        fallback={
          <div class="empty-inline">
            {snapshot()
              ? 'NO LOCAL HEADLINES FOR THIS COUNTRY IN THE SNAPSHOT'
              : 'NO SNAPSHOT LOADED'}
          </div>
        }
      >
        <ul class="news-list">
          <For each={items()}>
            {(item) => (
              <NewsRow
                item={item}
                nowMs={props.nowMs}
                lastVisit={props.lastVisit}
                onLocate={() => props.onLocate(item.country_code)}
              />
            )}
          </For>
        </ul>
        <div class="pane-source">GOOGLE NEWS · HEADLINES + LINKS ONLY</div>
      </Show>
    </>
  );
}

/* ------------------------------------------------------------------------ */
/* MARITIME                                                                  */
/* ------------------------------------------------------------------------ */

export function MaritimePane(props: MarketPaneProps) {
  const portwatchResult = () => props.market?.portwatch ?? null;
  const portwatch = () =>
    portwatchResult()?.status === 'ok' ? portwatchResult()!.data ?? [] : [];
  const portwatchView = () => sourceFreshnessView(portwatchResult(), props.nowMs, props.loading);
  const maxTanker = () =>
    portwatch().reduce((max, row) => Math.max(max, row.tanker_transits), 0) || 1;

  const usgsResult = () => props.market?.usgs ?? null;
  const quakes = () => (usgsResult()?.status === 'ok' ? usgsResult()!.data ?? [] : []);
  const usgsView = () => sourceFreshnessView(usgsResult(), props.nowMs, props.loading);

  return (
    <div class="tab-pane">
      <div class="pane-label-row">
        <span class="section-label">CHOKEPOINT TRANSITS · IMF PORTWATCH</span>
        <Badge
          label={portwatchView().label}
          tone={portwatchView().tone}
          title={portwatchView().title}
        />
      </div>
      <p class="pane-note">
        Daily tanker and cargo transit counts per chokepoint as published by IMF PortWatch
        (AIS-derived). Zero is a reported value. Select a row to highlight it on the map.
      </p>
      <Show when={props.usingReplay}>
        <div class="inline-warn">
          REPLAY REWINDS CYBER TELEMETRY ONLY · MARITIME DATA STAYS AT THE LATEST FETCH
        </div>
      </Show>
      <Show when={portwatchResult()?.status === 'error'}>
        <div class="inline-error">
          PORTWATCH FAILED: {portwatchResult()?.error ?? 'request failed'}{' '}
          <button type="button" class="mini-button" onClick={() => props.onRetry()}>
            RETRY
          </button>
        </div>
      </Show>
      <Show
        when={portwatch().length > 0}
        fallback={
          <Show when={!props.loading && portwatchResult()?.status !== 'error'}>
            <div class="empty-block compact">
              <div class="empty-title">NO CHOKEPOINT TRANSITS</div>
              <div class="empty-note">IMF PortWatch returned no valid chokepoint rows.</div>
            </div>
          </Show>
        }
      >
        <ol class="rank-list">
          <For each={portwatch()}>
            {(row, index) => (
              <li>
                <button
                  type="button"
                  class="rank-row"
                  classList={{ selected: props.selectedChokepoint === row.portid }}
                  onClick={() =>
                    props.onSelectChokepoint(
                      props.selectedChokepoint === row.portid ? null : row.portid,
                    )
                  }
                  title={`Select ${row.portname} on the map`}
                >
                  <span class="rank-num">{String(index() + 1).padStart(2, '0')}</span>
                  <span class="rank-main">
                    <span class="rank-top">
                      <span class="rank-name">{row.portname}</span>
                      <span class="rank-value">
                        {formatNumber(row.tanker_transits, 0)} tankers
                      </span>
                    </span>
                    <span class="rank-bar" aria-hidden="true">
                      <span
                        style={{
                          width: `${Math.max(
                            2,
                            Math.min(100, (row.tanker_transits / maxTanker()) * 100),
                          )}%`,
                        }}
                      />
                    </span>
                    <span class="rank-sub">
                      {formatNumber(row.total_transits, 0)} total
                      {row.cargo_transits !== null
                        ? ` · ${formatNumber(row.cargo_transits, 0)} cargo`
                        : ''}{' '}
                      · {row.date}
                    </span>
                  </span>
                </button>
              </li>
            )}
          </For>
        </ol>
      </Show>

      <div class="pane-divider" />

      <div class="pane-label-row">
        <span class="section-label">SIGNIFICANT EARTHQUAKES · USGS M≥4.5 (24H)</span>
        <Badge label={usgsView().label} tone={usgsView().tone} title={usgsView().title} />
      </div>
      <Show when={usgsResult()?.status === 'error'}>
        <div class="inline-error">USGS FAILED: {usgsResult()?.error ?? 'request failed'}</div>
      </Show>
      <Show
        when={quakes().length > 0}
        fallback={
          <Show when={!props.loading && usgsResult()?.status !== 'error'}>
            <div class="empty-block compact">
              <div class="empty-title">NO M≥4.5 EARTHQUAKES</div>
              <div class="empty-note">No M≥4.5 events in the USGS all-day feed right now.</div>
            </div>
          </Show>
        }
      >
        <ul class="mini-list">
          <For each={quakes().slice(0, 12)}>
            {(event) => (
              <li class="mini-list-row quake-row">
                <span class="cat-badge tone-amber">M{event.magnitude.toFixed(1)}</span>
                <span class="mini-list-text">
                  <Show when={isHttpUrl(event.url)} fallback={<span>{event.place}</span>}>
                    <a href={event.url!} target="_blank" rel="noopener noreferrer">
                      {event.place} ↗
                    </a>
                  </Show>
                  <span class="dim">
                    {' '}
                    · {event.depth_km !== null
                      ? `${formatNumber(event.depth_km, 1)} km deep · `
                      : ''}
                    {fmtRelativeTime(event.time, props.nowMs)}
                  </span>
                </span>
                <Show when={event.tsunami}>
                  <span class="cat-badge tone-red">TSUNAMI</span>
                </Show>
              </li>
            )}
          </For>
        </ul>
      </Show>
      <div class="intel-footnote">
        PORTWATCH TRANSITS ARE A DAILY TRANSPORT INDICATOR, NOT A FORECAST · NO VESSEL-LEVEL
        TRACKING · USGS EVENTS AS PUBLISHED · M≥4.5 EARTHQUAKES ALSO APPEAR AS AMBER MARKERS ON THE
        FLAT MAP (QUAKES LAYER)
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------------ */
/* VESSELS (Digitraffic AIS, Finnish waterways, all ship types)              */
/* ------------------------------------------------------------------------ */

const VESSEL_LIST_LIMIT = 150;
const VESSEL_CLASS_ORDER: VesselClass[] = [
  'tanker',
  'cargo',
  'passenger',
  'tug',
  'service',
  'fishing',
  'pleasure',
  'other',
];

export function VesselsPane(props: MarketPaneProps) {
  const result = () => props.market?.vessels ?? null;
  const vessels = () => (result()?.status === 'ok' ? result()!.data ?? [] : []);
  const view = () => sourceFreshnessView(result(), props.nowMs, props.loading);
  const [classFilter, setClassFilter] = createSignal<'all' | VesselClass>('all');
  const counts = createMemo(() => {
    const map = new Map<VesselClass, number>();
    for (const row of vessels()) map.set(row.vessel_class, (map.get(row.vessel_class) ?? 0) + 1);
    return map;
  });
  const filtered = createMemo(() =>
    classFilter() === 'all'
      ? vessels()
      : vessels().filter((row) => row.vessel_class === classFilter()),
  );
  const listed = () => filtered().slice(0, VESSEL_LIST_LIMIT);
  const maxSpeed = () => filtered().reduce((max, row) => Math.max(max, row.speed_kn ?? 0), 0) || 1;
  const moving = () => vessels().filter((row) => (row.speed_kn ?? 0) >= 0.5).length;
  const slow = () => vessels().filter((row) => (row.speed_kn ?? 0) < 0.5).length;
  const observed = () => result()?.observed_at ?? null;
  const updatedLabel = () =>
    observed() !== null
      ? `${fmtRelativeTime(observed()!, props.nowMs)} · ${fmtUtcCompact(observed()!)}`
      : 'TIME UNKNOWN';

  return (
    <div class="tab-pane">
      <div class="pane-label-row">
        <span class="section-label">LIVE AIS VESSELS · DIGITRAFFIC</span>
        <Badge label={view().label} tone={view().tone} title={view().title} />
      </div>
      <p class="pane-note">
        All vessel classes that broadcast a position in Digitraffic's Finnish waterway coverage
        (Baltic Sea): tankers, cargo, passenger, tug, service, fishing, pleasure and other or
        unknown types. Positions update about once a minute. Select a row to highlight the vessel on
        the flat or tilted map; class-coloured glyphs show when the VESSELS layer is on.
      </p>
      <Show when={props.usingReplay}>
        <div class="inline-warn">
          REPLAY REWINDS CYBER TELEMETRY ONLY · AIS VESSEL POSITIONS STAY AT THE LATEST FETCH
        </div>
      </Show>
      <Show when={result()?.status === 'error'}>
        <div class="inline-error">
          DIGITRAFFIC AIS FAILED: {result()?.error ?? 'request failed'}{' '}
          <button type="button" class="mini-button" onClick={() => props.onRetry()}>
            RETRY
          </button>
        </div>
      </Show>
      <Show
        when={vessels().length > 0}
        fallback={
          <Show when={!props.loading && result()?.status !== 'error'}>
            <div class="empty-block compact">
              <div class="empty-title">NO LIVE VESSELS REPORTED</div>
              <div class="empty-note">
                Digitraffic AIS returned no vessels with a valid position.
              </div>
            </div>
          </Show>
        }
      >
        <div class="env-stats" aria-label="Vessel activity summary">
          <div class="env-stat">
            <span class="env-stat-key">VESSELS</span>
            <span class="env-stat-val">{formatNumber(vessels().length, 0)}</span>
          </div>
          <div class="env-stat">
            <span class="env-stat-key">UNDERWAY · ≥ 0.5 KN</span>
            <span class="env-stat-val tone-green">{formatNumber(moving(), 0)}</span>
          </div>
          <div class="env-stat">
            <span class="env-stat-key">STOPPED / SLOW</span>
            <span class="env-stat-val">{formatNumber(slow(), 0)}</span>
          </div>
          <div class="env-stat wide">
            <span class="env-stat-key">POSITION UPDATE</span>
            <span class="env-stat-val small">{updatedLabel()}</span>
          </div>
        </div>
        <div class="class-chip-row" role="group" aria-label="Filter vessels by class">
          <button
            type="button"
            class="class-chip"
            classList={{ active: classFilter() === 'all' }}
            aria-pressed={classFilter() === 'all'}
            onClick={() => setClassFilter('all')}
          >
            ALL <span class="class-chip-count">{vessels().length}</span>
          </button>
          <For each={VESSEL_CLASS_ORDER}>
            {(cls) => (
              <button
                type="button"
                class={`class-chip cat-${cls}`}
                classList={{ active: classFilter() === cls }}
                aria-pressed={classFilter() === cls}
                onClick={() => setClassFilter(cls)}
              >
                {VESSEL_CLASS_LABELS[cls].toUpperCase()}{' '}
                <span class="class-chip-count">{counts().get(cls) ?? 0}</span>
              </button>
            )}
          </For>
        </div>
        <Show
          when={filtered().length > 0}
          fallback={<div class="empty-inline">NO VESSELS IN THIS CLASS RIGHT NOW</div>}
        >
          <ol class="rank-list">
            <For each={listed()}>
              {(row, index) => (
                <li>
                  <button
                    type="button"
                    class="rank-row vessel-row"
                    classList={{ selected: props.selectedVessel === row.mmsi }}
                    onClick={() =>
                      props.onSelectVessel?.(props.selectedVessel === row.mmsi ? null : row.mmsi)
                    }
                    title={`Select ${row.name} on the map`}
                  >
                    <span class="rank-num">{String(index() + 1).padStart(2, '0')}</span>
                    <span class="rank-main">
                      <span class="rank-top">
                        <span class="rank-name">{row.name}</span>
                        <span class="rank-value">
                          {row.speed_kn !== null
                            ? `${formatNumber(row.speed_kn, 1)} kn`
                            : 'NO SPEED'}
                        </span>
                      </span>
                      <span class="rank-bar vessel-bar" aria-hidden="true">
                        <span
                          style={{
                            width: `${Math.max(2, Math.min(100, ((row.speed_kn ?? 0) / maxSpeed()) * 100))}%`,
                          }}
                        />
                      </span>
                      <span class="rank-sub">
                        <span class={`vessel-class-tag cat-${row.vessel_class}`}>
                          {row.class_label.toUpperCase()}
                        </span>{' '}
                        {row.type_label} · MMSI {row.mmsi}
                        {row.nav_status_label ? ` · ${row.nav_status_label}` : ''}
                        {row.heading_deg !== null
                          ? ` · HDG ${Math.round(row.heading_deg)}°`
                          : row.course_deg !== null
                            ? ` · COG ${Math.round(row.course_deg)}°`
                            : ''}
                        {row.destination ? ` · → ${row.destination}` : ''}
                        {row.draught_m !== null
                          ? ` · DRAUGHT ${formatNumber(row.draught_m, 1)} M`
                          : ''}
                      </span>
                    </span>
                  </button>
                </li>
              )}
            </For>
          </ol>
          <Show when={filtered().length > VESSEL_LIST_LIMIT}>
            <div class="pane-source">
              SHOWING {VESSEL_LIST_LIMIT} OF {filtered().length} VESSELS · FASTEST FIRST
            </div>
          </Show>
        </Show>
      </Show>
      <div class="intel-footnote">
        AIS VESSEL POSITIONS FROM DIGITRAFFIC (FINTRAFFIC) · ALL AIS SHIP TYPES · COVERAGE LIMITED
        TO FINNISH WATERWAYS / BALTIC SEA — NOT A GLOBAL AIS PICTURE · GLOBAL CHOKEPOINT TRANSITS
        ARE IN THE MARITIME TAB · SPEED ≥ 0.5 KN COUNTED AS UNDERWAY · NO SYNTHETIC VESSELS
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------------ */
/* MARKETS                                                                   */
/* ------------------------------------------------------------------------ */

const HISTORY_TRENDS: Array<{ key: HistoryTrendKey; label: string; format: (value: number) => string }> = [
  { key: 'news_count', label: 'WORLD HEADLINES', format: (value) => formatNumber(value, 0) },
  { key: 'local_news_count', label: 'LOCAL HEADLINES', format: (value) => formatNumber(value, 0) },
  { key: 'local_countries', label: 'LOCAL COVERAGE · COUNTRIES', format: (value) => formatNumber(value, 0) },
  { key: 'BRENT', label: 'BRENT CRUDE', format: (value) => formatNumber(value, 2) },
  { key: 'US10Y', label: 'US 10Y YIELD', format: (value) => `${formatNumber(value, 2)}%` },
  { key: 'VIX', label: 'CBOE VIX', format: (value) => formatNumber(value, 2) },
];

export function MarketsPane(props: MarketPaneProps) {
  const [historyWindowDays, setHistoryWindowDays] = createSignal<7 | 30>(7);
  const historyResult = () => props.history ?? null;
  const history = () => (historyResult()?.status === 'ok' ? historyResult()!.data : null);
  const historyView = () => sourceFreshnessView(historyResult(), props.nowMs, props.historyLoading ?? false);
  const historyDays = () => history()?.days ?? [];
  const historyRows = createMemo(() =>
    HISTORY_TRENDS.map((def) => ({
      ...def,
      trend: historyTrend(historyDays(), def.key, historyWindowDays()),
    })),
  );
  const snapshotResult = () => props.market?.snapshot ?? null;
  const snapshot = () => (snapshotResult()?.status === 'ok' ? snapshotResult()!.data : null);
  const snapshotView = () => sourceFreshnessView(snapshotResult(), props.nowMs, props.loading);
  const quotes = () => snapshot()?.quotes ?? [];

  const cryptoResult = () => props.market?.coingecko ?? null;
  const crypto = () => (cryptoResult()?.status === 'ok' ? cryptoResult()!.data ?? [] : []);
  const cryptoView = () => sourceFreshnessView(cryptoResult(), props.nowMs, props.loading);

  const fxResult = () => props.market?.frankfurter ?? null;
  const fx = () => (fxResult()?.status === 'ok' ? fxResult()!.data ?? [] : []);
  const fxView = () => sourceFreshnessView(fxResult(), props.nowMs, props.loading);
  const fxDate = () => fx()[0]?.date ?? null;

  const sources = () => (snapshot() ? snapshotSourceHealthList(snapshot()!, props.nowMs) : []);

  return (
    <div class="tab-pane">
      <div class="pane-label-row">
        <span class="section-label">MARKETS & MACRO</span>
        <Badge label={snapshotView().label} tone={snapshotView().tone} title={snapshotView().title} />
      </div>
      <p class="pane-note">
        Public market and maritime context only. Oil, yields and VIX are dated daily prints, not
        intraday prices. Nothing here is a recommendation.
      </p>
      <Show when={props.usingReplay}>
        <div class="inline-warn">
          REPLAY REWINDS CYBER TELEMETRY ONLY · MARKET DATA STAYS AT THE LATEST FETCH
        </div>
      </Show>
      <Show when={props.error && !props.market}>
        <div class="inline-error">
          MARKET FETCH FAILED: {props.error}{' '}
          <button type="button" class="mini-button" onClick={() => props.onRetry()}>
            RETRY
          </button>
        </div>
      </Show>

      <CountryMarkets country={props.selectedCountry} rates={fx()} onSelectCountry={props.onSelectCountry} />
      <div class="pane-divider" />
      <div class="pane-label-row">
        <span class="section-label">GLOBAL · ENERGY, RATES & VOLATILITY</span>
        <span class="pane-source">EIA · TREASURY · CBOE</span>
      </div>
      <Show
        when={snapshot()}
        fallback={
          <SnapshotEmpty
            loading={props.loading}
            snapshotResult={snapshotResult()}
            onRetry={props.onRetry}
          />
        }
      >
        <Show
          when={quotes().length > 0}
          fallback={<div class="empty-inline">NO QUOTES IN THE SNAPSHOT</div>}
        >
          <div class="quote-list">
            <For each={quotes()}>
              {(quote) => {
                const view = () => quoteView(quote, props.nowMs);
                return (
                  <article class="quote-row">
                    <div class="quote-top">
                      <span class="quote-symbol">{quote.symbol}</span>
                      <span class="quote-value">{formatQuoteValue(quote)}</span>
                      <Badge label={view().label} tone={view().tone} title={view().title} />
                    </div>
                    <div class="quote-meta">
                      <span>{quote.label}</span>
                      <span class="dim">
                        {quote.source ?? 'Snapshot'}
                        {quote.date ? ` · ${quote.date}` : ''}
                      </span>
                    </div>
                  </article>
                );
              }}
            </For>
          </div>
        </Show>
      </Show>

      <div class="pane-divider" />

      <div class="pane-label-row">
        <span class="section-label">CRYPTO · USD · COINGECKO</span>
        <Badge label={cryptoView().label} tone={cryptoView().tone} title={cryptoView().title} />
      </div>
      <Show when={cryptoResult()?.status === 'error'}>
        <div class="inline-error">
          COINGECKO FAILED: {cryptoResult()?.error ?? 'request failed'}
        </div>
      </Show>
      <Show
        when={crypto().length > 0}
        fallback={
          <Show when={!props.loading && cryptoResult()?.status !== 'error'}>
            <div class="empty-block compact">
              <div class="empty-title">NO CRYPTO QUOTES</div>
              <div class="empty-note">CoinGecko returned no BTC or ETH quote.</div>
            </div>
          </Show>
        }
      >
        <ul class="mini-list">
          <For each={crypto()}>
            {(coin) => (
              <li class="mini-list-row">
                <span class="cc-tag">{coin.symbol}</span>
                <span class="mini-list-text">
                  {coin.name} · 24H {formatSignedPercent(coin.change_24h_pct)}
                </span>
                <b class="quote-inline">
                  ${formatNumber(coin.usd, coin.usd >= 100 ? 0 : 2)}
                </b>
              </li>
            )}
          </For>
        </ul>
      </Show>

      <div class="pane-divider" />

      <div class="pane-label-row">
        <span class="section-label">FX · USD BASE · FRANKFURTER (ECB)</span>
        <Badge label={fxDate() && fxView().tone === 'green' ? `AS OF ${fxDate()}` : fxView().label} tone={fxView().tone} title={fxView().title} />
      </div>
      <Show when={fxResult()?.status === 'error'}>
        <div class="inline-error">
          FRANKFURTER FAILED: {fxResult()?.error ?? 'request failed'}
        </div>
      </Show>
      <Show
        when={fx().length > 0}
        fallback={
          <Show when={!props.loading && fxResult()?.status !== 'error'}>
            <div class="empty-block compact">
              <div class="empty-title">NO FX RATES</div>
              <div class="empty-note">Frankfurter returned no reference rates.</div>
            </div>
          </Show>
        }
      >
        <div class="fx-grid">
          <For each={fx()}>
            {(rate) => (
              <div
                class="fx-cell"
                title={`1 ${rate.base} = ${formatFxRate(rate.rate, rate.code)} ${rate.code}${
                  rate.date ? ` · ${rate.date}` : ''
                }`}
              >
                <span class="fx-pair">
                  {rate.base}/{rate.code}
                </span>
                <span class="fx-rate">{formatFxRate(rate.rate, rate.code)}</span>
              </div>
            )}
          </For>
        </div>
        <Show when={fxDate()}>
          <div class="pane-source">ECB REFERENCE RATES · {fxDate()}</div>
        </Show>
      </Show>

      <div class="pane-divider" />

      <div class="pane-label-row">
        <span class="section-label">SNAPSHOT SOURCES</span>
        <span class="pane-source">GITHUB ACTIONS</span>
      </div>
      <Show
        when={sources().length > 0}
        fallback={<div class="empty-inline">NO SNAPSHOT SOURCES LOADED</div>}
      >
        <ul class="mini-list">
          <For each={sources()}>
            {(entry) => {
              const healthView = () => snapshotHealthView(entry);
              return (
                <li class="mini-list-row source-row" title={healthView().title}>
                  <span class="mini-list-text">{entry.label}</span>
                  <Badge
                    label={healthView().label}
                    tone={healthView().tone}
                    title={healthView().title}
                  />
                </li>
              );
            }}
          </For>
        </ul>
        <For each={sources().filter((entry) => entry.status === 'error')}>
          {(entry) => (
            <div class="inline-warn">
              {entry.label.toUpperCase()} FAILED: {entry.error ?? 'unknown error'}
              {entry.fetched_at !== null
                ? ` · last OK ${fmtUtcCompact(entry.fetched_at)}`
                : ' · no previous fetch'}
            </div>
          )}
        </For>
      </Show>
      <div class="pane-divider" />

      <div class="pane-label-row">
        <span class="section-label">DAILY HISTORY · 7 / 30-DAY TRENDS</span>
        <Badge label={historyView().label} tone={historyView().tone} title={historyView().title} />
      </div>
      <p class="pane-note">
        {history()?.notice ?? HISTORY_NOTICE} One record per UTC day comes from the scheduled snapshot job; days
        without a record are skipped, never filled in.
      </p>
      <Show when={historyResult()?.status === 'error' || historyResult()?.status === 'missing'}>
        <div class="inline-warn">
          HISTORY {historyResult()?.status === 'missing' ? 'NOT PUBLISHED YET' : 'UNAVAILABLE'}:{' '}
          {historyResult()?.error ?? 'unknown error'}{' '}
          <Show when={props.onHistoryRetry}>
            <button type="button" class="mini-button" onClick={() => props.onHistoryRetry?.()}>
              RETRY
            </button>
          </Show>
        </div>
      </Show>
      <Show
        when={historyDays().length > 0}
        fallback={
          <Show when={!props.historyLoading && !historyResult()?.error && historyResult()?.status !== 'missing'}>
            <div class="empty-inline">NO DAILY HISTORY RECORDS YET</div>
          </Show>
        }
      >
        <div class="segmented history-window-toggle" role="group" aria-label="History window">
          <For each={[7, 30] as const}>
            {(days) => (
              <button
                type="button"
                class="seg-button"
                classList={{ active: historyWindowDays() === days }}
                aria-pressed={historyWindowDays() === days}
                onClick={() => setHistoryWindowDays(days)}
              >
                {days}D
              </button>
            )}
          </For>
        </div>
        <div class="history-grid">
          <For each={historyRows()}>
            {(row) => {
              const path = () => sparklinePath(row.trend.points, 120, 30);
              return (
                <article class="history-cell">
                  <div class="history-top">
                    <span class="history-label">{row.label}</span>
                    <span class="history-latest">
                      {row.trend.latest === null ? '—' : row.format(row.trend.latest)}
                    </span>
                  </div>
                  <Show
                    when={path()}
                    fallback={<div class="history-empty">NO RECORD IN WINDOW</div>}
                  >
                    <svg
                      class="history-spark"
                      viewBox="0 0 120 30"
                      role="img"
                      aria-label={`${row.label}: ${row.trend.points.length} daily records, latest ${row.trend.latest === null ? 'none' : row.format(row.trend.latest)}`}
                    >
                      <path d={path()} />
                    </svg>
                  </Show>
                  <div class="history-sub">
                    {row.trend.change_pct === null
                      ? row.trend.points.length === 1
                        ? '1 DAY RECORDED · NO CHANGE YET'
                        : 'NO CHANGE DATA'
                      : `${row.trend.change_pct > 0 ? '+' : ''}${formatNumber(row.trend.change_pct, 2)}% OVER ${row.trend.points.length} RECORDED DAYS`}
                  </div>
                </article>
              );
            }}
          </For>
        </div>
      </Show>

      <div class="truth-box">
        <div class="truth-title">NOT INVESTMENT ADVICE</div>
        <p>{MARKET_NOTICE}</p>
      </div>
    </div>
  );
}
