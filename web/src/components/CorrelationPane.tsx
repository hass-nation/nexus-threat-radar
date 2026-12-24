import { createMemo, createSignal, For, Show } from 'solid-js';
import { CORRELATION_EVIDENCE_LIMIT, CORRELATION_LOOKBACK_HOURS, CORRELATION_WINDOWS, correlateSituation, type AssociationBasis, type CorrelationWindow } from '../lib/correlation';
import { fmtUtcCompact, isHttpUrl } from '../lib/format';
import { SITUATION_SOURCE_LABELS, type SituationEvent } from '../lib/situation';

const BASIS: Record<AssociationBasis, string> = {
  'map-point': 'Map-point country assignment',
  'source-location-code': 'Reported location code',
  'headline-mention': 'Country name in headline',
};

export function CorrelationPane(props: {
  events: readonly SituationEvent[];
  country: string | null;
  nowMs: number;
  replay: boolean;
  partial: boolean;
  onSelectCountry: (code: string) => void;
}) {
  const [hours, setHours] = createSignal<CorrelationWindow>(24);
  const result = createMemo(() => correlateSituation(props.events, props.nowMs, hours(), props.country));
  return <section class="correlation-pane" aria-label="Cross-source co-occurrences">
    <div class="pane-label-row">
      <span class="section-label">CROSS-SOURCE SIGNALS</span>
      <span class="mini-chip tone-cyan">{props.replay ? 'REPLAY PAUSED' : `${result().totalGroups} WINDOWS`}</span>
    </div>
    <p class="pane-note">Groups dated reports associated with the same country within a bounded time window. A time or country match is not proof of a common event, attack, independent confirmation or causation.</p>
    <Show when={!props.replay} fallback={<div class="inline-warn">Correlation is paused during cyber replay because other sources remain live.</div>}>
      <div class="correlation-controls">
        <div class="segmented" role="group" aria-label="Correlation time window">
          <For each={CORRELATION_WINDOWS}>{window =>
            <button type="button" class="seg-button" classList={{ active: hours() === window }} aria-pressed={hours() === window} onClick={() => setHours(window)}>{window}H</button>
          }</For>
        </div>
        <span class="pane-source">LAST {CORRELATION_LOOKBACK_HOURS / 24} DAYS</span>
      </div>
      <Show when={props.partial}>
        <p class="inline-warn">Partial feed coverage or timeline caps: absence of a match is not evidence of absence.</p>
      </Show>
      <p class="pane-note">{result().eligibleObservations} eligible observations · {result().eligibleCountries} associated countries. News requires a country-name mention; periodic market, vessel, weather, space and unlocated routing rows are excluded.</p>
      <Show when={result().groups.length > 0} fallback={<div class="empty-inline">No recent multi-feed windows in the loaded observations.</div>}>
        <div class="correlation-list">
          <For each={result().groups}>{group =>
            <details class="correlation-card">
              <summary>
                <span class="correlation-heading"><strong>{group.country}</strong> · {group.sources.length} FEEDS · {group.count} ROWS</span>
                <span class="correlation-range">{fmtUtcCompact(group.first)} — {fmtUtcCompact(group.last)}</span>
              </summary>
              <div class="correlation-content">
                <div class="source-chip-row">
                  <For each={group.sources}>{source => <span class="mini-chip">{SITUATION_SOURCE_LABELS[source]}</span>}</For>
                </div>
                <Show when={!props.country}><button type="button" class="mini-button" onClick={() => props.onSelectCountry(group.country)}>OPEN {group.country} DOSSIER →</button></Show>
                <ul class="correlation-evidence" aria-label="Underlying source observations">
                  <For each={group.evidence}>{row => <li>
                    <div class="correlation-evidence-meta"><span>{SITUATION_SOURCE_LABELS[row.source]}</span><time>{fmtUtcCompact(row.time)}</time></div>
                    <Show when={row.event.url && isHttpUrl(row.event.url)} fallback={<span>{row.event.title}</span>}>
                      <a href={row.event.url!} target="_blank" rel="noopener noreferrer">{row.event.title} ↗</a>
                    </Show>
                    <div class="pane-note">{BASIS[row.basis]} · {row.event.detail}</div>
                  </li>}</For>
                </ul>
                <Show when={group.count > CORRELATION_EVIDENCE_LIMIT}>
                  <span class="pane-source">SHOWING {group.evidence.length} REPRESENTATIVE ROWS OF {group.count}; FULL LOADED ROWS IN TIMELINE.</span>
                </Show>
              </div>
            </details>
          }</For>
        </div>
        <Show when={result().totalGroups > result().groups.length}><p class="pane-note">Showing {result().groups.length} newest of {result().totalGroups} windows.</p></Show>
      </Show>
    </Show>
  </section>;
}
