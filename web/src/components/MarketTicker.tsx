import { For, Show } from 'solid-js';
import type { MarketOverview } from '../lib/marketLive';
import { tickerRows } from '../lib/marketView';

export interface MarketTickerProps {
  market: MarketOverview | null;
  nowMs: number;
  loading: boolean;
}

/** Slim quote strip for the center column. Informational only. */
export function MarketTicker(props: MarketTickerProps) {
  const rows = () => tickerRows(props.market, props.nowMs);
  return (
    <section
      class="market-ticker"
      aria-label="Market quotes. Informational only, not investment advice."
    >
      <Show
        when={props.market || !props.loading}
        fallback={<div class="ticker-loading">LOADING MARKET QUOTES…</div>}
      >
        <ul class="ticker-track">
          <For each={rows()}>
            {(row) => (
              <li class={`ticker-cell tone-${row.tone}`} title={row.title}>
                <span class="ticker-key">{row.symbol}</span>
                <span class="ticker-val">{row.value}</span>
                <span class="ticker-detail">{row.detail}</span>
              </li>
            )}
          </For>
        </ul>
      </Show>
    </section>
  );
}
