import { createMemo, createSignal, For, Show } from 'solid-js';
import { fmtUtcCompact } from '../lib/format';
import type { MarketSnapshot } from '../lib/marketLive';
import type { SearchableCountry } from '../lib/search';
import { countNewLocalForCountry } from '../lib/watchlist';

export interface WatchlistPanelProps {
  countries: SearchableCountry[];
  watchlist: string[];
  lastVisit: number | null;
  snapshot: MarketSnapshot | null;
  selectedCountry: string | null;
  onSelect: (cc: string) => void;
  onToggle: (cc: string) => void;
}

function nameFor(countries: SearchableCountry[], cc: string): string {
  return countries.find((country) => country.cc === cc)?.name ?? cc;
}

/**
 * Local watchlist panel: star countries, see local-news counts and how many
 * headlines were published since the previous visit. Stored only in this
 * browser; nothing is sent anywhere.
 */
export function WatchlistPanel(props: WatchlistPanelProps) {
  const [pick, setPick] = createSignal('');
  const available = createMemo(() => props.countries.filter((country) => !props.watchlist.includes(country.cc)));
  const localCount = (cc: string) =>
    props.snapshot ? props.snapshot.local_news.filter((item) => item.country_code === cc).length : 0;

  function addPicked(): void {
    const code = pick();
    if (!code) return;
    props.onToggle(code);
    setPick('');
  }

  return (
    <section class="panel watchlist-panel" aria-label="Local country watchlist">
      <header class="panel-head">
        <div>
          <div class="panel-kicker">LOCAL MONITOR</div>
          <h2 class="panel-title">WATCHLIST</h2>
        </div>
        <span class="count-chip" classList={{ hot: props.watchlist.length > 0 }}>
          {props.watchlist.length} WATCHED
        </span>
      </header>

      <p class="pane-note">
        Star countries to keep them here. NEW counts local headlines published after your previous visit. Stored only
        in this browser.
      </p>

      <Show
        when={props.watchlist.length > 0}
        fallback={
          <div class="empty-block compact">
            <div class="empty-title">NO WATCHED COUNTRIES</div>
            <div class="empty-note">
              Pick a country below, or press ★ in the COUNTRY tab, or run “Watch selected country” in the command palette.
            </div>
          </div>
        }
      >
        <ul class="watch-list">
          <For each={props.watchlist}>
            {(cc) => {
              const fresh = () => countNewLocalForCountry(props.snapshot, cc, props.lastVisit);
              const total = () => localCount(cc);
              return (
                <li class="watch-row" classList={{ selected: props.selectedCountry === cc }}>
                  <button
                    type="button"
                    class="watch-open"
                    onClick={() => props.onSelect(cc)}
                    title={`Open ${nameFor(props.countries, cc)}`}
                  >
                    <span class="cc-tag">{cc}</span>
                    <span class="watch-name">{nameFor(props.countries, cc)}</span>
                    <Show when={fresh() > 0}>
                      <span class="new-badge" title="Local headlines published since your last visit">
                        NEW {fresh()}
                      </span>
                    </Show>
                    <span class="watch-count">
                      {props.snapshot ? `${total()} LOCAL` : 'NO SNAPSHOT'}
                    </span>
                  </button>
                  <button
                    type="button"
                    class="icon-button"
                    onClick={() => props.onToggle(cc)}
                    title={`Remove ${cc} from watchlist`}
                    aria-label={`Remove ${nameFor(props.countries, cc)} from watchlist`}
                  >
                    ✕
                  </button>
                </li>
              );
            }}
          </For>
        </ul>
      </Show>

      <div class="watch-add-row">
        <label class="local-picker">
          <span>ADD COUNTRY</span>
          <select
            aria-label="Add a country to the watchlist"
            value={pick()}
            onChange={(event) => setPick(event.currentTarget.value)}
          >
            <option value="">SELECT COUNTRY…</option>
            <For each={available()}>{(country) => <option value={country.cc}>{country.name}</option>}</For>
          </select>
        </label>
        <button type="button" class="mini-button" disabled={!pick()} onClick={addPicked}>
          ★ WATCH
        </button>
      </div>

      <div class="rule-foot">
        <span class="dim">
          {props.lastVisit ? `LAST VISIT ${fmtUtcCompact(props.lastVisit)} UTC` : 'FIRST VISIT — NEW MARKERS START NEXT VISIT'}
        </span>
      </div>
    </section>
  );
}
