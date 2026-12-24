import {createMemo,createResource,createSignal,For,Show,untrack} from 'solid-js';
import {getCountryFeatures} from '../lib/countryGeometry';
import type {CountryWeather,HazardOverview,SpaceWeather} from '../lib/environment';
import type {MarketOverview,MarketSourceResult} from '../lib/marketLive';
import type {Overview} from '../lib/types';
import {buildGlobalTimeline} from '../lib/situation';
import {buildIntelligenceGraph,graphNeighbors,radialGraph,normalizeTradeSnapshot,GRAPH_KINDS,GRAPH_LABELS,type GraphFilter,type GraphEdge,type TradeSnapshot} from '../lib/intelligenceGraph';

const TRADE_URL=import.meta.env.BASE_URL+'data/trade-graph.json';
const TRADE_DOCS='https://comtrade.un.org/en/api-docs';
const fmtUsd=(n:number)=>new Intl.NumberFormat('en-GB',{style:'currency',currency:'USD',maximumFractionDigits:0}).format(n);
const utc=(ms:number)=>new Date(ms).toISOString().replace('T',' ').slice(0,16)+' UTC';
const short=(s:string)=>s.length>16?s.slice(0,15)+'…':s;
type TradeResult={data:TradeSnapshot|null;error:string|null};
async function loadTrade():Promise<TradeResult>{
  const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),10000);
  try{
    const response=await fetch(TRADE_URL,{cache:'no-store',signal:controller.signal});
    if(response.status===404)return {data:null,error:'Waiting for the first scheduled UN Comtrade capture.'};
    if(!response.ok)return {data:null,error:'Trade snapshot HTTP '+response.status};
    const data=normalizeTradeSnapshot(await response.json());
    return {data,error:data?null:'Invalid trade snapshot'};
  }catch{return {data:null,error:'Trade snapshot unavailable'};}finally{clearTimeout(timer);}
}
function EdgeEvidence(props:{edge:GraphEdge}){
  const t=()=>props.edge.trade;
  const [expanded,setExpanded]=createSignal(false);
  return <article class="graph-edge">
    <div class="graph-edge-head"><span class={'graph-kind graph-kind-'+props.edge.kind}>{GRAPH_LABELS[props.edge.kind]}</span><Show when={!t()}><span>{props.edge.count} RECORD{props.edge.count===1?'':'S'}</span></Show></div>
    <Show when={t()}>{row=><div class="graph-trade">
      <strong>{row().reporter} {row().flow==='M'?'IMPORTS FROM':'EXPORTS TO'} {row().cc}</strong>
      <span>{row().year} · {fmtUsd(row().usd)} · {row().share_pct===null?'share unavailable':row().share_pct!.toFixed(2)+'% of reporter world '+(row().flow==='M'?'imports':'exports')}</span>
      <span>{row().world_usd===null?'World total unavailable':'Reported world total '+fmtUsd(row().world_usd!)}</span>
      <span>{row().status==='error'?'RETAINED AFTER FETCH FAILURE':'DECLARED ANNUAL GOODS VALUE'} · {row().fetched_at?utc(row().fetched_at!):'capture unavailable'}</span>
    </div>}</Show>
    <ul class="graph-evidence">
      <For each={expanded()?props.edge.evidence:props.edge.evidence.slice(0,3)}>{e=><li>
        <Show when={e.url} fallback={<span>{e.title}</span>}><a href={e.url!} target="_blank" rel="noopener noreferrer">{e.title}</a></Show>
        <small>{e.source} · {e.time===null?'undated':utc(e.time)} · {e.basis}</small>
      </li>}</For>
    </ul>
    <Show when={props.edge.evidence.length>3}><button class="mini-button" type="button" onClick={()=>setExpanded(v=>!v)}>{expanded()?'SHOW LESS':'SHOW ALL '+props.edge.evidence.length+' RECORDS'}</button></Show>
  </article>;
}
export interface GraphPaneProps {
  overview:Overview|null;market:MarketOverview|null;hazards:HazardOverview|null;space:MarketSourceResult<SpaceWeather>|null;
  countryWeather:MarketSourceResult<CountryWeather>|null;selectedCountry:string|null;nowMs:number;usingReplay:boolean;onLocateCountry:(cc:string)=>void;
}
export function IntelligenceGraphPane(props:GraphPaneProps){
  const countries=createMemo(()=>[...new Map(getCountryFeatures().filter(c=>c.cc).map(c=>[c.cc!,{cc:c.cc!,name:c.name}] as const)).values()].sort((a,b)=>a.name.localeCompare(b.name)));
  const [trade,{refetch}]=createResource(loadTrade);
  const [filter,setFilter]=createSignal<GraphFilter>('all');
  const [picked,setPicked]=createSignal('');
  const [limit,setLimit]=createSignal(10);
  const minute=createMemo(()=>Math.floor(props.nowMs/60000));
  const timeline=createMemo(()=>buildGlobalTimeline({overview:props.usingReplay?null:props.overview,market:props.market,hazards:props.hazards,space:props.space,countryWeather:props.countryWeather,weatherCountry:props.selectedCountry}));
  const graph=createMemo(()=>{
    minute();
    const snapshot=props.market?.snapshot.status==='ok'?props.market.snapshot.data:null;
    const healthy=new Set(Object.entries(snapshot?.sources??{}).filter(([,entry])=>entry.status==='ok').map(([id])=>id));
    return buildIntelligenceGraph({countries:countries(),news:snapshot?.news??[],healthyNews:healthy,events:timeline().events,trade:trade()?.data??null,now:untrack(()=>props.nowMs)});
  });
  const focus=()=>props.selectedCountry??'';
  const neighbors=createMemo(()=>graphNeighbors(graph(),focus(),filter()));
  const radial=createMemo(()=>radialGraph(neighbors(),10));
  const selected=()=>neighbors().find(n=>n.node.id===picked())??neighbors()[0]??null;
  const choose=(id:string)=>setPicked(id);
  const setCountry=(cc:string)=>{if(cc){setPicked('');setLimit(10);props.onLocateCountry(cc);}};
  const tradeReports=()=>trade()?.data?.reports.filter(r=>r.reporter===focus())??[];
  return <div class="tab-pane graph-pane">
    <div class="pane-label-row"><span class="section-label">INTELLIGENCE GRAPH</span><span class="mini-chip tone-cyan">EVIDENCE LINKS</span></div>
    <p class="pane-note">Country-centred network of observed reporting, shared records and selected UN Comtrade declarations. Links do not establish alliances, causation, attacker attribution or geopolitical risk.</p>
    <Show when={props.usingReplay}><div class="inline-warn">REPLAY · GRAPH USES LATEST NON-CYBER FEEDS ONLY; TRADE IS ANNUAL.</div></Show>
    <label class="graph-control">FOCUS COUNTRY<select aria-label="Graph focus country" value={focus()} onChange={e=>setCountry(e.currentTarget.value)}>
      <option value="" disabled>SELECT COUNTRY</option><For each={countries()}>{c=><option value={c.cc}>{c.name} ({c.cc})</option>}</For>
    </select></label>
    <div class="graph-filter" role="group" aria-label="Relationship filters">
      <For each={['all',...GRAPH_KINDS] as GraphFilter[]}>{kind=><button type="button" class="mini-button" aria-pressed={filter()===kind} classList={{'graph-filter-active':filter()===kind}} onClick={()=>{setFilter(kind);setPicked('');setLimit(10);}}>{kind==='all'?'ALL':kind==='mention'?'MENTIONS':kind==='publisher'?'SOURCES':kind==='shared'?'SHARED RECORDS':'TRADE'}</button>}</For>
    </div>
    <div class="graph-legend"><For each={GRAPH_KINDS}>{kind=><span class={'graph-key graph-kind-'+kind}>{GRAPH_LABELS[kind]}</span>}</For></div>
    <Show when={focus()} fallback={<div class="empty-block compact"><div class="empty-title">SELECT A COUNTRY</div><div class="empty-note">Choose a country above or on the map.</div></div>}>
      <div class="graph-status">{neighbors().length} CONNECTED NODES · {neighbors().reduce((sum,n)=>sum+n.edges.length,0)} RELATIONSHIPS · {graph().windowDays}D OBSERVATION WINDOW</div>
      <Show when={neighbors().length>0} fallback={<div class="empty-inline">NO MATCHING RELATIONSHIPS IN AVAILABLE DATA</div>}>
        <svg class="graph-svg" viewBox="0 0 360 296" role="group" aria-label="Country relationship network; select a connected node to inspect evidence">
          <circle cx="180" cy="148" r="105" class="graph-orbit" fill="none"/>
          <For each={radial()}>{p=><line x1="180" y1="148" x2={p.x} y2={p.y} class={'graph-link '+(p.neighbor.edges.length===1?'graph-link-'+p.neighbor.edges[0].kind:'graph-link-mixed')} classList={{'graph-link-selected':selected()?.node.id===p.neighbor.node.id}}/>}</For>
          <circle cx="180" cy="148" r="25" class="graph-centre"/><text x="180" y="148" dominant-baseline="central" text-anchor="middle" class="graph-centre-label">{focus()}</text>
          <For each={radial()}>{p=><g role="button" tabindex="0" aria-label={'Inspect '+p.neighbor.node.label+' relationships'} aria-pressed={selected()?.node.id===p.neighbor.node.id} class="graph-svg-node" classList={{'graph-svg-selected':selected()?.node.id===p.neighbor.node.id}} onClick={()=>choose(p.neighbor.node.id)} onKeyDown={e=>{if(e.key==='Enter'||e.key===' '){e.preventDefault();choose(p.neighbor.node.id);}}}>
            <Show when={p.neighbor.node.kind==='country'} fallback={<rect x={p.x-12} y={p.y-10} width="24" height="20" rx="3" class="graph-source-node"/>}><circle cx={p.x} cy={p.y} r="13" class="graph-country-node"/></Show>
            <text x={p.x} y={p.y} dominant-baseline="central" text-anchor="middle">{p.neighbor.node.cc??'SRC'}</text>
            <text x={p.x} y={p.y+23} text-anchor="middle" class="graph-node-label">{short(p.neighbor.node.label)}</text>
          </g>}</For>
        </svg>
        <Show when={neighbors().length>10}><p class="pane-note">Diagram shows first 10 connections; all are discoverable in the list below.</p></Show>
        <div class="graph-neighbor-list" role="group" aria-label="Connected nodes">
          <For each={neighbors().slice(0,limit())}>{n=><button type="button" aria-pressed={selected()?.node.id===n.node.id} classList={{'graph-neighbor-active':selected()?.node.id===n.node.id}} onClick={()=>choose(n.node.id)}>
            <span>{n.node.label}</span><small>{n.edges.length} LINK{n.edges.length===1?'':'S'}</small>
          </button>}</For>
          <Show when={limit()<neighbors().length}><button type="button" class="mini-button" onClick={()=>setLimit(n=>n+10)}>SHOW MORE CONNECTIONS</button></Show>
        </div>
        <Show when={selected()}>{n=><div class="graph-detail">
          <div class="pane-label-row"><span class="section-label">{n().node.label.toUpperCase()} · EVIDENCE</span>
            <Show when={n().node.cc}><button class="mini-button" type="button" onClick={()=>setCountry(n().node.cc!)}>FOCUS</button></Show>
          </div>
          <For each={n().edges}>{edge=><EdgeEvidence edge={edge}/>}</For>
        </div>}</Show>
      </Show>
    </Show>
    <section class="graph-coverage">
      <div class="pane-label-row"><span class="section-label">SOURCE COVERAGE</span><button class="mini-button" type="button" disabled={trade.loading} onClick={()=>void refetch()}>REFRESH TRADE</button></div>
      <p class="pane-note">News: dated headline matches from successful snapshot feeds only. {graph().ignoredNews} unavailable, undated, out-of-window or invalid rows excluded. Source nodes identify publishers or observing organisations, not actors mentioned in an event.</p>
      <Show when={timeline().issues.length}><p class="pane-note">UNAVAILABLE TIMELINE FEEDS: {timeline().issues.join(', ')}</p></Show>
      <Show when={trade()?.data} fallback={<div class="empty-inline">{trade.loading?'LOADING TRADE DATA':trade()?.error??'TRADE SNAPSHOT UNAVAILABLE'}</div>}>{data=><>
        <p class="pane-note">UN COMTRADE · {data().year} · {data().countries.length} SELECTED COUNTRIES · {data().reports.filter(r=>r.status==='ok').length}/{data().reports.length} SUCCESSFUL REPORTER/FLOW FETCHES · {utc(data().updated_at)}</p>
        <Show when={tradeReports().length} fallback={<p class="pane-note">No reporter coverage for selected country; it may appear as a partner only.</p>}>
          <For each={tradeReports()}>{r=><p class="pane-note">{r.flow==='M'?'IMPORTS':'EXPORTS'} · {r.status.toUpperCase()} · {r.partners.length} PARTNER ROWS{r.error?' · '+r.error:''}</p>}</For>
        </Show>
      </>}</Show>
      <p class="pane-note">Trade uses only the declared values for a fixed reporter/partner sample and year; no ranking of all partners, missing-value estimates, mirror summation, or vulnerability index. <a href={TRADE_DOCS} target="_blank" rel="noopener noreferrer">SOURCE METHODOLOGY</a></p>
    </section>
  </div>;
}
