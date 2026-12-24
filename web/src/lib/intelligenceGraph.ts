// Evidence graph over loaded source rows, not a causal or geopolitical inference engine.
import type { SituationEvent } from './situation';
import type { SnapshotNewsItem } from './marketLive';

export type GraphKind='mention'|'publisher'|'shared'|'trade';
export type GraphFilter='all'|GraphKind;
export const GRAPH_KINDS:GraphKind[]=['mention','publisher','shared','trade'];
export const GRAPH_LABELS:Record<GraphKind,string>={mention:'HEADLINE CO-MENTION',publisher:'REPORTING SOURCE',shared:'SHARED LOCATION RECORD',trade:'REPORTED GOODS TRADE'};
export const GRAPH_WINDOW_DAYS=7;
const CC=/^[A-Z]{2}$/;
const ID=/^[a-z0-9_-]{1,40}$/;
const DAY=86400000;
const rec=(v:unknown):Record<string,unknown>=>v!==null&&typeof v==='object'&&!Array.isArray(v)?v as Record<string,unknown>:{};
const txt=(v:unknown,max=1000)=>typeof v==='string'?v.trim().slice(0,max):'';
const finite=(v:unknown):v is number=>typeof v==='number'&&Number.isFinite(v);
const positive=(v:unknown):v is number=>finite(v)&&v>0&&v<8.64e15;
const money=(v:unknown):v is number=>finite(v)&&v>=0;
function safeUrl(v:unknown):string|null {
  if(typeof v!=='string')return null;
  try{const u=new URL(v);return ['https:','http:'].includes(u.protocol)&&u.hostname&&!u.username&&!u.password?u.href:null;}catch{return null;}
}
export interface TradePartner { cc:string;usd:number;share_pct:number|null }
export interface TradeReport {reporter:string;flow:'M'|'X';status:'ok'|'error';fetched_at:number|null;checked_at:number;world_usd:number|null;partners:TradePartner[];error:string|null;source_url:string|null}
export interface TradeSnapshot {year:number;updated_at:number;countries:string[];reports:TradeReport[]}
export function normalizeTradeSnapshot(raw:unknown):TradeSnapshot|null {
  const r=rec(raw);
  if(r.schema_version!==1||!finite(r.year)||!Number.isInteger(r.year)||r.year<1988||r.year>2100||!positive(r.updated_at)||!Array.isArray(r.countries)||!Array.isArray(r.reports))return null;
  const countries=[...new Set(r.countries.filter((cc):cc is string=>typeof cc==='string'&&CC.test(cc)))].sort();
  if(!countries.length)return null;
  const reports=new Map<string,TradeReport>();
  for(const entry of r.reports){
    const row=rec(entry),reporter=txt(row.reporter,2),flow=row.flow,status=row.status;
    if(!countries.includes(reporter)||(flow!=='M'&&flow!=='X')||(status!=='ok'&&status!=='error')||!positive(row.checked_at)||row.checked_at>r.updated_at||!Array.isArray(row.partners))continue;
    const fetched=positive(row.fetched_at)&&row.fetched_at<=row.checked_at?row.fetched_at:null;
    if(status==='ok'&&fetched===null)continue;
    const world=fetched!==null&&money(row.world_usd)?row.world_usd:null;
    const partners=new Map<string,TradePartner>();const ambiguous=new Set<string>();
    if(fetched!==null)for(const rawP of row.partners){
      const p=rec(rawP),cc=txt(p.cc,2);
      if(cc===reporter||!countries.includes(cc)||!money(p.usd))continue;
      const old=partners.get(cc);
      if(old&&old.usd!==p.usd){ambiguous.add(cc);continue;}
      partners.set(cc,{cc,usd:p.usd,share_pct:world!==null&&world>0&&p.usd<=world?100*p.usd/world:null});
    }
    for(const cc of ambiguous)partners.delete(cc);
    const candidate:TradeReport={reporter,flow,status,fetched_at:fetched,checked_at:row.checked_at,world_usd:world,partners:[...partners.values()].sort((a,b)=>b.usd-a.usd||a.cc.localeCompare(b.cc)),error:txt(row.error,240)||null,source_url:safeUrl(row.source_url)};
    const key=reporter+':'+flow;const old=reports.get(key);
    if(!old||candidate.checked_at>old.checked_at)reports.set(key,candidate);
  }
  return {year:r.year,updated_at:r.updated_at,countries,reports:[...reports.values()]};
}
export interface CountryName {cc:string;name:string}
const aliases:Record<string,string[]>={CN:['China'],US:['United States'],GB:['United Kingdom','Great Britain'],CZ:['Czechia'],RU:['Russian Federation'],TR:['Türkiye'],GE:['Republic of Georgia'],CD:['DR Congo'],KR:['Republic of Korea'],KP:['North Korea'],VN:['Viet Nam']};
const ambiguousNames=new Set(['georgia','jordan','chad','turkey','congo','guinea','oman','mali','niger']);
export function normalizeName(value:string):string {return value.normalize('NFKD').replace(/\p{M}/gu,'').toLowerCase().replace(/[^\p{L}\p{N}]+/gu,' ').trim();}
export function buildMatchers(countries:readonly CountryName[]):{cc:string;phrase:string}[] {
  const matches=new Map<string,{cc:string;phrase:string}>();
  for(const c of countries){
    if(!CC.test(c.cc))continue;
    for(const name of [c.name,...(aliases[c.cc]??[])]){
      const phrase=normalizeName(name);
      if(phrase.length<4||ambiguousNames.has(phrase))continue;
      matches.set(c.cc+':'+phrase,{cc:c.cc,phrase});
    }
  }
  return [...matches.values()].sort((a,b)=>b.phrase.length-a.phrase.length||a.phrase.localeCompare(b.phrase)||a.cc.localeCompare(b.cc));
}
export function mentionedCountries(title:string,matchers:ReturnType<typeof buildMatchers>):string[] {
  const words=' '+normalizeName(title)+' ';const occupied:[number,number][]=[];const codes=new Set<string>();
  for(const m of matchers){
    const phrase=' '+m.phrase+' ';let at=words.indexOf(phrase);
    while(at>=0){
      const start=at+1,end=start+m.phrase.length;
      if(!occupied.some(([a,b])=>start<b&&end>a)){occupied.push([start,end]);codes.add(m.cc);}
      at=words.indexOf(phrase,at+phrase.length-1);
    }
  }
  return [...codes].sort();
}
export interface GraphNode {id:string;label:string;kind:'country'|'source';cc?:string}
export interface GraphEvidence {id:string;title:string;source:string;time:number|null;url:string|null;basis:string}
export interface GraphEdge {id:string;from:string;to:string;kind:GraphKind;count:number;evidence:GraphEvidence[];trade?:TradePartner&{reporter:string;flow:'M'|'X';year:number;world_usd:number|null;status:'ok'|'error';fetched_at:number|null}}
export interface IntelligenceGraph {nodes:Map<string,GraphNode>;edges:GraphEdge[];ignoredNews:number;windowDays:number}
export interface GraphInput {countries:readonly CountryName[];news:readonly SnapshotNewsItem[];healthyNews:ReadonlySet<string>;events:readonly SituationEvent[];trade:TradeSnapshot|null;now:number}
const cid=(cc:string)=>'country:'+cc;
const agency:Record<string,string>={quake:'USGS',gdacs:'GDACS',eonet:'NASA EONET',outage:'IODA'};
export function buildIntelligenceGraph(input:GraphInput):IntelligenceGraph {
  const nodes=new Map<string,GraphNode>(),edges=new Map<string,GraphEdge>(),seen=new Map<string,Set<string>>();
  const matchers=buildMatchers(input.countries),known=new Set(input.countries.map(c=>c.cc));
  for(const c of input.countries)if(CC.test(c.cc))nodes.set(cid(c.cc),{id:cid(c.cc),label:c.name,kind:'country',cc:c.cc});
  function addSource(id:string,label:string){const key='source:'+id;if(!nodes.has(key))nodes.set(key,{id:key,label,kind:'source'});return key;}
  function evidenceEdge(kind:GraphKind,from:string,to:string,e:GraphEvidence){
    if(from===to||!nodes.has(from)||!nodes.has(to))return;
    if(kind==='mention'||kind==='shared'){if(from>to)[from,to]=[to,from];}
    const id=kind+'|'+from+'|'+to;
    let row=edges.get(id);if(!row){row={id,from,to,kind,count:0,evidence:[]};edges.set(id,row);seen.set(id,new Set());}
    const unique=seen.get(id)!;if(unique.has(e.id))return;unique.add(e.id);row.count++;
    row.evidence.push(e);
  }
  const recent=(time:unknown):time is number=>positive(time)&&positive(input.now)&&time<=input.now&&time>=input.now-GRAPH_WINDOW_DAYS*DAY;
  let ignoredNews=0;
  for(const item of input.news){
    if(!ID.test(item.source_id)||!input.healthyNews.has(item.source_id)||!recent(item.published_at)||!item.title||!item.id){ignoredNews++;continue;}
    const codes=mentionedCountries(item.title,matchers).filter(cc=>known.has(cc));
    if(!codes.length)continue;
    const id='news:'+ (safeUrl(item.url)??item.source_id+':'+item.id),source=addSource('news-'+item.source_id,item.source||item.source_id);
    const e:GraphEvidence={id,title:item.title,source:item.source,time:item.published_at,url:safeUrl(item.url),basis:'Literal country name in headline; not geographic verification'};
    for(const cc of codes)evidenceEdge('publisher',cid(cc),source,e);
    for(let i=0;i<codes.length;i++)for(let j=i+1;j<codes.length;j++)evidenceEdge('mention',cid(codes[i]),cid(codes[j]),e);
  }
  for(const event of input.events){
    const org=agency[event.source];if(!org||!event.id||!recent(event.time))continue;
    const codes=[...new Set((event.associations??[]).filter(a=>known.has(a.cc)&&
      (event.source==='outage'?a.basis==='source-location-code':a.basis==='map-point')).map(a=>a.cc))].sort();
    if(!codes.length)continue;
    const source=addSource('agency-'+event.source,org),e:GraphEvidence={id:event.source+':'+event.id,title:event.title,source:org,time:event.time,url:safeUrl(event.url),basis:event.source==='outage'?'Source location code':'Mapped observation coordinates'};
    for(const cc of codes)evidenceEdge('publisher',cid(cc),source,e);
    // Multi-location links require the SAME source record, never nearby events.
    if(event.source==='outage')for(let i=0;i<codes.length;i++)for(let j=i+1;j<codes.length;j++)evidenceEdge('shared',cid(codes[i]),cid(codes[j]),e);
  }
  if(input.trade)for(const report of input.trade.reports){
    if(report.fetched_at===null||!known.has(report.reporter))continue;
    for(const partner of report.partners){
      if(!known.has(partner.cc)||partner.cc===report.reporter)continue;
      const from=cid(report.reporter),to=cid(partner.cc),id='trade|'+from+'|'+to+'|'+report.flow;
      edges.set(id,{id,from,to,kind:'trade',count:1,evidence:[{id,title:report.reporter+(report.flow==='M'?' reported imports from ':' reported exports to ')+partner.cc,source:'UN Comtrade',time:report.fetched_at,url:report.source_url,basis:'Annual HS TOTAL reporter declaration, USD; capture time is not trade date'}],trade:{...partner,reporter:report.reporter,flow:report.flow,year:input.trade.year,world_usd:report.world_usd,status:report.status,fetched_at:report.fetched_at}});
    }
  }
  for(const row of edges.values())row.evidence.sort((a,b)=>(b.time??0)-(a.time??0)||a.id.localeCompare(b.id));
  return {nodes,edges:[...edges.values()].sort((a,b)=>a.id.localeCompare(b.id)),ignoredNews,windowDays:GRAPH_WINDOW_DAYS};
}
export interface GraphNeighbor {node:GraphNode;edges:GraphEdge[];observations:number;maxTrade:number}
export function graphNeighbors(graph:IntelligenceGraph,cc:string,filter:GraphFilter='all'):GraphNeighbor[] {
  const centre=cid(cc),groups=new Map<string,GraphNeighbor>();
  for(const edge of graph.edges){
    if(filter!=='all'&&edge.kind!==filter)continue;
    const other=edge.from===centre?edge.to:edge.to===centre?edge.from:null;
    if(!other)continue;const node=graph.nodes.get(other);if(!node)continue;
    let group=groups.get(other);if(!group){group={node,edges:[],observations:0,maxTrade:0};groups.set(other,group);}
    group.edges.push(edge);if(edge.kind==='trade')group.maxTrade=Math.max(group.maxTrade,edge.trade?.usd??0);else group.observations+=edge.count;
  }
  return [...groups.values()].sort((a,b)=>filter==='trade'?b.maxTrade-a.maxTrade||a.node.label.localeCompare(b.node.label):b.observations-a.observations||b.edges.length-a.edges.length||a.node.label.localeCompare(b.node.label));
}
/** Deterministic radial positions; cap only visualization, not underlying relationship list. */
export function radialGraph(neighbors:readonly GraphNeighbor[],limit=10):{neighbor:GraphNeighbor;x:number;y:number}[] {
  const shown=neighbors.slice(0,Math.max(0,Math.min(12,Math.floor(limit))));
  return shown.map((neighbor,i)=>{const angle=-Math.PI/2+2*Math.PI*i/shown.length;return {neighbor,x:180+130*Math.cos(angle),y:148+105*Math.sin(angle)};});
}
