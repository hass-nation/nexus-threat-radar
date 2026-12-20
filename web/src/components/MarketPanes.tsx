import { For, Show } from 'solid-js';
import {
  fmtRelativeTime,
  fmtUtcCompact,
  formatNumber,
  isHttpUrl,
} from '../lib/format';
import {
  MARKET_NOTICE,
  SNAPSHOT_NEWS_SOURCE_IDS,
  snapshotSourceHealthList,
  type MarketOverview,
  type MarketSnapshot,
  type MarketSourceResult,
  type SnapshotNewsItem,
} from '../lib/marketLive';
import {
  formatFxRate,
  formatQuoteValue,
  formatSignedPercent,
  quoteView,
  snapshotHealthView,
  sourceFreshnessView,
} from '../lib/marketView';

const NEWS_SOURCE_TAGS: Record<string, string> = {
  fed: 'FED',
  ecb: 'ECB',
  eia: 'EIA',
  bbc: 'BBC',
  guardian: 'GUARDIAN',
  aljazeera: 'AL JAZEERA',
  un: 'UN NEWS',
  cnbc: 'CNBC',
  gdelt: 'GDELT',
};

export interface MarketPaneProps {
  market: MarketOverview | null;
  loading: boolean;
  error: string | null;
  nowMs: number;
  usingReplay: boolean;
  onRetry: () => void;
  selectedChokepoint: string | null;
  onSelectChokepoint: (portid: string | null) => void;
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

  return (
    <div class="tab-pane">
      <div class="pane-label-row">
        <span class="section-label">NEWS HEADLINES</span>
        <Badge label={view().label} tone={view().tone} title={view().title} />
      </div>
      <p class="pane-note">
        Scheduled snapshot refreshed by GitHub Actions from Federal Reserve, ECB, U.S. EIA, BBC
        News, The Guardian, Al Jazeera, UN News and CNBC RSS feeds plus GDELT. Headline and link
        only — no summaries or images.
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
        <Show
          when={news().length > 0}
          fallback={
            <div class="empty-block compact">
              <div class="empty-title">NO NEWS ITEMS</div>
              <div class="empty-note">The snapshot has no valid news rows right now.</div>
            </div>
          }
        >
          <ul class="news-list">
            <For each={news()}>
              {(item: SnapshotNewsItem) => (
                <li class="news-row">
                  <div class="news-meta">
                    <span class="cat-badge">
                      {NEWS_SOURCE_TAGS[item.source_id] ?? item.source_id.toUpperCase()}
                    </span>
                    <Show when={item.domain}>
                      <span class="news-domain">{item.domain}</span>
                    </Show>
                    <span
                      class="news-time"
                      title={
                        item.published_at !== null
                          ? fmtUtcCompact(item.published_at)
                          : 'published time unknown'
                      }
                    >
                      {item.published_at !== null
                        ? fmtRelativeTime(item.published_at, props.nowMs)
                        : 'TIME UNKNOWN'}
                    </span>
                  </div>
                  <Show
                    when={isHttpUrl(item.url)}
                    fallback={<span class="news-title">{item.title}</span>}
                  >
                    <a
                      class="news-title news-link"
                      href={item.url!}
                      target="_blank"
                      rel="noopener noreferrer"
                      title={item.title}
                    >
                      {item.title} ↗
                    </a>
                  </Show>
                </li>
              )}
            </For>
          </ul>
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
        TRACKING · USGS EVENTS AS PUBLISHED
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------------ */
/* MARKETS                                                                   */
/* ------------------------------------------------------------------------ */

export function MarketsPane(props: MarketPaneProps) {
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

      <div class="pane-label-row">
        <span class="section-label">ENERGY, RATES & VOLATILITY</span>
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
        <Badge label={fxView().label} tone={fxView().tone} title={fxView().title} />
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
      <div class="truth-box">
        <div class="truth-title">NOT INVESTMENT ADVICE</div>
        <p>{MARKET_NOTICE}</p>
      </div>
    </div>
  );
}
