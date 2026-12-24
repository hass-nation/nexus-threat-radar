import { createEffect, createMemo, createSignal, For, on, Show } from 'solid-js';
import type { CountryWeather, HazardOverview, SpaceWeather } from '../lib/environment';
import { fmtRelativeTime, fmtUtcCompact, isHttpUrl } from '../lib/format';
import type { MarketOverview, MarketSourceResult } from '../lib/marketLive';
import {
  SITUATION_FILTERS,
  SITUATION_FILTER_LABELS,
  SITUATION_SOURCE_LABELS,
  buildCountrySituation,
  buildGlobalTimeline,
  filterSituation,
  type SituationFilter,
  type SituationResult,
} from '../lib/situation';
import type { Overview } from '../lib/types';
import { CorrelationPane } from './CorrelationPane';

export interface SituationPaneProps {
  mode: 'country' | 'global';
  overview: Overview | null;
  market: MarketOverview | null;
  hazards: HazardOverview | null;
  space: MarketSourceResult<SpaceWeather> | null;
  countryWeather: MarketSourceResult<CountryWeather> | null;
  selectedCountry: string | null;
  nowMs: number;
  usingReplay: boolean;
  loading: boolean;
  onSelectCountry: (cc: string) => void;
  onOpenTab: (tab: 'country' | 'timeline') => void;
}

const PAGE_SIZE = 60;

/**
 * Shared merged timeline for the COUNTRY situation block and the global
 * TIMELINE tab. It renders only rows from loaded feeds, keeps source and time
 * visible on every row, and never computes a score or verdict.
 */
export function SituationPane(props: SituationPaneProps) {
  const isCountry = () => props.mode === 'country';
  const cc = () => (props.selectedCountry ?? '').trim().toUpperCase() || null;

  const result = createMemo<SituationResult>(() =>
    isCountry()
      ? buildCountrySituation({
          country: cc(),
          overview: props.overview,
          market: props.market,
          hazards: props.hazards,
          space: props.space,
          countryWeather: props.countryWeather,
          weatherCountry: cc(),
        })
      : buildGlobalTimeline({
          overview: props.overview,
          market: props.market,
          hazards: props.hazards,
          space: props.space,
          countryWeather: props.countryWeather,
          weatherCountry: cc(),
        }),
  );

  const [filter, setFilter] = createSignal<SituationFilter>('all');
  const [limit, setLimit] = createSignal(PAGE_SIZE);
  createEffect(
    on(
      () => `${props.mode}:${cc() ?? ''}`,
      () => {
        setFilter('all');
        setLimit(PAGE_SIZE);
      },
      { defer: true },
    ),
  );

  const filtered = createMemo(() => filterSituation(result().events, filter()));
  const visible = () => filtered().slice(0, limit());
  const canShow = () => (isCountry() ? Boolean(cc()) : true);

  return (
    <section
      class="situation-pane"
      aria-label={
        isCountry()
          ? `Country situation timeline for ${cc() ?? 'no country'}`
          : 'Global event timeline'
      }
    >
      <div class="pane-label-row">
        <span class="section-label">
          {isCountry() ? `SITUATION · MERGED TIMELINE · ${cc() ?? '—'}` : 'GLOBAL EVENT TIMELINE · ALL SOURCES'}
        </span>
        <span
          class={`mini-chip ${
            result().issues.length > 0
              ? 'tone-red'
              : result().events.length > 0
                ? 'tone-green'
                : 'tone-amber'
          }`}
        >
          {result().events.length} EVENTS
        </span>
      </div>
      <p class="pane-note">
        {isCountry()
          ? `Newest first. USGS quakes within 1000 km; GDACS alerts and NASA EONET events in or near ${cc() ?? 'the country'}; IODA outages touching ${cc() ?? 'the country'}; local news and world headlines that name ${cc() ?? 'the country'}; Open-Meteo weather at the label point; PortWatch chokepoints within 2500 km; Digitraffic vessels within 1500 km. NOAA SWPC space weather and recent BGP events appear as GLOBAL context.`
          : 'Newest first from every loaded feed: USGS quakes, GDACS alerts, NASA EONET events, IODA outages, BGP events, world headlines, NOAA SWPC space weather, all PortWatch chokepoints, one Digitraffic AIS snapshot and weather for the selected country (select a country to load Open-Meteo weather). Chokepoints are daily rows dated 00:00 UTC.'}
      </p>
      <div class="local-picker-row">
        <Show when={isCountry()}>
          <button type="button" class="mini-button" onClick={() => props.onOpenTab('timeline')}>
            GLOBAL TIMELINE →
          </button>
        </Show>
        <Show when={!isCountry() && cc()}>
          <button type="button" class="mini-button" onClick={() => props.onOpenTab('country')}>
            {cc()} SITUATION →
          </button>
        </Show>
        <Show when={props.loading}>
          <span class="pane-source" role="status">
            LOADING FEEDS…
          </span>
        </Show>
      </div>
      <Show when={props.usingReplay}>
        <div class="inline-warn">
          REPLAY REWINDS CYBER TELEMETRY ONLY · OTHER FEEDS STAY AT THE LATEST FETCH
        </div>
      </Show>
      <Show when={result().issues.length > 0}>
        <div class="inline-error">FEEDS UNAVAILABLE: {result().issues.join(' · ').toUpperCase()}</div>
      </Show>

      <Show
        when={canShow()}
        fallback={
          <div class="empty-block compact">
            <div class="empty-title">NO COUNTRY SELECTED</div>
            <div class="empty-note">
              Pick a country on the map, in a ranking or from the watchlist to see its merged
              situation timeline. The GLOBAL TIMELINE tab covers all countries.
            </div>
          </div>
        }
      >
        <CorrelationPane events={result().events} country={isCountry() ? cc() : null}
          nowMs={props.nowMs} replay={props.usingReplay}
          partial={props.loading || result().issues.length > 0 || result().limits.length > 0}
          onSelectCountry={props.onSelectCountry} />
        <div class="class-chip-row sit-filters" role="group" aria-label="Filter timeline by source">
          <For each={SITUATION_FILTERS}>
            {(item) => (
              <button
                type="button"
                class="class-chip"
                classList={{ active: filter() === item }}
                aria-pressed={filter() === item}
                onClick={() => {
                  setFilter(item);
                  setLimit(PAGE_SIZE);
                }}
              >
                {SITUATION_FILTER_LABELS[item]}
                <span class="class-chip-count">
                  {item === 'all' ? result().events.length : result().counts[item]}
                </span>
              </button>
            )}
          </For>
        </div>
        <Show when={result().limits.length > 0}>
          <div class="pane-source sit-limits" title="Rows beyond a source cap stay in that source's own tab or panel">
            CAPPED ·{' '}
            {result()
              .limits.map((limit) => `${limit.shown} OF ${limit.available} ${limit.label}`)
              .join(' · ')}
          </div>
        </Show>

        <Show
          when={filtered().length > 0}
          fallback={
            <div class="empty-block compact">
              <div class="empty-title">
                {filter() === 'all'
                  ? isCountry()
                    ? `NO SITUATION EVENTS FOR ${cc()}`
                    : 'NO TIMELINE EVENTS'
                  : `NO ROWS FOR ${SITUATION_FILTER_LABELS[filter()]}`}
              </div>
              <div class="empty-note">
                Rows come only from loaded sources. Nothing is estimated or filled in.
              </div>
            </div>
          }
        >
          <ul
            class="mini-list sit-list"
            aria-label={isCountry() ? `Merged situation events for ${cc()}` : 'Merged global events'}
          >
            <For each={visible()}>
              {(event) => (
                <li class={`mini-list-row sit-row sit-tone-${event.tone}`}>
                  <span class={`cat-badge tone-${event.tone}`}>{event.badge}</span>
                  <span class="mini-list-text">
                    <span class="sit-title-line">
                      <Show
                        when={event.url && isHttpUrl(event.url)}
                        fallback={<span class="sit-title">{event.title}</span>}
                      >
                        <a
                          class="sit-title sit-link"
                          href={event.url!}
                          target="_blank"
                          rel="noopener noreferrer"
                        >
                          {event.title} ↗
                        </a>
                      </Show>
                      <span
                        class="dim sit-time"
                        title={
                          event.time !== null
                            ? fmtUtcCompact(event.time)
                            : 'No timestamp in the source row'
                        }
                      >
                        {event.time !== null ? fmtRelativeTime(event.time, props.nowMs) : 'TIME UNKNOWN'}
                      </span>
                    </span>
                    <span class="sit-detail">{event.detail}</span>
                    <span class="sit-meta">
                      <span class="sit-source">{SITUATION_SOURCE_LABELS[event.source]}</span>
                      <Show when={isCountry() && event.scope === 'global'}>
                        <span class="loc-chip subtle" title="Global context row, not tied to this country">
                          GLOBAL
                        </span>
                      </Show>
                      <Show when={event.cc}>
                        <button
                          type="button"
                          class="cc-button sit-cc"
                          title={`Open ${event.cc} country view`}
                          onClick={() => props.onSelectCountry(event.cc!)}
                        >
                          {event.cc}
                        </button>
                      </Show>
                    </span>
                  </span>
                </li>
              )}
            </For>
          </ul>
          <div class="sit-foot">
            <span class="pane-source">
              SHOWING {visible().length} OF {filtered().length} · NEWEST FIRST · UNDATED ROWS LAST
            </span>
            <Show when={filtered().length > limit()}>
              <button
                type="button"
                class="mini-button"
                onClick={() => setLimit((value) => value + PAGE_SIZE)}
              >
                SHOW MORE
              </button>
            </Show>
          </div>
        </Show>
      </Show>
      <div class="intel-footnote">
        MERGED VIEW OF LOADED FEEDS · SOURCE AND TIME SHOWN PER ROW · NO RISK SCORE OR VERDICT IS
        COMPUTED · AIS COVERAGE IS FINNISH WATERS / BALTIC SEA
      </div>
    </section>
  );
}
