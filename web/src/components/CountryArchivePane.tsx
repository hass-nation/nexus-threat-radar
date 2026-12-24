import { createEffect, createMemo, createResource, createSignal, For, on, Show } from 'solid-js';
import { getCountryName } from '../lib/countryGeometry';
import { archiveCalendar, archiveCountries, countryDayMetrics, countryWorldGroups, mentionAnomaly, normalizeCountryArchive, type ArchivedHeadline, type CountryArchive } from '../lib/countryArchive';

const ARCHIVE_URL = import.meta.env.BASE_URL+'data/country-history.json';
const ARCHIVE_SOURCE = 'https://github.com/hass-nation/nexus-threat-radar/blob/main/web/data/country-history.json';
const fmt = (value:number|null) => value===null?'—':String(value);
const label = (cc:string) => getCountryName(cc)??cc;
const utc = (ms:number) => new Date(ms).toISOString().replace('T',' ').slice(0,16)+' UTC';
type Result = { archive:CountryArchive|null; error:string|null };
async function fetchArchive():Promise<Result> {
  const controller=new AbortController();
  const timer=setTimeout(()=>controller.abort(),15000);
  try {
    const response=await fetch(ARCHIVE_URL,{cache:'no-store',signal:controller.signal});
    if (response.status===404) return {archive:null,error:'Waiting for the first scheduled country archive capture.'};
    if (!response.ok) return {archive:null,error:'Archive fetch failed (HTTP '+response.status+').'};
    const archive=normalizeCountryArchive(await response.json());
    return archive?{archive,error:null}:{archive:null,error:'Archive schema is unsupported or malformed.'};
  } catch { return {archive:null,error:'Could not load the recorded country archive.'}; }
  finally {clearTimeout(timer);}
}

function EvidenceLink(props:{item:ArchivedHeadline}) {
  return <li class="archive-evidence-row">
    <a href={props.item.url} target="_blank" rel="noopener noreferrer">{props.item.title}</a>
    <span>{props.item.source} · {props.item.published_at===null?'publication date unknown':utc(props.item.published_at)}</span>
  </li>;
}
export function CountryArchivePane(props:{selectedCountry:string|null; compareCountry:string|null}) {
  const [result,{refetch}]=createResource(fetchArchive);
  const [primary,setPrimary]=createSignal(props.selectedCountry??'');
  const [comparison,setComparison]=createSignal(props.compareCountry??'');
  const [window,setWindow]=createSignal(7);
  const [pickedDate,setPickedDate]=createSignal('');
  createEffect(on(()=>props.selectedCountry,cc=>{if(cc)setPrimary(cc);},{defer:true}));
  createEffect(on(()=>props.compareCountry,cc=>setComparison(cc??''),{defer:true}));
  const archive=()=>result()?.archive??null;
  const codes=createMemo(()=>{
    const a=archive(); const all=new Set(a?archiveCountries(a):[]);
    if(primary())all.add(primary()); if(comparison())all.add(comparison());
    return [...all].sort((a,b)=>label(a).localeCompare(label(b)));
  });
  const country=()=>primary()||codes()[0]||'';
  const other=()=>comparison()===country()?'':comparison();
  const calendar=createMemo(()=>archive()?archiveCalendar(archive()!,window()):[]);
  const date=()=>calendar().some(d=>d.date===pickedDate())?pickedDate():calendar().at(-1)?.date??'';
  const current=()=>calendar().find(d=>d.date===date())?.day??null;
  const groups=()=>countryWorldGroups(current(),country());
  const comparisonGroups=()=>other()?countryWorldGroups(current(),other()):null;
  const anomaly=()=>archive()&&date()&&country()?mentionAnomaly(archive()!,date(),country()):null;
  const step=(delta:number)=>{
    const list=calendar(),index=list.findIndex(d=>d.date===date()),next=list[index+delta];
    if(next)setPickedDate(next.date);
  };
  return <section class="country-archive" aria-label="Recorded country intelligence">
    <div class="pane-label-row">
      <span class="section-label">COUNTRY INTELLIGENCE HISTORY</span>
      <button class="mini-button" type="button" disabled={result.loading} onClick={()=>void refetch()}>REFRESH</button>
    </div>
    <p class="pane-note">Recorded daily news samples. Playback does not rewind the live map or cyber telemetry. Missing captures are not zero; mentions measure coverage, not risk.</p>
    <Show when={!result.loading||result()} fallback={<div class="empty-inline">LOADING COUNTRY ARCHIVE…</div>}>
      <Show when={archive()} fallback={<div class="empty-inline" role="status">{result()?.error??'COUNTRY ARCHIVE UNAVAILABLE'}</div>}>
        <div class="archive-controls">
          <label>COUNTRY<select aria-label="History country" value={country()} onChange={e=>setPrimary(e.currentTarget.value)}>
            <For each={codes()}>{cc=><option value={cc}>{label(cc)} ({cc})</option>}</For>
          </select></label>
          <label>COMPARE<select aria-label="Compare historical country" value={other()} onChange={e=>setComparison(e.currentTarget.value)}>
            <option value="">NO COMPARISON</option>
            <For each={codes().filter(cc=>cc!==country())}>{cc=><option value={cc}>{label(cc)} ({cc})</option>}</For>
          </select></label>
          <label>WINDOW<select value={String(window())} onChange={e=>setWindow(Number(e.currentTarget.value))}><option value="7">7 DAYS</option><option value="30">30 DAYS</option></select></label>
        </div>
        <div class="archive-provenance"><a href={ARCHIVE_SOURCE} target="_blank" rel="noopener noreferrer">ARCHIVE SOURCE</a> · LAST UPDATED {utc(archive()!.updated_at)}</div>
        <Show when={codes().length&&archive()!.days.length} fallback={<div class="empty-inline">NO RECORDED COUNTRY CAPTURES YET</div>}>
          <div class="archive-table-wrap">
            <table class="archive-table">
              <thead><tr><th rowspan="2">UTC DAY</th><th colspan="2">{country()}</th><Show when={other()}><th colspan="2">{other()}</th></Show><th rowspan="2">FEEDS</th></tr>
                <tr><th title="Local edition headline sample">LOCAL</th><th title="Distinct world headline wording mentioning country">WORLD</th><Show when={other()}><th>LOCAL</th><th>WORLD</th></Show></tr></thead>
              <tbody><For each={calendar()}>{row=>{
                const one=()=>countryDayMetrics(row.day,country()), two=()=>countryDayMetrics(row.day,other());
                return <tr classList={{'archive-selected':date()===row.date}}><th><button type="button" aria-pressed={date()===row.date} onClick={()=>setPickedDate(row.date)}>{row.date.slice(5)}</button></th>
                  <td>{fmt(one().local)}</td><td>{fmt(one().world)}</td><Show when={other()}><td>{fmt(two().local)}</td><td>{fmt(two().world)}</td></Show><td>{fmt(row.day?.world?.sources.length??null)}</td></tr>;
              }}</For></tbody>
            </table>
          </div>
          <div class="archive-playback">
            <button type="button" class="mini-button" aria-label="Previous archive day" disabled={date()===calendar()[0]?.date} onClick={()=>step(-1)}>‹</button>
            <span class="section-label">PLAYBACK · {date()}</span>
            <button type="button" class="mini-button" aria-label="Next archive day" disabled={date()===calendar().at(-1)?.date} onClick={()=>step(1)}>›</button>
          </div>
          <Show when={current()} fallback={<div class="empty-inline">NO CAPTURE FOR THIS UTC DAY</div>}>
            <div class="archive-metrics">
              <span>WORLD MENTIONS <strong>{fmt(countryDayMetrics(current(),country()).world)}</strong></span>
              <span>MATCHING FEEDS <strong>{fmt(countryDayMetrics(current(),country()).matchingFeeds)}</strong></span>
              <span>REPEATED HEADLINES <strong>{fmt(countryDayMetrics(current(),country()).feedMatches)}</strong></span>
            </div>
            <Show when={anomaly()}>{a=><div class="archive-anomaly">
              <span class="section-label">MENTION ANOMALY · {country()}</span>
              <Show when={a().score!==null} fallback={<p>{a().reason==='no-capture'?'No world capture.':a().reason==='zero-dispersion'?'Baseline dispersion is zero; standardized score unavailable.':'Need seven earlier days with the same contributing feed set ('+a().samples+'/7).'} </p>}>
                <p><strong>{a().score!.toFixed(2)} modified z</strong> · {Math.abs(a().score!)>=3.5?'UNUSUAL OBSERVED COVERAGE':'WITHIN BASELINE THRESHOLD'}</p>
              </Show>
              <Show when={a().baseline!==null}><p>Current {fmt(a().current)} · prior median {fmt(a().baseline)} · MAD {fmt(a().mad)} · {a().samples} comparable days</p></Show>
              <p>Median/MAD of earlier identical-source samples; not a threat score, forecast or proof of an event.</p>
            </div>}</Show>
            <Show when={current()?.world}>{w=><p class="pane-note">WORLD CAPTURE {utc(w().captured_at)} · {w().sources.join(' / ').toUpperCase()} · literal name matches; limited samples.</p>}</Show>
            <For each={[country(),other()].filter(Boolean)}>{cc=><div class="archive-country-evidence">
              <span class="section-label">{label(cc)} · LOCAL EDITION</span>
              <Show when={current()?.local[cc]} fallback={<div class="empty-inline">NO SUCCESSFUL LOCAL CAPTURE</div>}>{local=><>
                <p class="pane-note">CAPTURED {utc(local().captured_at)} · not necessarily about this country</p>
                <ul class="archive-evidence"><For each={local().items}>{item=><EvidenceLink item={item}/>}</For></ul>
              </>}</Show>
              <span class="section-label">{label(cc)} · WORLD HEADLINES</span>
              <Show when={cc===country()?groups():comparisonGroups()} fallback={<div class="empty-inline">NO WORLD CAPTURE</div>}>{hits=><>
                <Show when={hits().length>0} fallback={<div class="empty-inline">NO LITERAL NAME MATCHES IN THIS SAMPLE</div>}>
                  <For each={hits()}>{group=><div class="archive-group">
                    <Show when={group.feeds.length>1}><span class="archive-repeat">SAME NORMALIZED HEADLINE · {group.feeds.length} FEEDS (NOT INDEPENDENT CONFIRMATION)</span></Show>
                    <ul class="archive-evidence"><For each={group.items}>{item=><EvidenceLink item={item}/>}</For></ul>
                  </div>}</For>
                </Show>
              </>}</Show>
            </div>}</For>
          </Show>
        </Show>
      </Show>
    </Show>
  </section>;
}
