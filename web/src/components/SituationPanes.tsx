import { createEffect, createMemo, createSignal, For, Show } from 'solid-js';
import type { CountryWeather, HazardOverview, SpaceWeather } from '../lib/environment';
import { fmtRelativeTime, fmtUtcCompact, isHttpUrl } from '../lib/format';
import type { MarketOverview, MarketSourceResult } from '../lib/marketLive';
import {
  SIMILARITY_MODEL_HOST,
  SIMILARITY_MODEL_LICENSE,
  SIMILARITY_MODEL_NAME,
  SIMILARITY_SOURCE_TEXT,
  SIMILARITY_THRESHOLD,
  formatSimilarityScore,
  isSimilarityRow,
} from '../lib/similarity';
import { createLocalSimilarity } from '../lib/useLocalSimilarity';
import {
  SITUATION_FILTERS,
  SITUATION_FILTER_LABELS,
  SITUATION_SOURCE_LABELS,
  buildCountrySituation,
  buildGlobalTimeline,
  filterSituation,
  type SituationEvent,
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

interface SituationRowProps {
  event: SituationEvent;
  isCountry: boolean;
  nowMs: number;
  score?: number;
  onSelectCountry: (cc: string) => void;
  onSimilarity?: (event: SituationEvent) => void;
}

function SituationRow(props: SituationRowProps) {
  return (
    <li class={`mini-list-row sit-row sit-tone-${props.event.tone}`}>
      <span class={`cat-badge tone-${props.event.tone}`}>{props.event.badge}</span>
      <span class="mini-list-text">
        <span class="sit-title-line">
          <Show
            when={props.event.url && isHttpUrl(props.event.url)}
            fallback={<span class="sit-title">{props.event.title}</span>}
          >
            <a
              class="sit-title sit-link"
              href={props.event.url!}
              target="_blank"
              rel="noopener noreferrer"
            >
              {props.event.title} ↗
            </a>
          </Show>
          <span
            class="dim sit-time"
            title={
              props.event.time !== null
                ? fmtUtcCompact(props.event.time)
                : 'No timestamp in the source row'
            }
          >
            {props.event.time !== null ? fmtRelativeTime(props.event.time, props.nowMs) : 'TIME UNKNOWN'}
          </span>
        </span>
        <span class="sit-detail">{props.event.detail}</span>
        <span class="sit-meta">
          <span class="sit-source">{SITUATION_SOURCE_LABELS[props.event.source]}</span>
          <Show when={props.score !== undefined}>
            <span
              class="sit-sim-score"
              title="Cosine similarity between headline text; not a risk score"
            >
              MATCH {formatSimilarityScore(props.score!)}
            </span>
          </Show>
          <Show when={props.isCountry && props.event.scope === 'global'}>
            <span class="loc-chip subtle" title="Global context row, not tied to this country">
              GLOBAL
            </span>
          </Show>
          <Show when={props.event.cc}>
            <button
              type="button"
              class="cc-button sit-cc"
              title={`Open ${props.event.cc} country view`}
              onClick={() => props.onSelectCountry(props.event.cc!)}
            >
              {props.event.cc}
            </button>
          </Show>
          <Show
            when={props.score === undefined && props.onSimilarity && isSimilarityRow(props.event)}
          >
            <button
              type="button"
              class="mini-button sit-sim-button"
              data-sim-id={props.event.id}
              title="Find rows with similar headline text using a local model. No title leaves this tab."
              aria-label={`Find rows similar to ${props.event.title}`}
              onClick={() => props.onSimilarity?.(props.event)}
            >
              SIMILAR
            </button>
          </Show>
        </span>
      </span>
    </li>
  );
}

/**
 * Shared merged timeline for the COUNTRY situation block and the global
 * TIMELINE tab. It renders only rows from loaded feeds, keeps source and time
 * visible on every row, and never computes a score or verdict.
 *
 * Local similarity is opt-in: a click downloads the small MiniLM model from
 * Hugging Face (cached by the browser), uses the ONNX runtime served from
 * this site, and compares title vectors in a Web Worker. No title is sent to
 * a server, and original rows are never replaced.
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
  let paneRef: HTMLElement | undefined;
  let panelRef: HTMLDivElement | undefined;

  const local = createLocalSimilarity({ getEvents: () => result().events });
  const similarity = local.state;

  // Profile memos can notify with the same country code. Reset only when the
  // scope string really changes, so data refreshes do not clear an open view.
  let lastScope = `${props.mode}:${cc() ?? ''}`;
  createEffect(() => {
    const nextScope = `${props.mode}:${cc() ?? ''}`;
    if (nextScope === lastScope) return;
    lastScope = nextScope;
    setFilter('all');
    setLimit(PAGE_SIZE);
    local.reset();
  });

  const activeSimilarity = createMemo(() => {
    const state = similarity();
    return state.phase === 'idle' ? null : state;
  });
  const loadingSimilarity = createMemo(() => {
    const state = similarity();
    return state.phase === 'loading-model' || state.phase === 'embedding' ? state : null;
  });
  const readySimilarity = createMemo(() => {
    const state = similarity();
    return state.phase === 'ready' ? state : null;
  });
  const errorSimilarity = createMemo(() => {
    const state = similarity();
    return state.phase === 'error' ? state : null;
  });
  const loadingProgress = () => {
    const state = similarity();
    return state.phase === 'loading-model' ? state.progress : null;
  };
  const loadingStatus = () => {
    const state = similarity();
    if (state.phase === 'loading-model') {
      return state.progress !== null
        ? `LOADING LOCAL MODEL… ${Math.round(state.progress)}%`
        : 'LOADING LOCAL MODEL…';
    }
    if (state.phase === 'embedding') return 'COMPUTING LOCAL SIMILARITY IN THIS TAB…';
    return '';
  };

  const restoreSeedFocus = (seedId: string) => {
    queueMicrotask(() => {
      const buttons = Array.from(
        paneRef?.querySelectorAll<HTMLButtonElement>('button.sit-sim-button') ?? [],
      );
      const target = buttons.find((button) => button.dataset.simId === seedId);
      if (target) target.focus();
      else paneRef?.focus({ preventScroll: true });
    });
  };

  const closeSimilarity = () => {
    const current = similarity();
    const seedId = current.phase === 'idle' ? null : current.seed.id;
    local.clear();
    if (seedId) restoreSeedFocus(seedId);
  };

  // Bring a newly opened panel to the top of its scroll area and move
  // keyboard focus into it. Re-align on each phase change: when the short
  // loading panel grows into a tall match list, scroll anchoring can keep the
  // panel bottom fixed and push the header and seed out of view. Phase
  // changes also keep focus in the panel when a button such as RETRY is
  // replaced.
  let lastPhase = similarity().phase;
  createEffect(() => {
    const phase = similarity().phase;
    if (phase === lastPhase) return;
    lastPhase = phase;
    if (phase === 'idle') return;
    queueMicrotask(() => {
      const panel = panelRef;
      if (!panel) return;
      panel.scrollIntoView({ block: 'start', inline: 'nearest' });
      if (panel.contains(document.activeElement)) return;
      panel.focus({ preventScroll: true });
    });
    if (phase === 'loading-model' || phase === 'embedding') return;
    // After layout and scroll anchoring settle, keep the panel header in view.
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        const panel = panelRef;
        if (!panel) return;
        const rect = panel.getBoundingClientRect();
        const scroller = panel.closest<HTMLElement>('.tab-content');
        const scrollerRect = scroller?.getBoundingClientRect();
        const scrolls = Boolean(
          scroller && scrollerRect && scroller.scrollHeight > scroller.clientHeight + 1,
        );
        const top = scrolls && scrollerRect ? scrollerRect.top : 0;
        if (rect.top < top + 4) {
          panel.scrollIntoView({ block: 'start', inline: 'nearest' });
        }
      });
    });
  });

  const filtered = createMemo(() => filterSituation(result().events, filter()));
  const visible = () => filtered().slice(0, limit());
  const canShow = () => (isCountry() ? Boolean(cc()) : true);

  return (
    <section
      class="situation-pane"
      ref={(el) => {
        paneRef = el;
      }}
      tabIndex={-1}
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
        <CorrelationPane
          events={result().events}
          country={isCountry() ? cc() : null}
          nowMs={props.nowMs}
          replay={props.usingReplay}
          partial={props.loading || result().issues.length > 0 || result().limits.length > 0}
          onSelectCountry={props.onSelectCountry}
        />
        <Show when={similarity().phase === 'idle'}>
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
            <div
              class="pane-source sit-limits"
              title="Rows beyond a source cap stay in that source's own tab or panel"
            >
              CAPPED ·{' '}
              {result()
                .limits.map((limitRow) => `${limitRow.shown} OF ${limitRow.available} ${limitRow.label}`)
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
                  <SituationRow
                    event={event}
                    isCountry={isCountry()}
                    nowMs={props.nowMs}
                    onSelectCountry={props.onSelectCountry}
                    onSimilarity={(seed) => void local.start(seed)}
                  />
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

        <Show when={activeSimilarity()}>
          {(active) => (
            <div
              class="sit-sim-panel"
              role="region"
              aria-label="Local headline similarity"
              tabIndex={-1}
              ref={(el) => {
                panelRef = el;
              }}
            >
              <div class="pane-label-row">
                <span class="section-label">LOCAL SIMILARITY</span>
                <button type="button" class="mini-button" onClick={closeSimilarity}>
                  CLEAR
                </button>
              </div>
              <div class="sit-sim-seed">
                <span class={`cat-badge tone-${active().seed.tone}`}>{active().seed.badge}</span>
                <span class="sit-sim-seed-text">
                  <span class="pane-source">SEED ROW</span>
                  <span class="sit-sim-seed-title">{active().seed.title}</span>
                </span>
              </div>

              <Show when={loadingSimilarity()}>
                <div class="sit-sim-status" role="status">
                  <span>{loadingStatus()}</span>
                  <Show when={loadingProgress() !== null}>
                    <progress
                      class="sit-sim-progress"
                      max="100"
                      value={loadingProgress() ?? 0}
                      aria-label="Local model download progress"
                    />
                  </Show>
                </div>
                <div class="sit-sim-disclosure">
                  FIRST LOAD DOWNLOADS THE MODEL FILE (ABOUT 22 MB) FROM{' '}
                  {SIMILARITY_MODEL_HOST.toUpperCase()}. THE ONNX RUNTIME (ABOUT 27 MB) IS
                  SERVED FROM THIS SITE. BOTH ARE CACHED BY THE BROWSER. NO TITLE LEAVES THIS TAB.
                </div>
              </Show>

              <Show when={errorSimilarity()}>
                {(state) => (
                  <>
                    <div class="inline-error sit-sim-error" role="alert">
                      LOCAL MODEL ERROR: {state().message}
                    </div>
                    <div class="sit-sim-disclosure">
                      SOURCE ROWS ARE NOT AFFECTED. CHECK THAT THIS BROWSER CAN REACH{' '}
                      {SIMILARITY_MODEL_HOST.toUpperCase()}, THEN RETRY.
                    </div>
                    <div class="local-picker-row sit-sim-actions">
                      <button
                        type="button"
                        class="mini-button sit-sim-retry"
                        onClick={() => void local.start(state().seed)}
                      >
                        RETRY
                      </button>
                      <button type="button" class="mini-button" onClick={closeSimilarity}>
                        BACK TO LIST
                      </button>
                    </div>
                  </>
                )}
              </Show>

              <Show when={readySimilarity()}>
                {(state) => (
                  <>
                    <div class="sit-sim-meta" role="status">
                      <span>
                        MODEL {SIMILARITY_MODEL_NAME} ({SIMILARITY_MODEL_LICENSE}) · COSINE ≥{' '}
                        {SIMILARITY_THRESHOLD.toFixed(2)} · SNAPSHOT AT CLICK TIME
                      </span>
                      <span>
                        SEARCHED {state().searched} OF {state().eligibleTotal} TITLES
                        {state().eligibleTotal > state().searched ? ' (NEWEST + SEED)' : ''}
                      </span>
                      <span class="sit-sim-meta-note">
                        TEXT SIMILARITY ONLY, NOT A RISK SCORE. NO TITLE LEAVES THIS TAB.
                        ENGLISH-TRAINED MODEL; OTHER LANGUAGES APPROXIMATE. ELIGIBLE ROWS:{' '}
                        {SIMILARITY_SOURCE_TEXT}. SOURCE AND TIME SHOWN PER ROW.
                      </span>
                    </div>
                    <Show
                      when={state().matches.length > 0}
                      fallback={
                        <div class="empty-block compact">
                          <div class="empty-title">NO SIMILAR ROWS</div>
                          <div class="empty-note">
                            No other loaded title scored at or above{' '}
                            {SIMILARITY_THRESHOLD.toFixed(2)}. The source rows are unchanged.
                          </div>
                        </div>
                      }
                    >
                      <ul class="mini-list sit-list" aria-label="Similar events">
                        <For each={state().matches}>
                          {(match) => (
                            <SituationRow
                              event={match.event}
                              isCountry={isCountry()}
                              nowMs={props.nowMs}
                              score={match.score}
                              onSelectCountry={props.onSelectCountry}
                            />
                          )}
                        </For>
                      </ul>
                      <div class="sit-foot">
                        <span class="sit-sim-foot-note">
                          SHOWING {state().matches.length} OF {state().totalMatches} MATCHES. SORTED BY
                          SIMILARITY. HIGHER SCORE MEANS MORE SIMILAR TEXT.
                        </span>
                        <button type="button" class="mini-button" onClick={closeSimilarity}>
                          BACK TO LIST
                        </button>
                      </div>
                    </Show>
                  </>
                )}
              </Show>
            </div>
          )}
        </Show>
      </Show>
      <div class="intel-footnote">
        MERGED VIEW OF LOADED FEEDS · SOURCE AND TIME SHOWN PER ROW · NO RISK SCORE OR VERDICT IS
        COMPUTED · AIS COVERAGE IS FINNISH WATERS / BALTIC SEA · SIMILARITY IS OPT-IN AND RUNS IN
        THIS TAB
      </div>
    </section>
  );
}
