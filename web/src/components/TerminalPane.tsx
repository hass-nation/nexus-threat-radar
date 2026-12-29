import { For, Show, createEffect, createMemo, onCleanup, type JSX } from 'solid-js';
import { installFocusTrap } from '../lib/focusTrap';
import {
  fmtRelativeTime,
  fmtUtcCompact,
  fmtUtcDateShort,
  formatCompact,
  formatNumber,
  isHttpUrl,
} from '../lib/format';
import { formatQuoteValue } from '../lib/marketView';
import type { MarketOverview } from '../lib/marketLive';
import {
  TERMINAL_LOOKUP_PROVIDERS,
  TERMINAL_PROVIDER_COUNT,
  TERMINAL_SOURCE_DEFS,
  formatBps,
  formatCryptoPrice,
  formatProbability,
  formatSignedPercentValue,
  formatUsd,
  formatUsdCompact,
  terminalFreshness,
  type IpLookupResult,
  type TerminalFreshnessView,
  type TerminalLookupOutcome,
  type TerminalSearchHit,
  type TerminalSourceKey,
  type TickerLookupResult,
  type CveLookupResult,
} from '../lib/terminal';
import type { TerminalDesk } from '../lib/createTerminalDesk';

export interface TerminalPaneProps {
  desk: TerminalDesk;
  market: MarketOverview | null;
  nowMs: number;
  onOpenOverlay: () => void;
}

export interface TerminalOverlayProps {
  open: boolean;
  desk: TerminalDesk;
  market: MarketOverview | null;
  nowMs: number;
  onClose: () => void;
}

interface PanelProps {
  desk: TerminalDesk;
  market: MarketOverview | null;
  nowMs: number;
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
  title: string;
  head?: JSX.Element;
  class?: string;
  children: JSX.Element;
}) {
  return (
    <section class={`term-panel ${props.class ?? ''}`.trim()} aria-label={props.title}>
      <header class="term-panel-head">
        <div class="term-panel-name">
          <span class="term-panel-mark" aria-hidden="true" />
          <h3>{props.title}</h3>
        </div>
        <div class="term-panel-head-right">{props.head}</div>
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
      title="CRYPTO TAPE"
      head={<SourceBadge desk={props.desk} source="binance" nowMs={props.nowMs} />}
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
      title="PREDICTION MARKETS"
      head={<SourceBadge desk={props.desk} source="polymarket" nowMs={props.nowMs} />}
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
      title="RATES, DEBT &amp; METALS"
      head={<span class="mini-chip tone-cyan">MACRO</span>}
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
  return (
    <Panel
      title="CYBER THREATS"
      head={<SourceBadge desk={props.desk} source="nvd" nowMs={props.nowMs} />}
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
                  <span class="term-score tone-red">
                    {cve.score !== null ? `CVSS ${formatNumber(cve.score, 1)}` : cve.severity}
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
        NVD API 2.0 · CRITICAL SEVERITY FILTER · 48-HOUR WINDOW AT FETCH TIME · TYPE A CVE ID IN THE COMMAND BAR FOR ITS
        MITRE RECORD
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
      title="US EMERGENCY WATCH"
      head={<span class="mini-chip tone-amber">US ONLY</span>}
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
      title="ONCHAIN &amp; DEFI"
      head={<SourceBadge desk={props.desk} source="defi" nowMs={props.nowMs} />}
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
      title="SPACE &amp; ORBIT"
      head={<SourceBadge desk={props.desk} source="iss" nowMs={props.nowMs} />}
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
          {iss()!.observed_at !== null
            ? `${fmtRelativeTime(iss()!.observed_at, props.nowMs)} (${fmtUtcCompact(iss()!.observed_at!)})`
            : 'NOT LISTED'}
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
                  <span>{fmtUtcCompact(launch.start)}</span>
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
    <Panel title="TECH &amp; CULTURE" head={<span class="mini-chip tone-dim">HN · WIKIMEDIA</span>}>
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
      title="UK GRID &amp; CARBON"
      head={<SourceBadge desk={props.desk} source="grid" nowMs={props.nowMs} />}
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
          <b>CVE-2024-3094</b> — record from MITRE CVE Services, with published CVSS metrics.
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

function QueryCve(props: { data: CveLookupResult }) {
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
          <b>{data().published_at !== null ? fmtUtcCompact(data().published_at!) : 'NOT LISTED'}</b>
        </div>
        <div>
          <span>UPDATED</span>
          <b>{data().updated_at !== null ? fmtUtcCompact(data().updated_at!) : 'NOT LISTED'}</b>
        </div>
      </div>
      <Show when={data().vector}>
        <div class="term-vector">{data().vector}</div>
      </Show>
      <div class="term-query-links">
        <a href={data().url} target="_blank" rel="noopener noreferrer">
          CVE.ORG RECORD ↗
        </a>
        <a href={data().nvd_url} target="_blank" rel="noopener noreferrer">
          NVD DETAIL ↗
        </a>
      </div>
      <p class="term-panel-foot">
        OFFICIAL CVE RECORD FROM MITRE CVE SERVICES · SCORE AS PUBLISHED IN A CNA OR ADP METRIC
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

  createEffect(() => {
    const state = lookup();
    if (state.status === 'idle' || state === lastLookup) return;
    lastLookup = state;
    queueMicrotask(() => {
      // The docked pane and the overlay share one desk. While the overlay is
      // open, only its own Query Desk may scroll; otherwise the hidden docked
      // copy would scroll the page behind the fixed overlay (very visible on
      // mobile, where the right column sits below the main workspace).
      if (document.querySelector('.terminal-overlay') && !sectionRef?.closest('.terminal-overlay')) return;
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
    <section ref={sectionRef} class="term-panel term-query-panel" aria-label="Query desk">
      <header class="term-panel-head">
        <div class="term-panel-name">
          <span class="term-panel-mark" aria-hidden="true" />
          <h3>QUERY DESK</h3>
        </div>
        <div class="term-panel-head-right">
          <span class="mini-chip tone-cyan">ON-DEMAND</span>
        </div>
      </header>
      <div class="term-panel-body">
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
                <b>CVE-2024-3094</b> — official CVE record from MITRE CVE Services.
              </li>
              <li>
                <b>8.8.8.8</b> — Shodan InternetDB ports and hosts, plus RIPEstat network owner.
              </li>
              <li>
                <b>Any other word</b> — search the loaded terminal rows. <b>HELP</b> lists commands.
              </li>
            </ul>
            <p class="term-panel-foot">
              LOOKUPS GO FROM THIS BROWSER TO THE NAMED PROVIDER · NO API KEYS · NO NEXUS SERVER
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
        <Show when={cveData()}>{(data) => <QueryCve data={data()} />}</Show>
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
  return (
    <form
      class="term-cmdbar"
      role="search"
      aria-label="Terminal command bar"
      onSubmit={(event) => {
        event.preventDefault();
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
        aria-label="Terminal command: ticker, CVE, IP address, HELP, or text to search"
        placeholder="BTC · CVE-2024-3094 · 8.8.8.8 · or a word to search"
        value={props.desk.command()}
        onInput={(event) => props.desk.setCommand(event.currentTarget.value)}
      />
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

function DeskView(props: PanelProps & { variant: 'overlay' | 'pane' }) {
  const tape = createMemo(() => buildTapeRows(props.desk, props.market));
  return (
    <div class="term-desk" classList={{ 'term-desk-overlay': props.variant === 'overlay' }}>
      <CommandBar desk={props.desk} market={props.market} nowMs={props.nowMs} />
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
          <CryptoPanel desk={props.desk} market={props.market} nowMs={props.nowMs} />
          <PredictionsPanel desk={props.desk} market={props.market} nowMs={props.nowMs} />
          <MacroPanel desk={props.desk} market={props.market} nowMs={props.nowMs} />
          <CyberPanel desk={props.desk} market={props.market} nowMs={props.nowMs} />
          <EmergencyPanel desk={props.desk} market={props.market} nowMs={props.nowMs} />
          <OnchainPanel desk={props.desk} market={props.market} nowMs={props.nowMs} />
          <SpacePanel desk={props.desk} market={props.market} nowMs={props.nowMs} />
          <TechPanel desk={props.desk} market={props.market} nowMs={props.nowMs} />
          <GridPanel desk={props.desk} market={props.market} nowMs={props.nowMs} />
          <QueryPanel desk={props.desk} market={props.market} nowMs={props.nowMs} />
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
/* Docked pane and full-screen overlay                                      */
/* ------------------------------------------------------------------------ */

export function TerminalPane(props: TerminalPaneProps) {
  return (
    <div class="tab-pane term-pane">
      <div class="term-dock-head">
        <div>
          <div class="section-label">MULTI-API TERMINAL</div>
          <p class="pane-note">
            One dense desk for markets, prediction odds, macro, cyber, US emergency alerts, space, tech, the UK grid and
            live IP / CVE / ticker lookups. Every panel names its source and fetch age. Open the full-screen terminal for
            the complete wall layout.
          </p>
        </div>
        <button type="button" class="mini-button term-open-btn" onClick={() => props.onOpenOverlay()}>
          OPEN FULLSCREEN <kbd>Y</kbd>
        </button>
      </div>
      <DeskView variant="pane" desk={props.desk} market={props.market} nowMs={props.nowMs} />
    </div>
  );
}

export function TerminalOverlay(props: TerminalOverlayProps) {
  let panelRef: HTMLElement | undefined;
  let trap: (() => void) | undefined;

  createEffect(() => {
    if (!props.open) {
      trap?.();
      trap = undefined;
      return;
    }
    queueMicrotask(() => {
      if (!props.open) return;
      trap = installFocusTrap(panelRef);
      panelRef?.querySelector<HTMLInputElement>('.term-cmd-input')?.focus({ preventScroll: true });
    });
  });

  onCleanup(() => {
    trap?.();
    trap = undefined;
  });

  return (
    <Show when={props.open}>
      <div class="terminal-overlay">
        <section
          ref={(element) => {
            panelRef = element;
          }}
          tabindex="-1"
          class="terminal-window"
          role="dialog"
          aria-modal="true"
          aria-label="NEXUS multi-API terminal"
        >
          <header class="term-window-bar">
            <div class="term-window-brand">
              <span class="term-brand-chip">NEXUS</span>
              <span class="term-window-title">TERMINAL</span>
              <span class="term-window-sub">MULTI-API MARKET &amp; WORLD DESK</span>
            </div>
            <div class="term-window-meta">
              <span class="term-window-stat">
                <b>{props.desk.okCount()}</b>/{props.desk.totalCount} FEEDS
              </span>
              <span class="term-window-stat">{TERMINAL_PROVIDER_COUNT} API PROVIDERS</span>
              <span class="term-window-stat term-utc">
                UTC {new Date(props.nowMs).toISOString().slice(0, 19).replace('T', ' ')}
              </span>
              <span class="term-live-mark">
                <span class="term-live-dot" aria-hidden="true" />
                PUBLIC APIS · NO KEYS
              </span>
            </div>
            <div class="term-window-actions">
              <button
                type="button"
                class="term-cmd-btn term-close-btn"
                onClick={() => props.onClose()}
                title="Close terminal (Esc)"
              >
                CLOSE <kbd>ESC</kbd>
              </button>
            </div>
          </header>
          <DeskView variant="overlay" desk={props.desk} market={props.market} nowMs={props.nowMs} />
        </section>
      </div>
    </Show>
  );
}
