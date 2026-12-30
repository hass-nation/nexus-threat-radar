import { For, Show, createEffect, createMemo, createSignal, onMount, type JSX } from 'solid-js';
import {
  fmtRelativeTime,
  fmtUtcDateShort,
  formatCompact,
  formatNumber,
  isHttpUrl,
} from '../lib/format';
import { formatQuoteValue } from '../lib/marketView';
import type { MarketOverview } from '../lib/marketLive';
import {
  KNOWN_TICKERS,
  TERMINAL_LOOKUP_PROVIDERS,
  TERMINAL_PROVIDER_COUNT,
  TERMINAL_SOURCE_DEFS,
  formatBps,
  formatClockTime,
  formatCompactTime,
  formatCryptoPrice,
  formatProbability,
  formatSignedPercentValue,
  formatUsd,
  formatUsdCompact,
  lookupAnnouncementText,
  terminalFreshness,
  terminalPanelHealth,
  type IpLookupResult,
  type TerminalFreshnessView,
  type TerminalLookupOutcome,
  type TerminalPanelHealth,
  type TerminalSearchHit,
  type TerminalSourceKey,
  type TerminalTimeMode,
  type TickerLookupResult,
  type CveLookupResult,
} from '../lib/terminal';
import { loadTimeMode, localStorageOrNull, saveTimeMode } from '../lib/terminalStore';
import type { TerminalDesk } from '../lib/createTerminalDesk';

export interface TerminalScreenProps {
  desk: TerminalDesk;
  market: MarketOverview | null;
  nowMs: number;
  onBack: () => void;
}

interface PanelProps {
  desk: TerminalDesk;
  market: MarketOverview | null;
  nowMs: number;
  timeMode: TerminalTimeMode;
}

/* ------------------------------------------------------------------------ */
/* Small helpers                                                            */
/* ------------------------------------------------------------------------ */

function changeTone(value: number | null | undefined): string {
  if (typeof value !== 'number' || !Number.isFinite(value) || Math.abs(value) < 0.005) {
    return 'term-flat';
  }
  return value > 0 ? 'term-up' : 'term-down';
}

function signedInteger(value: number): string {
  const rounded = Math.round(value);
  return `${rounded > 0 ? '+' : ''}${rounded}`;
}

function shortSecurityLabel(security: string): string {
  const lower = security.toLowerCase();
  if (lower.includes('inflation-protected')) return 'TIPS';
  if (lower.includes('floating rate')) return 'FRN';
  return security.replace(/^Treasury\s+/i, '');
}

function shortUtcSlot(iso: string): string {
  const match = /T(\d{2}:\d{2})/.exec(iso);
  return match ? match[1] : iso;
}

function fuelLabel(fuel: string): string {
  return fuel ? fuel.charAt(0).toUpperCase() + fuel.slice(1) : '';
}

function dateLabel(isoDate: string): string {
  const ms = Date.parse(`${isoDate}T00:00:00Z`);
  return Number.isFinite(ms) ? fmtUtcDateShort(ms) : isoDate;
}

function fearTone(value: number): string {
  if (value <= 25) return 'term-down';
  if (value >= 75) return 'term-up';
  return 'term-amber';
}

function carbonTone(index: string): string {
  const clean = index.toLowerCase();
  if (clean === 'low') return 'tone-green';
  if (clean === 'moderate') return 'tone-amber';
  if (clean === 'high' || clean === 'very high') return 'tone-red';
  return 'tone-dim';
}

function panelRefresh(props: PanelProps, ...sources: TerminalSourceKey[]) {
  return {
    onRefresh: () => void props.desk.refreshSources(sources),
    refreshing: sources.some((key) => props.desk.loading(key)),
  };
}

function shortIssue(text: string): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  return clean.length > 28 ? `${clean.slice(0, 27)}…` : clean;
}

function sparklinePoints(values: number[]): string {
  const min = Math.min(...values);
  const max = Math.max(...values);
  const span = max - min;
  const width = 240;
  const top = 4;
  const height = 36;
  return values
    .map((value, index) => {
      const x = values.length === 1 ? 0 : (index / (values.length - 1)) * width;
      const y = span <= 0 ? top + height / 2 : top + (1 - (value - min) / span) * height;
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(' ');
}

function utcTitle(ms: number): string {
  return `UTC: ${formatCompactTime(ms, 'utc')}`;
}

function localTimeZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'device local time';
  } catch {
    return 'device local time';
  }
}

/* ------------------------------------------------------------------------ */
/* Shared panel chrome                                                      */
/* ------------------------------------------------------------------------ */

function SourceBadge(props: { desk: TerminalDesk; source: TerminalSourceKey; nowMs: number }) {
  const view = createMemo<TerminalFreshnessView>(() =>
    terminalFreshness(
      props.desk.results()[props.source],
      TERMINAL_SOURCE_DEFS[props.source],
      props.nowMs,
      props.desk.loading(props.source),
    ),
  );
  return (
    <span class={`mini-chip tone-${view().tone} term-source-badge`} title={view().title}>
      {view().label}
    </span>
  );
}

function SourceNotice(props: {
  desk: TerminalDesk;
  source: TerminalSourceKey;
  empty?: boolean;
  emptyLabel?: string;
}) {
  const result = () => props.desk.results()[props.source];
  const retry = () => void props.desk.refreshSource(props.source, true);
  return (
    <Show
      when={result()?.status === 'error'}
      fallback={
        <>
          <Show when={result()?.error}>
            <div class="term-empty term-error" role="status">
              <span>LAST GOOD: refresh failed: {result()!.error}</span>
              <button type="button" class="mini-button" onClick={retry}>
                RETRY
              </button>
            </div>
          </Show>
          <Show when={result()?.warning}>
            <div class="term-empty term-warning" role="status">
              <span>PARTIAL: {result()!.warning}</span>
              <button type="button" class="mini-button" onClick={retry}>
                RETRY
              </button>
            </div>
          </Show>
          <Show when={!result()}>
            <div class="term-empty term-pending">
              {props.desk.loading(props.source) ? 'LOADING…' : 'NOT LOADED YET'}
            </div>
          </Show>
          <Show when={result()?.status === 'ok' && !result()?.error && props.empty}>
            <div class="term-empty">{props.emptyLabel ?? 'NO ROWS REPORTED'}</div>
          </Show>
        </>
      }
    >
      <div class="term-empty term-error" role="status">
        <span>
          {TERMINAL_SOURCE_DEFS[props.source].provider} unavailable: {result()?.error ?? 'request failed'}
        </span>
        <button type="button" class="mini-button" onClick={retry}>
          RETRY
        </button>
      </div>
    </Show>
  );
}

function Panel(props: {
  id?: string;
  title: string;
  head?: JSX.Element;
  class?: string;
  onRefresh?: () => void;
  refreshing?: boolean;
  children: JSX.Element;
}) {
  return (
    <section id={props.id} class={`term-panel ${props.class ?? ''}`.trim()} aria-label={props.title}>
      <header class="term-panel-head">
        <div class="term-panel-name">
          <span class="term-panel-mark" aria-hidden="true" />
          <h2>{props.title}</h2>
        </div>
        <div class="term-panel-head-right">
          {props.head}
          <Show when={props.onRefresh}>
            <button
              type="button"
              class="term-panel-refresh"
              onClick={() => props.onRefresh?.()}
              disabled={props.refreshing}
              aria-label={`Refresh ${props.title} sources`}
              title="Refresh this panel's sources"
            >
              <span aria-hidden="true">↻</span>
            </button>
          </Show>
        </div>
      </header>
      <div class="term-panel-body">{props.children}</div>
    </section>
  );
}

function Subhead(props: { label: string; badge?: JSX.Element }) {
  return (
    <div class="term-subhead">
      <span>{props.label}</span>
      <Show when={props.badge}>
        <span class="term-sub-badges">{props.badge}</span>
      </Show>
    </div>
  );
}

/* ------------------------------------------------------------------------ */
/* Cross-asset tape                                                         */
/* ------------------------------------------------------------------------ */

interface TapeRow {
  id: string;
  symbol: string;
  value: string;
  detail: string;
  tone: string;
  title: string;
}

const SNAPSHOT_TAPE_LABELS: Record<string, string> = {
  BRENT: 'BRENT',
  WTI: 'WTI',
  US10Y: 'US 10Y',
  US2Y: 'US 2Y',
  VIX: 'VIX',
};

function buildTapeRows(desk: TerminalDesk, market: MarketOverview | null): TapeRow[] {
  const rows: TapeRow[] = [];
  const quotes = desk.data('binance') ?? [];
  for (const base of ['BTC', 'ETH', 'SOL']) {
    const quote = quotes.find((row) => row.base === base);
    if (!quote) continue;
    rows.push({
      id: `crypto-${base}`,
      symbol: base,
      value: formatCryptoPrice(quote.last),
      detail: `USDT · ${formatSignedPercentValue(quote.change_24h_pct)}`,
      tone: changeTone(quote.change_24h_pct),
      title: `${quote.name} · Binance ${quote.symbol} · 24H change`,
    });
  }
  const coingecko = market?.coingecko.status === 'ok' ? market.coingecko.data ?? [] : [];
  if (!rows.some((row) => row.id === 'crypto-BTC')) {
    const btc = coingecko.find((row) => row.symbol === 'BTC');
    if (btc) {
      rows.unshift({
        id: 'crypto-BTC',
        symbol: 'BTC',
        value: `$${formatNumber(btc.usd, 0)}`,
        detail: `USD · ${formatSignedPercentValue(btc.change_24h_pct)}`,
        tone: changeTone(btc.change_24h_pct),
        title: 'Bitcoin · CoinGecko (existing NEXUS market feed)',
      });
    }
  }
  for (const metal of desk.data('metals') ?? []) {
    rows.push({
      id: `metal-${metal.symbol}`,
      symbol: metal.symbol,
      value: `$${formatCryptoPrice(metal.price)}`,
      detail: 'SPOT',
      tone: 'term-flat',
      title: `${metal.name} · Gold API spot price`,
    });
  }
  const fng = desk.data('fearGreed');
  if (fng) {
    rows.push({
      id: 'fear-greed',
      symbol: 'F&G',
      value: String(fng.value),
      detail: fng.classification.toUpperCase(),
      tone: fearTone(fng.value),
      title: `Crypto Fear & Greed Index · Alternative.me · ${fng.classification}`,
    });
  }
  const snapshot = market?.snapshot.status === 'ok' ? market.snapshot.data : null;
  for (const quote of snapshot?.quotes ?? []) {
    const label = SNAPSHOT_TAPE_LABELS[quote.symbol];
    if (!label) continue;
    rows.push({
      id: `snapshot-${quote.symbol}`,
      symbol: label,
      value: Number.isFinite(quote.value) ? formatQuoteValue(quote) : '—',
      detail: quote.date ? `AS OF ${quote.date.toUpperCase()}` : 'SNAPSHOT',
      tone: 'term-flat',
      title: `${quote.source ?? 'Scheduled snapshot'} · ${quote.label}`,
    });
  }
  return rows;
}

/* ------------------------------------------------------------------------ */
/* 1 · Crypto tape                                                          */
/* ------------------------------------------------------------------------ */

function CryptoPanel(props: PanelProps) {
  const quotes = () => props.desk.data('binance') ?? [];
  const global = () => props.desk.data('cryptoGlobal');
  const fng = () => props.desk.data('fearGreed');
  const venues = () => props.desk.data('venues') ?? [];
  const btc = () => quotes().find((row) => row.base === 'BTC');
  const fngDelta = () => {
    const f = fng();
    return f && f.previous !== null ? f.value - f.previous : null;
  };
  const venueRows = () => {
    const base = btc();
    if (!base) return [];
    return venues().map((venue) => ({
      ...venue,
      bps: ((venue.price - base.last) / base.last) * 10000,
    }));
  };

  return (
    <Panel
      id="term-panel-crypto"
      title="CRYPTO TAPE"
      head={<SourceBadge desk={props.desk} source="binance" nowMs={props.nowMs} />}
      {...panelRefresh(props, 'binance', 'cryptoGlobal', 'fearGreed', 'venues')}
    >
      <SourceNotice
        desk={props.desk}
        source="binance"
        empty={quotes().length === 0}
        emptyLabel="BINANCE RETURNED NO VALID TICKERS"
      />
      <Show when={quotes().length > 0}>
        <div class="term-table-wrap">
          <table class="term-table term-crypto-table">
            <caption class="sr-only">
              Crypto spot quotes from Binance in USDT: asset, last price, 24 hour change, 24 hour high and 24 hour
              quote volume.
            </caption>
            <thead>
              <tr>
                <th scope="col">ASSET</th>
                <th scope="col" class="num">LAST (USDT)</th>
                <th scope="col" class="num">24H</th>
                <th scope="col" class="num">24H HIGH</th>
                <th scope="col" class="num">24H VOL (USDT)</th>
              </tr>
            </thead>
            <tbody>
              <For each={quotes()}>
                {(quote) => (
                  <tr>
                    <th scope="row" title={quote.name}>
                      {quote.base}
                    </th>
                    <td class="num term-strong">{formatCryptoPrice(quote.last)}</td>
                    <td class={`num ${changeTone(quote.change_24h_pct)}`}>
                      {formatSignedPercentValue(quote.change_24h_pct)}
                    </td>
                    <td class="num dim">
                      {quote.high !== null ? formatCryptoPrice(quote.high) : '—'}
                    </td>
                    <td class="num dim">
                      {quote.quote_volume !== null ? formatCompact(quote.quote_volume, 2) : '—'}
                    </td>
                  </tr>
                )}
              </For>
            </tbody>
          </table>
        </div>
      </Show>

      <Subhead
        label="GLOBAL &amp; SENTIMENT · COINPAPRIKA · ALTERNATIVE.ME"
        badge={
          <>
            <SourceBadge desk={props.desk} source="cryptoGlobal" nowMs={props.nowMs} />
            <SourceBadge desk={props.desk} source="fearGreed" nowMs={props.nowMs} />
          </>
        }
      />
      <SourceNotice desk={props.desk} source="cryptoGlobal" />
      <SourceNotice desk={props.desk} source="fearGreed" />
      <div class="term-stat-grid term-stat-grid-4">
        <div class="term-stat">
          <span>MARKET CAP</span>
          <strong>{global() ? formatUsdCompact(global()!.market_cap_usd) : '—'}</strong>
          <small class={changeTone(global()?.market_cap_change_24h_pct)}>
            {global() ? `${formatSignedPercentValue(global()!.market_cap_change_24h_pct)} 24H` : '—'}
          </small>
        </div>
        <div class="term-stat">
          <span>24H VOLUME</span>
          <strong>{global() ? formatUsdCompact(global()!.volume_24h_usd) : '—'}</strong>
          <small>{global()?.currencies ? `${formatNumber(global()!.currencies!, 0)} ASSETS` : '—'}</small>
        </div>
        <div class="term-stat">
          <span>BTC DOMINANCE</span>
          <strong>
            {global()?.btc_dominance_pct !== null && global()?.btc_dominance_pct !== undefined
              ? `${formatNumber(global()!.btc_dominance_pct!, 1)}%`
              : '—'}
          </strong>
          <small>COINPAPRIKA</small>
        </div>
        <div class="term-stat">
          <span>FEAR &amp; GREED</span>
          <strong class={fng() ? fearTone(fng()!.value) : ''}>{fng() ? fng()!.value : '—'}</strong>
          <small title={fng()?.classification}>
            {fng() ? `${fng()!.classification.toUpperCase()}${fngDelta() !== null ? ` · Δ ${signedInteger(fngDelta()!)}` : ''}` : '—'}
          </small>
        </div>
      </div>

      <Subhead
        label="BTC VENUE BASIS"
        badge={<SourceBadge desk={props.desk} source="venues" nowMs={props.nowMs} />}
      />
      <SourceNotice
        desk={props.desk}
        source="venues"
        empty={venues().length === 0}
        emptyLabel="NO VENUE QUOTES RETURNED"
      />
      <Show when={venueRows().length > 0 && btc()}>
        <div class="term-basis">
          <span class="term-basis-base">BINANCE {formatCryptoPrice(btc()!.last)} USDT</span>
          <For each={venueRows()}>
            {(venue) => (
              <span>
                {venue.venue.toUpperCase()} ${formatCryptoPrice(venue.price)}{' '}
                <b class={changeTone(venue.bps)}>{formatBps(venue.bps)}</b>
              </span>
            )}
          </For>
        </div>
      </Show>
      <div class="term-panel-foot">
        BINANCE SPOT IN USDT · COINBASE AND KRAKEN BTC SPOT IN USD · BASIS IN BPS VS BINANCE BTCUSDT · INFORMATIONAL ONLY
      </div>
    </Panel>
  );
}

/* ------------------------------------------------------------------------ */
/* 2 · Prediction markets                                                   */
/* ------------------------------------------------------------------------ */

function PredictionsPanel(props: PanelProps) {
  const markets = () => props.desk.data('polymarket') ?? [];
  return (
    <Panel
      id="term-panel-predictions"
      title="PREDICTION MARKETS"
      head={<SourceBadge desk={props.desk} source="polymarket" nowMs={props.nowMs} />}
      {...panelRefresh(props, 'polymarket')}
    >
      <SourceNotice
        desk={props.desk}
        source="polymarket"
        empty={markets().length === 0}
        emptyLabel="NO ACTIVE MARKETS RETURNED"
      />
      <Show when={markets().length > 0}>
        <ul class="term-rows">
          <For each={markets()}>
            {(market) => (
              <li class="term-row">
                <a
                  class="term-row-title"
                  href={market.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  title={market.question}
                >
                  {market.question} ↗
                </a>
                <div class="term-prob-row">
                  <span class="term-prob-label" title={`Leading outcome: ${market.leading}`}>
                    {market.leading}
                  </span>
                  <span class="term-prob-track" aria-hidden="true">
                    <span style={{ width: `${Math.max(2, Math.min(100, market.probability * 100))}%` }} />
                  </span>
                  <b class="term-prob-value">{formatProbability(market.probability)}</b>
                </div>
                <div class="term-row-meta">
                  <span>24H VOL {market.volume_24h !== null ? formatUsdCompact(market.volume_24h) : '—'}</span>
                  <span>ENDS {market.end_date !== null ? fmtUtcDateShort(market.end_date) : 'NOT LISTED'}</span>
                </div>
              </li>
            )}
          </For>
        </ul>
      </Show>
      <div class="term-panel-foot">
        POLYMARKET TOP MARKETS BY 24H VOLUME · PERCENTAGES ARE MARKET-IMPLIED PROBABILITIES, NOT NEXUS FORECASTS
      </div>
    </Panel>
  );
}

/* ------------------------------------------------------------------------ */
/* 3 · Macro, debt and metals                                               */
/* ------------------------------------------------------------------------ */

function MacroPanel(props: PanelProps) {
  const debt = () => props.desk.data('fiscalDebt');
  const rates = () => props.desk.data('fiscalRates') ?? [];
  const metals = () => props.desk.data('metals') ?? [];
  const snapshotQuotes = createMemo(() => {
    const result = props.market?.snapshot;
    return result?.status === 'ok' ? result.data?.quotes ?? [] : [];
  });
  const debtChange = () => {
    const value = debt()?.change;
    if (value === null || value === undefined) return '—';
    return `${value >= 0 ? '+' : '-'}${formatUsdCompact(Math.abs(value), 1)}`;
  };
  return (
    <Panel
      id="term-panel-macro"
      title="RATES, DEBT &amp; METALS"
      head={<span class="mini-chip tone-cyan">MACRO</span>}
      {...panelRefresh(props, 'fiscalDebt', 'fiscalRates', 'metals')}
    >
      <Subhead
        label="US PUBLIC DEBT · FISCALDATA"
        badge={<SourceBadge desk={props.desk} source="fiscalDebt" nowMs={props.nowMs} />}
      />
      <SourceNotice desk={props.desk} source="fiscalDebt" />
      <Show when={debt()}>
        <div class="term-debt-line">
          <strong>{formatUsdCompact(debt()!.total, 2)}</strong>
          <span>
            AS OF {dateLabel(debt()!.date)} · 1D {debtChange()}
          </span>
        </div>
        <div class="term-kv term-kv-inline">
          <div>
            <span>PUBLIC</span>
            <b>{debt()!.public_debt !== null ? formatUsdCompact(debt()!.public_debt!) : '—'}</b>
          </div>
          <div>
            <span>INTRA-GOV</span>
            <b>
              {debt()!.intragovernmental !== null
                ? formatUsdCompact(debt()!.intragovernmental!)
                : '—'}
            </b>
          </div>
        </div>
      </Show>

      <Subhead
        label="AVG TREASURY RATES · FISCALDATA"
        badge={<SourceBadge desk={props.desk} source="fiscalRates" nowMs={props.nowMs} />}
      />
      <SourceNotice
        desk={props.desk}
        source="fiscalRates"
        empty={rates().length === 0}
        emptyLabel="NO RATE ROWS RETURNED"
      />
      <Show when={rates().length > 0}>
        <div class="term-rate-list">
          <For each={rates()}>
            {(rate) => (
              <div class="term-rate-row">
                <span title={rate.security}>{shortSecurityLabel(rate.security)}</span>
                <b>{formatNumber(rate.rate, 3)}%</b>
              </div>
            )}
          </For>
        </div>
        <div class="term-foot-inline">
          AVERAGE INTEREST RATES · RECORD MONTH {dateLabel(rates()[0].date).slice(3)}
        </div>
      </Show>

      <Subhead
        label="METALS SPOT · GOLD-API"
        badge={<SourceBadge desk={props.desk} source="metals" nowMs={props.nowMs} />}
      />
      <SourceNotice
        desk={props.desk}
        source="metals"
        empty={metals().length === 0}
        emptyLabel="NO METAL QUOTES RETURNED"
      />
      <Show when={metals().length > 0}>
        <div class="term-metal-list">
          <For each={metals()}>
            {(metal) => (
              <div class="term-metal-row">
                <span class="term-metal-sym">{metal.symbol}</span>
                <span class="term-metal-name">{metal.name}</span>
                <b>{formatUsd(metal.price, 2)}</b>
                <span class="term-time">
                  {metal.updated_at !== null ? fmtRelativeTime(metal.updated_at, props.nowMs) : '—'}
                </span>
              </div>
            )}
          </For>
        </div>
      </Show>

      <Show when={snapshotQuotes().length > 0}>
        <Subhead label="NEXUS SNAPSHOT · OIL · YIELDS · VIX" badge={<span class="mini-chip tone-dim">SCHEDULED</span>} />
        <div class="term-snap-grid">
          <For each={snapshotQuotes()}>
            {(quote) => (
              <div
                class="term-snap-cell"
                title={`${quote.source ?? 'Scheduled snapshot'} · ${quote.label}${quote.date ? ` · ${quote.date}` : ''}`}
              >
                <span>{SNAPSHOT_TAPE_LABELS[quote.symbol] ?? quote.symbol}</span>
                <b>{Number.isFinite(quote.value) ? formatQuoteValue(quote) : '—'}</b>
                <small>{quote.date ?? 'AS OF —'}</small>
              </div>
            )}
          </For>
        </div>
      </Show>
      <div class="term-panel-foot">
        FISCALDATA · GOLD API · SCHEDULED NEXUS SNAPSHOT · INFORMATIONAL ONLY — NOT INVESTMENT ADVICE
      </div>
    </Panel>
  );
}

/* ------------------------------------------------------------------------ */
/* 4 · Cyber threats                                                        */
/* ------------------------------------------------------------------------ */

function CyberPanel(props: PanelProps) {
  const cves = () => props.desk.data('nvd') ?? [];
  const shown = () => cves().slice(0, 8);
  const openLookup = (id: string): void => {
    props.desk.setCommand(id);
    void props.desk.runCommand(id);
  };
  return (
    <Panel
      id="term-panel-cyber"
      title="CYBER THREATS"
      head={<SourceBadge desk={props.desk} source="nvd" nowMs={props.nowMs} />}
      {...panelRefresh(props, 'nvd')}
    >
      <Subhead label="CRITICAL CVEs · PUBLISHED LAST 48H · NVD" />
      <SourceNotice
        desk={props.desk}
        source="nvd"
        empty={cves().length === 0}
        emptyLabel="NO CRITICAL CVEs PUBLISHED IN THE LAST 48 HOURS"
      />
      <Show when={shown().length > 0}>
        <ul class="term-rows">
          <For each={shown()}>
            {(cve) => (
              <li class="term-row">
                <div class="term-row-line">
                  <a
                    class="term-row-title term-cve-id"
                    href={cve.url}
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    {cve.id} ↗
                  </a>
                  <span class="term-row-actions">
                    <span class="term-score tone-red">
                      {cve.score !== null ? `CVSS ${formatNumber(cve.score, 1)}` : cve.severity}
                    </span>
                    <button
                      type="button"
                      class="mini-button term-cve-lookup"
                      onClick={() => openLookup(cve.id)}
                      aria-label={`Look up ${cve.id} in the query desk`}
                      title="Look up this CVE in the query desk (MITRE record, CISA KEV and FIRST EPSS)"
                    >
                      LOOK UP
                    </button>
                  </span>
                </div>
                <div class="term-row-desc term-clamp-2" title={cve.description}>
                  {cve.description}
                </div>
                <div class="term-row-meta">
                  <span>{cve.severity}</span>
                  <span>{fmtRelativeTime(cve.published_at, props.nowMs)}</span>
                </div>
              </li>
            )}
          </For>
        </ul>
      </Show>
      <div class="term-panel-foot">
        NVD API 2.0 · CRITICAL SEVERITY FILTER · 48-HOUR WINDOW AT FETCH TIME · USE LOOK UP OR TYPE A CVE ID IN THE
        COMMAND BAR FOR ITS MITRE RECORD, KEV STATUS AND EPSS SCORE
      </div>
    </Panel>
  );
}

/* ------------------------------------------------------------------------ */
/* 5 · US emergency watch                                                   */
/* ------------------------------------------------------------------------ */

function EmergencyPanel(props: PanelProps) {
  const alerts = () => props.desk.data('nws') ?? [];
  const declarations = () => props.desk.data('fema') ?? [];
  return (
    <Panel
      id="term-panel-emergency"
      title="US EMERGENCY WATCH"
      head={<span class="mini-chip tone-amber">US ONLY</span>}
      {...panelRefresh(props, 'nws', 'fema')}
    >
      <Subhead
        label="ACTIVE EXTREME WEATHER ALERTS · NWS"
        badge={<SourceBadge desk={props.desk} source="nws" nowMs={props.nowMs} />}
      />
      <SourceNotice
        desk={props.desk}
        source="nws"
        empty={alerts().length === 0}
        emptyLabel="NO ACTIVE EXTREME ALERTS RETURNED"
      />
      <Show when={alerts().length > 0}>
        <ul class="term-rows">
          <For each={alerts().slice(0, 4)}>
            {(alert) => (
              <li class="term-row">
                <div class="term-row-line">
                  <span class="term-row-title" title={alert.headline}>
                    {alert.event}
                  </span>
                  <span class="term-time">
                    {alert.sent !== null ? fmtRelativeTime(alert.sent, props.nowMs) : '—'}
                  </span>
                </div>
                <div class="term-row-desc term-clamp-2" title={alert.area}>
                  {alert.area}
                </div>
                <div class="term-row-meta">
                  <span>{alert.severity.toUpperCase()}</span>
                  <span>
                    {alert.expires !== null
                      ? `EXPIRES ${fmtRelativeTime(alert.expires, props.nowMs).toUpperCase()}`
                      : 'EXPIRY NOT LISTED'}
                  </span>
                </div>
              </li>
            )}
          </For>
        </ul>
      </Show>

      <Subhead
        label="LATEST DISASTER DECLARATIONS · FEMA"
        badge={<SourceBadge desk={props.desk} source="fema" nowMs={props.nowMs} />}
      />
      <SourceNotice
        desk={props.desk}
        source="fema"
        empty={declarations().length === 0}
        emptyLabel="NO DECLARATIONS RETURNED"
      />
      <Show when={declarations().length > 0}>
        <ul class="term-rows">
          <For each={declarations().slice(0, 5)}>
            {(item) => (
              <li class="term-row">
                <div class="term-row-line">
                  <a
                    class="term-row-title"
                    href={item.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    title={`${item.title} · ${fmtUtcDateShort(item.date)}`}
                  >
                    {item.type}-{item.number} · {item.state} · {item.incident} ↗
                  </a>
                  <span class="term-time">{fmtRelativeTime(item.date, props.nowMs)}</span>
                </div>
                <div class="term-row-meta">
                  <span title={item.title}>{item.title || 'TITLE NOT LISTED'}</span>
                </div>
              </li>
            )}
          </For>
        </ul>
      </Show>
      <div class="term-panel-foot">
        NWS ALERTS.API.WEATHER.GOV · OPENFEMA DECLARATIONS (DEDUPED BY DISASTER NUMBER) · US COVERAGE ONLY
      </div>
    </Panel>
  );
}

/* ------------------------------------------------------------------------ */
/* 6 · Onchain and DeFi                                                     */
/* ------------------------------------------------------------------------ */

function OnchainPanel(props: PanelProps) {
  const fees = () => props.desk.data('mempool');
  const chains = () => props.desk.data('defi') ?? [];
  const maxTvl = () => Math.max(...chains().map((chain) => chain.tvl), 1);
  return (
    <Panel
      id="term-panel-onchain"
      title="ONCHAIN &amp; DEFI"
      head={<SourceBadge desk={props.desk} source="defi" nowMs={props.nowMs} />}
      {...panelRefresh(props, 'mempool', 'defi')}
    >
      <Subhead
        label="BITCOIN FEES · SAT/VB · MEMPOOL.SPACE"
        badge={<SourceBadge desk={props.desk} source="mempool" nowMs={props.nowMs} />}
      />
      <SourceNotice desk={props.desk} source="mempool" />
      <Show when={fees()}>
        <div class="term-fee-grid">
          <div>
            <span>FASTEST</span>
            <strong>{fees()!.fastest}</strong>
          </div>
          <div>
            <span>30 MIN</span>
            <strong>{fees()!.half_hour ?? '—'}</strong>
          </div>
          <div>
            <span>1 HOUR</span>
            <strong>{fees()!.hour ?? '—'}</strong>
          </div>
          <div>
            <span>ECONOMY</span>
            <strong>{fees()!.economy ?? '—'}</strong>
          </div>
          <div>
            <span>MINIMUM</span>
            <strong>{fees()!.minimum ?? '—'}</strong>
          </div>
        </div>
      </Show>

      <Subhead
        label="TOP CHAINS BY TVL · DEFILLAMA"
        badge={<SourceBadge desk={props.desk} source="defi" nowMs={props.nowMs} />}
      />
      <SourceNotice
        desk={props.desk}
        source="defi"
        empty={chains().length === 0}
        emptyLabel="NO CHAIN TVL ROWS RETURNED"
      />
      <Show when={chains().length > 0}>
        <ul class="term-bars-list">
          <For each={chains()}>
            {(chain) => (
              <li class="term-bar-row">
                <span class="term-bar-label" title={chain.name}>
                  {chain.name}
                </span>
                <span class="term-bar-track" aria-hidden="true">
                  <span style={{ width: `${Math.max(2, (chain.tvl / maxTvl()) * 100)}%` }} />
                </span>
                <b>{formatUsdCompact(chain.tvl)}</b>
              </li>
            )}
          </For>
        </ul>
      </Show>
      <div class="term-panel-foot">
        RECOMMENDED BITCOIN FEES AS REPORTED BY MEMPOOL.SPACE · CHAIN TVL AS REPORTED BY DEFILLAMA
      </div>
    </Panel>
  );
}

/* ------------------------------------------------------------------------ */
/* 7 · Space and orbit                                                      */
/* ------------------------------------------------------------------------ */

function SpacePanel(props: PanelProps) {
  const iss = () => props.desk.data('iss');
  const launches = () => props.desk.data('launches') ?? [];
  const news = () => props.desk.data('spaceNews') ?? [];
  return (
    <Panel
      id="term-panel-space"
      title="SPACE &amp; ORBIT"
      head={<SourceBadge desk={props.desk} source="iss" nowMs={props.nowMs} />}
      {...panelRefresh(props, 'iss', 'launches', 'spaceNews')}
    >
      <Subhead
        label="ISS · LIVE POSITION · WHERE-THE-ISS"
        badge={<SourceBadge desk={props.desk} source="iss" nowMs={props.nowMs} />}
      />
      <SourceNotice desk={props.desk} source="iss" />
      <Show when={iss()}>
        <div class="term-stat-grid term-stat-grid-space">
          <div class="term-stat">
            <span>LATITUDE</span>
            <strong>{formatNumber(iss()!.lat, 2)}°</strong>
          </div>
          <div class="term-stat">
            <span>LONGITUDE</span>
            <strong>{formatNumber(iss()!.lon, 2)}°</strong>
          </div>
          <div class="term-stat">
            <span>ALTITUDE</span>
            <strong>{iss()!.altitude_km !== null ? `${formatNumber(iss()!.altitude_km!, 1)} km` : '—'}</strong>
          </div>
          <div class="term-stat">
            <span>VELOCITY</span>
            <strong>
              {iss()!.velocity_kmh !== null ? `${formatNumber(iss()!.velocity_kmh!, 0)} km/h` : '—'}
            </strong>
          </div>
        </div>
        <div class="term-foot-inline">
          VISIBILITY {iss()!.visibility.toUpperCase()} · OBSERVED{' '}
          {iss()!.observed_at !== null ? (
            <>
              {fmtRelativeTime(iss()!.observed_at, props.nowMs)}{' '}
              <span title={utcTitle(iss()!.observed_at!)}>
                ({formatCompactTime(iss()!.observed_at!, props.timeMode)})
              </span>
            </>
          ) : (
            'NOT LISTED'
          )}
        </div>
      </Show>

      <Subhead
        label="NEXT LAUNCHES · LAUNCH LIBRARY 2"
        badge={<SourceBadge desk={props.desk} source="launches" nowMs={props.nowMs} />}
      />
      <SourceNotice
        desk={props.desk}
        source="launches"
        empty={launches().length === 0}
        emptyLabel="NO UPCOMING LAUNCHES RETURNED"
      />
      <Show when={launches().length > 0}>
        <ul class="term-rows">
          <For each={launches().slice(0, 3)}>
            {(launch) => (
              <li class="term-row">
                <div class="term-row-line">
                  <span class="term-row-title">{launch.name}</span>
                  <span class="term-time">{fmtRelativeTime(launch.start, props.nowMs)}</span>
                </div>
                <div class="term-row-meta">
                  <span>{launch.provider || 'PROVIDER NOT LISTED'}</span>
                  <span>{launch.status.toUpperCase()}</span>
                  <span title={utcTitle(launch.start)}>{formatCompactTime(launch.start, props.timeMode)}</span>
                </div>
                <Show when={launch.location}>
                  <div class="term-row-meta">{launch.location}</div>
                </Show>
              </li>
            )}
          </For>
        </ul>
      </Show>

      <Subhead
        label="SPACE NEWS · SPACEFLIGHT NEWS API"
        badge={<SourceBadge desk={props.desk} source="spaceNews" nowMs={props.nowMs} />}
      />
      <SourceNotice
        desk={props.desk}
        source="spaceNews"
        empty={news().length === 0}
        emptyLabel="NO SPACE NEWS RETURNED"
      />
      <Show when={news().length > 0}>
        <ul class="term-rows">
          <For each={news().slice(0, 3)}>
            {(item) => (
              <li class="term-row">
                <a
                  class="term-row-title"
                  href={item.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  title={item.summary || item.title}
                >
                  {item.title} ↗
                </a>
                <div class="term-row-meta">
                  <span>{item.site}</span>
                  <span>
                    {item.published_at !== null ? fmtRelativeTime(item.published_at, props.nowMs) : 'TIME UNKNOWN'}
                  </span>
                </div>
              </li>
            )}
          </For>
        </ul>
      </Show>
      <div class="term-panel-foot">
        ISS POSITION AND VELOCITY AS REPORTED BY WHERE-THE-ISS · LAUNCH WINDOWS AS REPORTED · NEWS HEADLINES ONLY
      </div>
    </Panel>
  );
}

/* ------------------------------------------------------------------------ */
/* 8 · Tech and culture                                                     */
/* ------------------------------------------------------------------------ */

function TechPanel(props: PanelProps) {
  const stories = () => props.desk.data('hn') ?? [];
  const articles = () => props.desk.data('wikimedia') ?? [];
  const wikiDate = () => {
    const article = articles()[0];
    return article?.date ? dateLabel(article.date) : '';
  };
  return (
    <Panel
      id="term-panel-tech"
      title="TECH &amp; CULTURE"
      head={<span class="mini-chip tone-dim">HN · WIKIMEDIA</span>}
      {...panelRefresh(props, 'hn', 'wikimedia')}
    >
      <Subhead
        label="HACKER NEWS · FRONT PAGE"
        badge={<SourceBadge desk={props.desk} source="hn" nowMs={props.nowMs} />}
      />
      <SourceNotice
        desk={props.desk}
        source="hn"
        empty={stories().length === 0}
        emptyLabel="NO HN STORIES RETURNED"
      />
      <Show when={stories().length > 0}>
        <ol class="term-ranked">
          <For each={stories().slice(0, 6)}>
            {(story) => (
              <li class="term-row term-ranked-row">
                <span class="term-rank">{story.rank}</span>
                <div class="term-ranked-main">
                  <a
                    class="term-row-title"
                    href={story.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    title={story.title}
                  >
                    {story.title} ↗
                  </a>
                  <div class="term-row-meta">
                    <span>{story.points} PTS</span>
                    <span>{story.comments} COMMENTS</span>
                    <Show when={story.domain}>
                      <span>{story.domain}</span>
                    </Show>
                    <span>
                      {story.published_at !== null ? fmtRelativeTime(story.published_at, props.nowMs) : ''}
                    </span>
                    <Show when={story.hn_url && isHttpUrl(story.hn_url)}>
                      <a
                        class="term-inline-link"
                        href={story.hn_url!}
                        target="_blank"
                        rel="noopener noreferrer"
                      >
                        DISCUSS
                      </a>
                    </Show>
                  </div>
                </div>
              </li>
            )}
          </For>
        </ol>
      </Show>

      <Subhead
        label={`WIKIPEDIA · MOST-READ ARTICLES${wikiDate() ? ` · ${wikiDate()}` : ''}`}
        badge={<SourceBadge desk={props.desk} source="wikimedia" nowMs={props.nowMs} />}
      />
      <SourceNotice
        desk={props.desk}
        source="wikimedia"
        empty={articles().length === 0}
        emptyLabel="NO PAGEVIEW ROWS RETURNED"
      />
      <Show when={articles().length > 0}>
        <ol class="term-ranked">
          <For each={articles().slice(0, 6)}>
            {(article) => (
              <li class="term-row term-ranked-row">
                <span class="term-rank">{article.rank}</span>
                <div class="term-ranked-main">
                  <a
                    class="term-row-title"
                    href={article.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    title={article.title}
                  >
                    {article.title} ↗
                  </a>
                  <div class="term-row-meta">
                    <span>{formatNumber(article.views, 0)} VIEWS</span>
                    <span>EN.WIKIPEDIA · ALL ACCESS</span>
                  </div>
                </div>
              </li>
            )}
          </For>
        </ol>
      </Show>
      <div class="term-panel-foot">
        HN FRONT PAGE VIA ALGOLIA · WIKIMEDIA PAGEVIEWS FOR {wikiDate() || 'THE LATEST PUBLISHED DAY'} (UTC) · MAIN AND
        SPECIAL PAGES EXCLUDED
      </div>
    </Panel>
  );
}

/* ------------------------------------------------------------------------ */
/* 9 · UK grid and carbon                                                   */
/* ------------------------------------------------------------------------ */

function GridPanel(props: PanelProps) {
  const grid = () => props.desk.data('grid');
  const currentValue = () => {
    const data = grid();
    if (!data) return null;
    return data.actual ?? data.forecast;
  };
  const history = () => grid()?.history ?? [];
  const maxCarbon = () => Math.max(...history().map((point) => point.actual ?? point.forecast ?? 0), 1);
  const isActual = () => grid()?.actual !== null && grid()?.actual !== undefined;
  return (
    <Panel
      id="term-panel-grid"
      title="UK GRID &amp; CARBON"
      head={<SourceBadge desk={props.desk} source="grid" nowMs={props.nowMs} />}
      {...panelRefresh(props, 'grid')}
    >
      <SourceNotice desk={props.desk} source="grid" />
      <Show when={grid()}>
        <div class="term-grid-headline">
          <div>
            <span class="term-grid-kicker">
              {isActual() ? 'ACTUAL' : 'FORECAST'} · GCO2/KWH · {shortUtcSlot(grid()!.from)}–{shortUtcSlot(grid()!.to)} UTC
            </span>
            <strong>{currentValue() ?? '—'}</strong>
          </div>
          <div class="term-grid-side">
            <span class={`mini-chip ${carbonTone(grid()!.index)}`}>{grid()!.index.toUpperCase()}</span>
            <small>
              FORECAST {grid()!.forecast ?? '—'} · ACTUAL {grid()!.actual ?? '—'}
            </small>
          </div>
        </div>
        <Show when={history().length > 0}>
          <div
            class="term-spark"
            role="img"
            aria-label={`UK grid carbon intensity for the last 24 hours, ${history().length} half-hour slots`}
          >
            <For each={history()}>
              {(point) => {
                const value = point.actual ?? point.forecast ?? 0;
                return (
                  <span
                    classList={{
                      'is-forecast': point.actual === null,
                      'is-current': point.from === grid()!.from,
                    }}
                    style={{ height: `${Math.max(4, (value / maxCarbon()) * 100)}%` }}
                    title={`${shortUtcSlot(point.from)} UTC · ${
                      point.actual !== null ? 'actual' : 'forecast'
                    } ${value} gCO2/kWh`}
                  />
                );
              }}
            </For>
          </div>
          <div class="term-spark-caption">
            <span>−24H</span>
            <span>UK HALF-HOURLY INTENSITY · SOLID ACTUAL, FADED FORECAST</span>
            <span>NOW</span>
          </div>
        </Show>
        <div class="term-subhead">
          <span>GENERATION MIX · SHARE OF CURRENT OUTPUT</span>
        </div>
        <Show
          when={grid()!.mix.length > 0}
          fallback={<div class="term-empty">GENERATION MIX NOT RETURNED</div>}
        >
          <ul class="term-bars-list">
            <For each={grid()!.mix}>
              {(fuel) => (
                <li class="term-bar-row">
                  <span class="term-bar-label">{fuelLabel(fuel.fuel)}</span>
                  <span class="term-bar-track" aria-hidden="true">
                    <span style={{ width: `${Math.max(1, Math.min(100, fuel.pct))}%` }} />
                  </span>
                  <b>{formatNumber(fuel.pct, 1)}%</b>
                </li>
              )}
            </For>
          </ul>
        </Show>
      </Show>
      <div class="term-panel-foot">
        NATIONAL GRID ESO CARBON INTENSITY API · UK NATIONAL GRID ONLY · FORECAST VALUES SHOWN WHEN ACTUAL IS NOT
        PUBLISHED
      </div>
    </Panel>
  );
}

/* ------------------------------------------------------------------------ */
/* 10 · Query desk and on-demand lookup results                             */
/* ------------------------------------------------------------------------ */

function QueryHelp(props: { desk: TerminalDesk }) {
  return (
    <div class="term-query-help">
      <p class="term-query-kicker">COMMANDS</p>
      <ul>
        <li>
          <b>BTC</b>, <b>$PEPE</b> or <b>$SYMBOL</b> — crypto quote from Binance. <b>XAU</b> / <b>GOLD</b> or <b>XAG</b>{' '}
          / <b>SILVER</b> — Gold API spot.
        </li>
        <li>
          <b>CVE-2024-3094</b> — record from MITRE CVE Services with published CVSS metrics, plus CISA KEV status and
          FIRST EPSS score from NEXUS context when listed.
        </li>
        <li>
          <b>8.8.8.8</b> (IPv4 or IPv6) — Shodan InternetDB open ports / hosts plus RIPEstat network owner.
        </li>
        <li>
          <b>Any other text</b> — search every loaded terminal row.
        </li>
        <li>
          <b>REFRESH</b> — reload all feeds now. <b>CLEAR</b> or <b>CLS</b> — clear this desk. <b>HELP</b> — this list.
        </li>
        <li>
          <b>PIN CURRENT</b> saves a lookup in this browser only. <b>Up / Down</b> in the command bar recalls earlier entries.
        </li>
      </ul>
      <p class="term-panel-foot">
        {props.desk.okCount()} OF {props.desk.totalCount} SOURCES LOADED · LOOKUPS: {TERMINAL_LOOKUP_PROVIDERS.join(' · ')}
      </p>
    </div>
  );
}

function QueryIp(props: { data: IpLookupResult }) {
  const data = () => props.data;
  return (
    <div class="term-query-result">
      <div class="term-query-title">
        <span>{data().ip}</span>
        <span class="mini-chip tone-cyan">IP LOOKUP</span>
      </div>
      <div class="term-subhead">
        <span>RIPESTAT · NETWORK OWNER</span>
      </div>
      <Show
        when={data().ripestat}
        fallback={<div class="term-empty">{data().ripestat_error ?? 'RIPEstat: no record'}</div>}
      >
        {(ripe) => (
          <div class="term-kv">
            <div>
              <span>PREFIX</span>
              <b>
                {ripe().resource}
                {ripe().announced === true ? ' · ANNOUNCED' : ripe().announced === false ? ' · NOT ANNOUNCED' : ''}
              </b>
            </div>
            <div>
              <span>ASN</span>
              <b>
                {ripe().asns.length > 0
                  ? ripe()
                      .asns.map((item) => `${item.asn !== null ? `AS${item.asn}` : 'AS?'} ${item.holder}`.trim())
                      .join(' · ')
                  : 'NOT LISTED'}
              </b>
            </div>
            <Show when={ripe().block}>
              <div>
                <span>REGISTRY</span>
                <b>{ripe().block}</b>
              </div>
            </Show>
            <Show when={ripe().related_prefixes.length > 0}>
              <div>
                <span>RELATED</span>
                <b>{ripe().related_prefixes.slice(0, 3).join(' · ')}</b>
              </div>
            </Show>
          </div>
        )}
      </Show>
      <div class="term-subhead">
        <span>SHODAN INTERNETDB · OBSERVED EXPOSURE</span>
      </div>
      <Show
        when={data().shodan}
        fallback={<div class="term-empty">{data().shodan_error ?? 'Shodan InternetDB: no record'}</div>}
      >
        {(shodan) => (
          <div class="term-kv">
            <div>
              <span>PORTS</span>
              <b>{shodan().ports.length > 0 ? shodan().ports.join(' · ') : 'NONE REPORTED'}</b>
            </div>
            <div>
              <span>HOSTS</span>
              <b>
                {shodan().hostnames.length > 0 ? shodan().hostnames.slice(0, 4).join(' · ') : 'NONE REPORTED'}
              </b>
            </div>
            <div>
              <span>TAGS</span>
              <b>{shodan().tags.length > 0 ? shodan().tags.join(' · ') : 'NONE'}</b>
            </div>
            <div>
              <span>VULNS</span>
              <b class={shodan().vulns.length > 0 ? 'term-down' : undefined}>
                {shodan().vulns.length > 0 ? shodan().vulns.slice(0, 6).join(' · ') : 'NONE LISTED'}
              </b>
            </div>
          </div>
        )}
      </Show>
      <p class="term-panel-foot">
        SHODAN INTERNETDB SHOWS OBSERVED PUBLIC EXPOSURE, NOT A FULL SECURITY AUDIT · RIPESTAT PREFIX DATA AS REPORTED
      </p>
    </div>
  );
}

function QueryCve(props: { data: CveLookupResult; timeMode: TerminalTimeMode }) {
  const data = () => props.data;
  const scoreTone = () =>
    data().severity === 'CRITICAL' || data().severity === 'HIGH' ? 'tone-red' : 'tone-amber';
  return (
    <div class="term-query-result">
      <div class="term-query-title">
        <a href={data().url} target="_blank" rel="noopener noreferrer">
          {data().id} ↗
        </a>
        <span class={`mini-chip ${scoreTone()}`}>
          {data().score !== null ? `${data().severity} · ${formatNumber(data().score!, 1)}` : data().severity}
        </span>
      </div>
      <div class="term-query-subtitle">{data().title}</div>
      <p class="term-query-desc">{data().description}</p>
      <div class="term-kv">
        <div>
          <span>ASSIGNER</span>
          <b>{data().assigner || 'NOT LISTED'}</b>
        </div>
        <div>
          <span>PUBLISHED</span>
          <b title={data().published_at !== null ? utcTitle(data().published_at!) : undefined}>
            {data().published_at !== null ? formatCompactTime(data().published_at!, props.timeMode) : 'NOT LISTED'}
          </b>
        </div>
        <div>
          <span>UPDATED</span>
          <b title={data().updated_at !== null ? utcTitle(data().updated_at!) : undefined}>
            {data().updated_at !== null ? formatCompactTime(data().updated_at!, props.timeMode) : 'NOT LISTED'}
          </b>
        </div>
      </div>
      <Show when={data().vector}>
        <div class="term-vector">{data().vector}</div>
      </Show>
      <div class="term-subhead">
        <span>NEXUS THREAT CONTEXT · CISA KEV · FIRST EPSS</span>
      </div>
      <div class="term-kv term-cve-context">
        <Show
          when={data().kev}
          fallback={
            <div>
              <span>CISA KEV</span>
              <b class="term-down">UNAVAILABLE · {data().kev_error ?? 'KEV catalog unavailable'}</b>
            </div>
          }
        >
          {(kev) => (
            <div>
              <span>CISA KEV</span>
              <b class={kev().listed ? 'term-down' : undefined}>
                {kev().listed
                  ? `LISTED · ADDED ${
                      kev().date_added !== null ? fmtUtcDateShort(kev().date_added!) : 'DATE NOT LISTED'
                    }${kev().due_date !== null ? ` · DUE ${fmtUtcDateShort(kev().due_date!)}` : ''}${
                      kev().ransomware ? ' · RANSOMWARE USE KNOWN' : ''
                    }`
                  : 'NOT LISTED IN THE CISA KEV CATALOG'}
              </b>
            </div>
          )}
        </Show>
        <Show when={data().kev?.listed}>
          <div>
            <span>KEV DETAIL</span>
            <b>
              {[data().kev!.vendor, data().kev!.product, data().kev!.name].filter(Boolean).join(' · ') ||
                'NOT LISTED'}
            </b>
          </div>
        </Show>
        <Show
          when={data().epss}
          fallback={
            <div>
              <span>FIRST EPSS</span>
              <b class="term-down">UNAVAILABLE · {data().epss_error ?? 'EPSS snapshot unavailable'}</b>
            </div>
          }
        >
          {(epss) => (
            <div>
              <span>FIRST EPSS</span>
              <b class={epss().listed ? 'term-amber' : undefined}>
                {epss().listed && epss().score !== null && epss().percentile !== null
                  ? `${formatNumber(epss().score! * 100, 2)}% · ${formatNumber(epss().percentile! * 100, 1)}TH PERCENTILE`
                  : 'NOT IN THE KEV-CVE EPSS SNAPSHOT'}
              </b>
            </div>
          )}
        </Show>
      </div>
      <div class="term-foot-inline">
        CISA KEV{' '}
        {data().kev_released_at !== null ? `CATALOG ${fmtUtcDateShort(data().kev_released_at!)}` : 'CATALOG DATE NOT LISTED'}{' '}
        · FIRST EPSS{' '}
        {data().epss_score_date !== null ? `SCORE DATE ${fmtUtcDateShort(data().epss_score_date!)}` : 'SCORE DATE NOT LISTED'}{' '}
        · EPSS IS FIRST'S 30-DAY EXPLOIT PROBABILITY · VALUES AS PUBLISHED
      </div>
      <div class="term-query-links">
        <a href={data().url} target="_blank" rel="noopener noreferrer">
          CVE.ORG RECORD ↗
        </a>
        <a href={data().nvd_url} target="_blank" rel="noopener noreferrer">
          NVD DETAIL ↗
        </a>
      </div>
      <p class="term-panel-foot">
        OFFICIAL CVE RECORD FROM MITRE CVE SERVICES · SCORE AS PUBLISHED IN A CNA OR ADP METRIC · NEXUS CONTEXT FROM CISA
        KEV AND THE FIRST EPSS DAILY SNAPSHOT (KEV CVEs)
      </p>
    </div>
  );
}

function QueryTicker(props: { data: TickerLookupResult; nowMs: number }) {
  const data = () => props.data;
  const isGold = () => data().source === 'Gold API';
  const baseAsset = () => data().symbol.replace(/USDT$/, '');
  return (
    <div class="term-query-result">
      <div class="term-query-title">
        <span>{data().name}</span>
        <span class="mini-chip tone-cyan">{data().source.toUpperCase()}</span>
      </div>
      <div class="term-quote-line">
        <span class="term-quote-symbol">{data().symbol}</span>
        <strong>{isGold() ? `$${formatCryptoPrice(data().last)}` : `${formatCryptoPrice(data().last)} USDT`}</strong>
        <span class={isGold() ? 'term-flat' : changeTone(data().change_24h_pct)}>
          {isGold() ? 'SPOT · USD' : formatSignedPercentValue(data().change_24h_pct)}
        </span>
      </div>
      <Show when={data().sparkline && data().sparkline!.length >= 2}>
        <div class="term-sparkline">
          <svg
            viewBox="0 0 240 44"
            preserveAspectRatio="none"
            role="img"
            aria-label={`${data().name} ${data().symbol} 24 hour close price line, ${data().sparkline!.length} hourly points from Binance klines`}
          >
            <polyline points={sparklinePoints(data().sparkline!)} />
          </svg>
          <div class="term-spark-caption">
            <span>24H AGO</span>
            <span>1H CLOSE · BINANCE KLINES · {data().sparkline!.length} POINTS</span>
            <span>NOW</span>
          </div>
        </div>
      </Show>
      <Show when={!data().sparkline && data().sparkline_error}>
        <div class="term-foot-inline">24H PRICE LINE UNAVAILABLE · {data().sparkline_error}</div>
      </Show>
      <div class="term-kv">
        <Show when={data().high !== null}>
          <div>
            <span>24H HIGH{isGold() ? '' : ' (USDT)'}</span>
            <b>{formatCryptoPrice(data().high!)}</b>
          </div>
        </Show>
        <Show when={data().low !== null}>
          <div>
            <span>24H LOW{isGold() ? '' : ' (USDT)'}</span>
            <b>{formatCryptoPrice(data().low!)}</b>
          </div>
        </Show>
        <Show when={data().quote_volume !== null}>
          <div>
            <span>QUOTE VOL</span>
            <b>{formatCompact(data().quote_volume!, 2)} USDT</b>
          </div>
        </Show>
        <Show when={data().volume !== null}>
          <div>
            <span>BASE VOL</span>
            <b>
              {formatNumber(data().volume!, 2)} {baseAsset()}
            </b>
          </div>
        </Show>
        <Show when={data().updated_at !== null}>
          <div>
            <span>{isGold() ? 'UPDATED' : 'FETCHED'}</span>
            <b>{fmtRelativeTime(data().updated_at, props.nowMs)}</b>
          </div>
        </Show>
      </div>
      <Show when={data().url && isHttpUrl(data().url)}>
        <div class="term-query-links">
          <a href={data().url!} target="_blank" rel="noopener noreferrer">
            {isGold() ? 'GOLD API QUOTE ↗' : 'BINANCE MARKET ↗'}
          </a>
        </div>
      </Show>
      <p class="term-panel-foot">
        QUOTE AS REPORTED BY {data().source.toUpperCase()} · INFORMATIONAL ONLY — NOT INVESTMENT ADVICE
      </p>
    </div>
  );
}

function QuerySearch(props: {
  result: Extract<TerminalLookupOutcome, { kind: 'search' }>;
  nowMs: number;
}) {
  const hits = () => props.result.hits;
  const shown = () => hits().slice(0, 12);
  return (
    <div class="term-query-result">
      <div class="term-query-title">
        <span>SEARCH · “{props.result.query}”</span>
        <span class="mini-chip tone-dim">{hits().length} HITS</span>
      </div>
      <Show
        when={hits().length > 0}
        fallback={
          <div class="term-empty">
            {props.result.loadingFeeds
              ? 'FEEDS ARE STILL LOADING — RUN THE SEARCH AGAIN IN A MOMENT'
              : 'NO MATCHES IN THE LOADED TERMINAL ROWS'}
          </div>
        }
      >
        <ul class="term-search-list">
          <For each={shown()}>
            {(hit: TerminalSearchHit) => (
              <li class="term-search-hit">
                <span class="term-search-panel">{hit.panel}</span>
                <div class="term-search-main">
                  <Show
                    when={hit.url && isHttpUrl(hit.url)}
                    fallback={<span class="term-row-title">{hit.title}</span>}
                  >
                    <a
                      class="term-row-title"
                      href={hit.url!}
                      target="_blank"
                      rel="noopener noreferrer"
                      title={hit.title}
                    >
                      {hit.title} ↗
                    </a>
                  </Show>
                  <span class="term-row-meta">{hit.detail}</span>
                </div>
              </li>
            )}
          </For>
        </ul>
        <Show when={hits().length > shown().length}>
          <div class="term-foot-inline">
            SHOWING {shown().length} OF {hits().length} HITS · ADD A WORD TO NARROW THE SEARCH
          </div>
        </Show>
      </Show>
      <p class="term-panel-foot">
        TEXT SEARCH OVER ROWS ALREADY LOADED IN THIS TAB · TRY BTC, CVE-2024-3094, 8.8.8.8 OR HELP
      </p>
    </div>
  );
}

function QueryPanel(props: PanelProps) {
  let sectionRef: HTMLElement | undefined;
  let lastLookup: unknown = null;
  const lookup = () => props.desk.lookup();
  const outcome = () => {
    const state = lookup();
    return state.status === 'done' ? state.outcome : null;
  };
  const ipData = () => {
    const item = outcome();
    return item?.kind === 'ip' ? item.data : null;
  };
  const cveData = () => {
    const item = outcome();
    return item?.kind === 'cve' ? item.data : null;
  };
  const tickerData = () => {
    const item = outcome();
    return item?.kind === 'ticker' ? item.data : null;
  };
  const searchData = () => {
    const item = outcome();
    return item?.kind === 'search' ? item : null;
  };
  const errorState = () => {
    const state = lookup();
    return state.status === 'error' ? state : null;
  };
  const searchingQuery = () => {
    const state = lookup();
    return state.status === 'searching' ? state.query : '';
  };
  const announcement = createMemo(() => lookupAnnouncementText(lookup()));

  createEffect(() => {
    const state = lookup();
    if (state.status === 'idle' || state === lastLookup) return;
    lastLookup = state;
    queueMicrotask(() => {
      if (sectionRef && typeof sectionRef.scrollIntoView === 'function') {
        sectionRef.scrollIntoView({ block: 'nearest', behavior: 'auto' });
      }
    });
  });

  const runExample = (example: string): void => {
    props.desk.setCommand(example);
    void props.desk.runCommand(example);
  };

  return (
    <section id="term-panel-query" ref={sectionRef} class="term-panel term-query-panel" aria-label="Query desk">
      <header class="term-panel-head">
        <div class="term-panel-name">
          <span class="term-panel-mark" aria-hidden="true" />
          <h2>QUERY DESK</h2>
        </div>
        <div class="term-panel-head-right">
          <span class="mini-chip tone-cyan">ON-DEMAND</span>
        </div>
      </header>
      <div class="term-panel-body">
        <div class="sr-only" role="status" aria-live="polite">
          {announcement()}
        </div>
        <div class="term-quick-row" role="group" aria-label="Example queries">
          <span class="term-quick-label">TRY</span>
          <button type="button" class="mini-button term-quick" onClick={() => runExample('BTC')}>
            BTC
          </button>
          <button type="button" class="mini-button term-quick" onClick={() => runExample('CVE-2024-3094')}>
            CVE-2024-3094
          </button>
          <button type="button" class="mini-button term-quick" onClick={() => runExample('8.8.8.8')}>
            8.8.8.8
          </button>
          <button type="button" class="mini-button term-quick" onClick={() => runExample('HELP')}>
            HELP
          </button>
        </div>

        <Show when={lookup().status === 'idle'}>
          <div class="term-query-help">
            <p>Type in the command bar above, then press Enter.</p>
            <ul>
              <li>
                <b>BTC</b> or <b>$PEPE</b> — crypto quote (Binance). <b>XAU</b> / <b>GOLD</b> — Gold API spot.
              </li>
              <li>
                <b>CVE-2024-3094</b> — MITRE CVE record, plus CISA KEV status and FIRST EPSS score from NEXUS context.
              </li>
              <li>
                <b>8.8.8.8</b> — Shodan InternetDB ports and hosts, plus RIPEstat network owner.
              </li>
              <li>
                <b>Any other word</b> — search the loaded terminal rows. <b>HELP</b> lists commands.
              </li>
            </ul>
            <p class="term-panel-foot">
              LOOKUPS GO FROM THIS BROWSER TO THE NAMED PROVIDERS OR THIS SITE'S DAILY EPSS SNAPSHOT · NO API KEYS · NO
              NEXUS SERVER
            </p>
          </div>
        </Show>

        <Show when={searchingQuery()}>
          <div class="term-empty term-pending">LOOKING UP {searchingQuery().toUpperCase()}…</div>
        </Show>

        <Show when={errorState()}>
          {(state) => (
            <div class="term-empty term-error" role="alert">
              <span>
                LOOKUP FAILED · {state().query.toUpperCase()} · {state().error}
              </span>
              <button
                type="button"
                class="mini-button"
                onClick={() => void props.desk.runCommand(state().query)}
              >
                RETRY
              </button>
            </div>
          )}
        </Show>

        <Show when={lookup().status === 'done' && outcome()?.kind === 'help'}>
          <QueryHelp desk={props.desk} />
        </Show>
        <Show when={ipData()}>{(data) => <QueryIp data={data()} />}</Show>
        <Show when={cveData()}>{(data) => <QueryCve data={data()} timeMode={props.timeMode} />}</Show>
        <Show when={tickerData()}>
          {(data) => <QueryTicker data={data()} nowMs={props.nowMs} />}
        </Show>
        <Show when={searchData()}>
          {(result) => <QuerySearch result={result()} nowMs={props.nowMs} />}
        </Show>
      </div>
    </section>
  );
}

/* ------------------------------------------------------------------------ */
/* Command bar, ticker tape and the full desk                               */
/* ------------------------------------------------------------------------ */

function CommandBar(props: PanelProps) {
  let historyPos: number | null = null;
  let draft = '';
  const suggestions = createMemo(() => {
    const values: string[] = ['HELP', 'REFRESH', 'CLEAR', 'CVE-2024-3094', '8.8.8.8'];
    for (const quote of props.desk.data('binance') ?? []) values.push(quote.base);
    for (const ticker of KNOWN_TICKERS) values.push(ticker);
    return Array.from(new Set(values));
  });
  const onKeyDown = (event: KeyboardEvent): void => {
    const history = props.desk.history();
    if (event.key === 'ArrowUp') {
      if (history.length === 0) return;
      event.preventDefault();
      if (historyPos === null) {
        draft = props.desk.command();
        historyPos = 0;
      } else {
        historyPos = Math.min(history.length - 1, historyPos + 1);
      }
      props.desk.setCommand(history[historyPos]);
    } else if (event.key === 'ArrowDown') {
      if (historyPos === null) return;
      event.preventDefault();
      if (historyPos > 0) {
        historyPos -= 1;
        props.desk.setCommand(history[historyPos]);
      } else {
        historyPos = null;
        props.desk.setCommand(draft);
      }
    }
  };
  return (
    <form
      class="term-cmdbar"
      role="search"
      aria-label="Terminal command bar"
      onSubmit={(event) => {
        event.preventDefault();
        historyPos = null;
        void props.desk.runCommand(props.desk.command());
      }}
    >
      <span class="term-prompt" aria-hidden="true">
        ›
      </span>
      <input
        class="term-cmd-input"
        type="text"
        inputmode="text"
        autocomplete="off"
        autocapitalize="off"
        spellcheck={false}
        list="term-command-suggestions"
        aria-label="Terminal command: ticker, CVE, IP address, HELP, or text to search"
        placeholder="BTC · CVE-2024-3094 · 8.8.8.8 · or a word to search"
        value={props.desk.command()}
        onInput={(event) => {
          historyPos = null;
          props.desk.setCommand(event.currentTarget.value);
        }}
        onKeyDown={onKeyDown}
      />
      <datalist id="term-command-suggestions">
        <For each={suggestions()}>{(value) => <option value={value} />}</For>
      </datalist>
      <button type="submit" class="term-cmd-go">
        RUN
      </button>
      <button type="button" class="term-cmd-btn" onClick={() => props.desk.clearCommand()}>
        CLEAR
      </button>
      <button type="button" class="term-cmd-btn" onClick={() => void props.desk.refreshAll(true)}>
        REFRESH
      </button>
    </form>
  );
}

interface PanelIndexEntry {
  id: string;
  label: string;
  keys: readonly TerminalSourceKey[];
}

const PANEL_INDEX: readonly PanelIndexEntry[] = [
  { id: 'term-panel-crypto', label: 'CRYPTO', keys: ['binance', 'cryptoGlobal', 'fearGreed', 'venues'] },
  { id: 'term-panel-predictions', label: 'PREDICTIONS', keys: ['polymarket'] },
  { id: 'term-panel-macro', label: 'RATES & METALS', keys: ['fiscalDebt', 'fiscalRates', 'metals'] },
  { id: 'term-panel-cyber', label: 'CYBER', keys: ['nvd'] },
  { id: 'term-panel-emergency', label: 'EMERGENCY', keys: ['nws', 'fema'] },
  { id: 'term-panel-onchain', label: 'ONCHAIN', keys: ['mempool', 'defi'] },
  { id: 'term-panel-space', label: 'SPACE', keys: ['iss', 'launches', 'spaceNews'] },
  { id: 'term-panel-tech', label: 'TECH', keys: ['hn', 'wikimedia'] },
  { id: 'term-panel-grid', label: 'GRID', keys: ['grid'] },
  { id: 'term-panel-query', label: 'QUERY', keys: [] },
];

function jumpToPanel(id: string): void {
  if (typeof document === 'undefined') return;
  document.getElementById(id)?.scrollIntoView({ block: 'start' });
}

function SavedLookups(props: PanelProps) {
  const canPin = createMemo(() => {
    const query = props.desk.lookupQuery();
    if (!query) return false;
    return !props.desk.saved().some((item) => item.toLowerCase() === query.toLowerCase());
  });
  return (
    <Show when={props.desk.saved().length > 0 || canPin()}>
      <div class="term-saved" role="group" aria-label="Saved lookups, stored in this browser only">
        <span class="term-saved-label" title="Saved lookups stay in this browser only">
          SAVED · LOCAL
        </span>
        <For each={props.desk.saved()}>
          {(query) => (
            <span class="term-saved-chip">
              <button
                type="button"
                class="term-saved-run"
                onClick={() => {
                  props.desk.setCommand(query);
                  void props.desk.runCommand(query);
                }}
                title={`Run saved lookup ${query}`}
              >
                {query}
              </button>
              <button
                type="button"
                class="term-saved-remove"
                onClick={() => props.desk.removeSavedLookup(query)}
                aria-label={`Remove saved lookup ${query}`}
                title="Remove saved lookup"
              >
                ×
              </button>
            </span>
          )}
        </For>
        <Show when={canPin()}>
          <button
            type="button"
            class="mini-button term-saved-pin"
            onClick={() => props.desk.saveCurrentLookup()}
            title="Save this lookup in this browser only"
          >
            PIN CURRENT
          </button>
        </Show>
      </div>
    </Show>
  );
}

function PanelIndex(props: PanelProps) {
  const rows = createMemo(() =>
    PANEL_INDEX.map((panel) => ({
      ...panel,
      health:
        panel.keys.length > 0
          ? terminalPanelHealth(props.desk.results(), panel.keys, props.nowMs, props.desk.loading)
          : ({ tone: 'dim', label: 'ON-DEMAND', issues: [] } as TerminalPanelHealth),
    })),
  );
  const issues = createMemo(() =>
    rows().flatMap((panel) => panel.health.issues.map((issue) => ({ ...issue, panelId: panel.id }))),
  );
  return (
    <>
      <nav class="term-index" aria-label="Terminal panel index">
        <span class="term-index-label">JUMP</span>
        <For each={rows()}>
          {(panel) => (
            <button
              type="button"
              class="term-index-item"
              onClick={() => jumpToPanel(panel.id)}
              title={`${panel.label} · ${panel.health.label}`}
              aria-label={`Go to ${panel.label} panel. ${panel.health.label}`}
            >
              <span class={`term-index-dot tone-${panel.health.tone}`} aria-hidden="true" />
              {panel.label}
            </button>
          )}
        </For>
      </nav>
      <Show when={issues().length > 0}>
        <div
          class="term-index-issues"
          role="group"
          aria-label="Feed issues. Activate one to retry that source and jump to its panel"
        >
          <span class="term-index-label">ISSUES</span>
          <For each={issues()}>
            {(issue) => (
              <button
                type="button"
                class={`term-issue-btn ${issue.tone === 'red' ? 'is-red' : ''}`}
                onClick={() => {
                  void props.desk.refreshSource(issue.key, true);
                  jumpToPanel(issue.panelId);
                }}
                title={`${issue.provider}: ${issue.text}. Click to retry and go to the panel.`}
                aria-label={`Retry ${issue.provider}: ${issue.text}`}
              >
                {issue.provider.toUpperCase()} · {shortIssue(issue.text)} ↻
              </button>
            )}
          </For>
        </div>
      </Show>
    </>
  );
}

function DeskView(props: PanelProps) {
  const tape = createMemo(() => buildTapeRows(props.desk, props.market));
  return (
    <div class="term-desk">
      <CommandBar desk={props.desk} market={props.market} nowMs={props.nowMs} timeMode={props.timeMode} />
      <div class="term-cmd-meta">
        <span>
          {props.desk.okCount()}/{props.desk.totalCount} FEEDS LOADED · {TERMINAL_PROVIDER_COUNT} KEY-FREE PUBLIC API
          PROVIDERS
        </span>
        <span>
          {props.desk.lastUpdated() !== null
            ? `LAST OK FETCH ${fmtRelativeTime(props.desk.lastUpdated(), props.nowMs).toUpperCase()}`
            : 'STARTING FEEDS…'}
        </span>
      </div>
      <SavedLookups desk={props.desk} market={props.market} nowMs={props.nowMs} timeMode={props.timeMode} />
      <PanelIndex desk={props.desk} market={props.market} nowMs={props.nowMs} timeMode={props.timeMode} />
      <div class="term-tape-wrap" aria-label="Cross-asset tape">
        <Show
          when={tape().length > 0}
          fallback={<div class="term-tape-empty">LOADING CROSS-ASSET TAPE…</div>}
        >
          <div class="term-tape" role="list">
            <For each={tape()}>
              {(row) => (
                <div class={`term-tape-cell ${row.tone}`} role="listitem" title={row.title}>
                  <span class="term-tape-sym">{row.symbol}</span>
                  <span class="term-tape-val">{row.value}</span>
                  <span class="term-tape-detail">{row.detail}</span>
                </div>
              )}
            </For>
          </div>
        </Show>
      </div>
      <div class="term-grid-wrap">
        <div class="term-grid">
          <CryptoPanel desk={props.desk} market={props.market} nowMs={props.nowMs} timeMode={props.timeMode} />
          <PredictionsPanel desk={props.desk} market={props.market} nowMs={props.nowMs} timeMode={props.timeMode} />
          <MacroPanel desk={props.desk} market={props.market} nowMs={props.nowMs} timeMode={props.timeMode} />
          <CyberPanel desk={props.desk} market={props.market} nowMs={props.nowMs} timeMode={props.timeMode} />
          <EmergencyPanel desk={props.desk} market={props.market} nowMs={props.nowMs} timeMode={props.timeMode} />
          <OnchainPanel desk={props.desk} market={props.market} nowMs={props.nowMs} timeMode={props.timeMode} />
          <SpacePanel desk={props.desk} market={props.market} nowMs={props.nowMs} timeMode={props.timeMode} />
          <TechPanel desk={props.desk} market={props.market} nowMs={props.nowMs} timeMode={props.timeMode} />
          <GridPanel desk={props.desk} market={props.market} nowMs={props.nowMs} timeMode={props.timeMode} />
          <QueryPanel desk={props.desk} market={props.market} nowMs={props.nowMs} timeMode={props.timeMode} />
        </div>
      </div>
      <div class="term-desk-foot">
        <span>
          NEXUS MULTI-API TERMINAL · {TERMINAL_PROVIDER_COUNT} KEY-FREE PUBLIC API PROVIDERS ·{' '}
          {props.desk.totalCount} BACKGROUND FEEDS
        </span>
        <span>INFORMATIONAL ONLY — NOT INVESTMENT ADVICE · SOURCE AND FETCH AGE ON EVERY PANEL</span>
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------------ */
/* Dedicated terminal screen (?screen=terminal)                             */
/* ------------------------------------------------------------------------ */

export function TerminalScreen(props: TerminalScreenProps) {
  let screenRef: HTMLElement | undefined;
  const [timeMode, setTimeMode] = createSignal<TerminalTimeMode>(loadTimeMode(localStorageOrNull()));
  const toggleTimeMode = (): void => {
    const next: TerminalTimeMode = timeMode() === 'utc' ? 'local' : 'utc';
    setTimeMode(next);
    saveTimeMode(localStorageOrNull(), next);
  };

  onMount(() => {
    // Ready for typing as soon as the screen opens. This is a page, not a
    // modal dialog, so there is no focus trap: Tab moves through the desk.
    screenRef?.querySelector<HTMLInputElement>('.term-cmd-input')?.focus({ preventScroll: true });
  });

  return (
    <main ref={screenRef} class="term-screen" id="terminal-screen" aria-label="NEXUS multi-API terminal">
      <section class="terminal-window" aria-label="Multi-API terminal desk">
        <header class="term-window-bar">
          <div class="term-window-brand">
            <span class="term-brand-chip">NEXUS</span>
            <h1 class="term-window-title">TERMINAL</h1>
            <span class="term-window-sub">MULTI-API MARKET &amp; WORLD DESK</span>
          </div>
          <div class="term-window-meta">
            <span class="term-window-stat">
              <b>{props.desk.okCount()}</b>/{props.desk.totalCount} FEEDS
            </span>
            <span class="term-window-stat">{TERMINAL_PROVIDER_COUNT} API PROVIDERS</span>
            <span class="term-window-stat term-utc">
              <button
                type="button"
                class="term-time-toggle"
                onClick={toggleTimeMode}
                aria-label={`Time display is ${
                  timeMode() === 'utc' ? 'UTC' : `local time, ${localTimeZone()}`
                }. Switch time display`}
                title={
                  timeMode() === 'utc'
                    ? `UTC time is shown. Click to show local time (${localTimeZone()}).`
                    : `Local time (${localTimeZone()}) is shown. UTC: ${formatCompactTime(
                        props.nowMs,
                        'utc',
                      )}. Click to show UTC.`
                }
              >
                {formatClockTime(props.nowMs, timeMode())}
              </button>
            </span>
            <span class="term-live-mark">
              <span class="term-live-dot" aria-hidden="true" />
              PUBLIC APIS · NO KEYS
            </span>
          </div>
          <div class="term-window-actions">
            <button
              type="button"
              class="term-cmd-btn term-back-btn"
              onClick={() => props.onBack()}
              title="Back to dashboard (Esc)"
              aria-label="Back to dashboard"
              aria-keyshortcuts="Escape"
            >
              ← BACK <kbd>ESC</kbd>
            </button>
          </div>
        </header>
        <DeskView desk={props.desk} market={props.market} nowMs={props.nowMs} timeMode={timeMode()} />
      </section>
    </main>
  );
}
