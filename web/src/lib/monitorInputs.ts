import {getCountryFeatures} from './countryGeometry';
import {buildMatchers,mentionedCountries} from './intelligenceGraph';
import {buildGlobalTimeline} from './situation';
import type {Overview} from './types';
import type {HazardOverview} from './environment';
import type {MarketOverview,MarketSourceResult} from './marketLive';
import {MONITOR_SOURCES,monitorKey,monitorUrl,type FeedHealth,type MonitorSource,type Observation} from './intelligenceMonitor';
const MIN=60000,HOUR=60*MIN;
const WORLD_FEEDS=['bbc','guardian','aljazeera','un','cnbc','gdelt','un_sanctions'];
const SOURCE_LABELS:Record<string,string>={quake:'USGS',gdacs:'GDACS',eonet:'NASA EONET',outage:'IODA'};
function recent(time:number|null|undefined,now:number,max:number):boolean{return typeof time==='number'&&Number.isFinite(time)&&time>0&&time<=now&&now-time<=max;}
function fetchOk<T>(source:MarketSourceResult<T>|undefined|null,now:number):boolean{return source?.status==='ok'&&source.data!==null&&recent(source.fetched_at,now,15*MIN);}
let matchers:ReturnType<typeof buildMatchers>|null=null;
function getMatchers(){if(!matchers){const countries=[...new Map(getCountryFeatures().filter(c=>c.cc).map(c=>[c.cc!,{cc:c.cc!,name:c.name}] as const)).values()];matchers=buildMatchers(countries);}return matchers;}
export interface SourceInputs {overview:Overview|null;market:MarketOverview|null;hazards:HazardOverview|null;now:number}
export function collectMonitorObservations(input:SourceInputs):{health:Record<MonitorSource,FeedHealth>;observations:Observation[]}{
  const {overview,market,hazards,now}=input;
  const health=Object.fromEntries(MONITOR_SOURCES.map(s=>[s,'unavailable'])) as Record<MonitorSource,FeedHealth>;
  if(fetchOk(market?.usgs,now))health.quake='ok';
  if(fetchOk(hazards?.gdacs,now))health.gdacs='ok';
  if(fetchOk(hazards?.eonet,now))health.eonet='ok';
  if(overview&&(overview.data_state==='live'||overview.data_state==='empty')&&recent(overview.feed.last_fetched_at,now,Math.max(MIN,Math.min(3*HOUR,overview.feed.stale_after_ms||15*MIN))))health.outage='ok';
  const snapshot=market?.snapshot.status==='ok'?market.snapshot.data:null;
  const healthy=new Set(WORLD_FEEDS.filter(id=>{const s=snapshot?.sources[id];return s?.status==='ok'&&recent(s.fetched_at,now,3*HOUR);}));
  if(healthy.size)health.news=healthy.size===WORLD_FEEDS.length?'ok':'partial';
  const observations:Observation[]=[];
  for(const item of snapshot?.news??[]){
    if(!healthy.has(item.source_id)||typeof item.published_at!=='number'||!recent(item.published_at,now,72*HOUR)||!item.id||!item.title)continue;
    const url=monitorUrl(item.url),key=monitorKey('news:'+ (url??item.source_id+':'+item.id));
    for(const country of mentionedCountries(item.title,getMatchers()))observations.push({key,source:'news',country,time:item.published_at,title:item.title,publisher:item.source,url,basis:'Literal country name in world headline; not a verified event location'});
  }
  if([health.quake,health.gdacs,health.eonet,health.outage].some(s=>s==='ok')){
    const timeline=buildGlobalTimeline({overview:health.outage==='ok'?overview:null,market,hazards,space:null});
    for(const event of timeline.events){
      if(!SOURCE_LABELS[event.source]||health[event.source as MonitorSource]!=='ok'||typeof event.time!=='number'||!recent(event.time,now,72*HOUR))continue;
      const source=event.source as MonitorSource;
      for(const association of event.associations??[]){
        if(source==='outage'?association.basis!=='source-location-code':association.basis!=='map-point')continue;
        observations.push({key:monitorKey(source+':'+event.id),source,country:association.cc,time:event.time,title:event.title,publisher:SOURCE_LABELS[source],url:monitorUrl(event.url),basis:association.basis==='map-point'?'Mapped observation coordinates':'Explicit source location code'});
      }
    }
  }
  return {health,observations};
}
