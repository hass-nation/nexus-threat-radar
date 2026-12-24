// Browser-local intelligence monitoring: evidence observations, not forecasts or threat ratings.
import {countryWorldGroups,mentionAnomaly,type CountryArchive} from './countryArchive';
export const MONITOR_KEY='nexus.intelligenceMonitor.v1';
export const MONITOR_SOURCES=['news','outage','quake','gdacs','eonet'] as const;
export type MonitorSource=typeof MONITOR_SOURCES[number];
export const MONITOR_LABELS:Record<MonitorSource,string>={news:'World headlines',outage:'IODA outages',quake:'USGS earthquakes',gdacs:'GDACS alerts',eonet:'NASA EONET'};
export type RuleMode='observation'|'cooccurrence'|'coverage-anomaly';
export type Priority='routine'|'watch'|'high';
export type FeedHealth='ok'|'partial'|'unavailable';
export const MAX_RULES=24,MAX_LOG=250,MAX_SEEN=3000,MAX_EVIDENCE=8,RETENTION_DAYS=30;
const DAY=86400000,HOUR=3600000,CC=/^[A-Z]{2}$/,RID=/^[a-zA-Z0-9_-]{1,60}$/;
const modes:RuleMode[]=['observation','cooccurrence','coverage-anomaly'];
const priorities:Priority[]=['routine','watch','high'];
const windows=[6,24,72] as const;
export interface MonitorRule {id:string;revision:number;name:string;scope:string;mode:RuleMode;enabled:boolean;sources:MonitorSource[];hours:number;minFeeds:number;zThreshold:number;priority:Priority}
export type RuleDraft=Omit<MonitorRule,'id'|'revision'>;
export const DEFAULT_MONITOR_DRAFT:RuleDraft={name:'',scope:'watchlist',mode:'cooccurrence',enabled:true,sources:[...MONITOR_SOURCES],hours:24,minFeeds:2,zThreshold:3.5,priority:'watch'};
export interface MonitorEvidence {key:string;source:MonitorSource|'archive';title:string;publisher:string;time:number|null;url:string|null;basis:string}
export interface Observation extends MonitorEvidence {source:MonitorSource;time:number;country:string}
export interface MonitorEntry {id:string;ruleId:string;revision:number;ruleName:string;mode:RuleMode;country:string;priority:Priority;firstSeen:number;lastChanged:number;acknowledged:boolean;summary:string;evidence:MonitorEvidence[];sourceCount:number}
export interface MonitorState {schema_version:1;rules:MonitorRule[];entries:MonitorEntry[];seen:Record<string,number>;episodes:Record<string,string>}
export interface MonitorInput {now:number;watchlist:readonly string[];observations:readonly Observation[];health:Record<MonitorSource,FeedHealth>;archive:CountryArchive|null;paused:boolean}
export interface MonitorEvaluation {state:MonitorState;newCount:number;waiting:number;activeRules:number}
const record=(v:unknown):Record<string,unknown>=>v&&typeof v==='object'&&!Array.isArray(v)?v as Record<string,unknown>:{};
const number=(v:unknown):v is number=>typeof v==='number'&&Number.isFinite(v);
const stamp=(v:unknown):v is number=>number(v)&&v>0&&v<8.64e15;
const clean=(v:unknown,max=180)=>typeof v==='string'?v.replace(/\s+/g,' ').trim().slice(0,max):'';
export function monitorUrl(value:unknown):string|null {
  if(typeof value!=='string'||value.length>1500)return null;
  try{const u=new URL(value);return ['http:','https:'].includes(u.protocol)&&u.hostname&&!u.username&&!u.password?u.href:null;}catch{return null;}
}
const sourceValid=(v:unknown):v is MonitorSource=>MONITOR_SOURCES.includes(v as MonitorSource);
export function emptyMonitor():MonitorState {return {schema_version:1,rules:[],entries:[],seen:{},episodes:{}};}
export function validateDraft(d:RuleDraft):string|null {
  if(!clean(d.name,60))return 'Enter a rule name.';
  if(!CC.test(d.scope)&&d.scope!=='watchlist')return 'Choose a country or watchlist.';
  if(!modes.includes(d.mode)||!priorities.includes(d.priority))return 'Invalid rule mode or priority.';
  if(d.mode!=='coverage-anomaly'){
    if(!d.sources.length||d.sources.some(s=>!sourceValid(s))||new Set(d.sources).size!==d.sources.length)return 'Choose at least one valid source.';
    if(!windows.includes(d.hours as 6|24|72))return 'Choose 6, 24 or 72 hours.';
    if(d.mode==='cooccurrence'&&(!Number.isInteger(d.minFeeds)||d.minFeeds<2||d.minFeeds>d.sources.length))return 'Co-occurrence requires 2 or more selected source types.';
  }else if(!number(d.zThreshold)||d.zThreshold<2||d.zThreshold>10)return 'Choose an anomaly threshold from 2 to 10.';
  return null;
}
function normalizeRule(raw:unknown):MonitorRule|null {
  const r=record(raw),id=clean(r.id,60),revision=r.revision,scope=clean(r.scope,10);
  if(!RID.test(id)||!number(revision)||!Number.isInteger(revision)||revision<1||revision>100000||typeof r.enabled!=='boolean'||!modes.includes(r.mode as RuleMode)||!priorities.includes(r.priority as Priority))return null;
  const draft:RuleDraft={name:clean(r.name,60),scope,mode:r.mode as RuleMode,enabled:r.enabled,sources:Array.isArray(r.sources)?[...new Set(r.sources.filter(sourceValid))]:[],hours:number(r.hours)?r.hours:24,minFeeds:number(r.minFeeds)?r.minFeeds:2,zThreshold:number(r.zThreshold)?r.zThreshold:3.5,priority:r.priority as Priority};
  return validateDraft(draft)?null:{...draft,id,revision};
}
function normalizeEvidence(raw:unknown):MonitorEvidence|null {
  const r=record(raw),key=clean(r.key,100),title=clean(r.title,200),publisher=clean(r.publisher,100),basis=clean(r.basis,140);
  if(!key||!title||!publisher||!basis||(!sourceValid(r.source)&&r.source!=='archive'))return null;
  return {key,title,publisher,basis,source:r.source,time:stamp(r.time)?r.time:null,url:monitorUrl(r.url)};
}
function normalizeEntry(raw:unknown):MonitorEntry|null {
  const r=record(raw),id=clean(r.id,100),ruleId=clean(r.ruleId,60),country=clean(r.country,2),ruleName=clean(r.ruleName,60);
  if(!RID.test(id)||!RID.test(ruleId)||!CC.test(country)||!ruleName||!number(r.revision)||!Number.isInteger(r.revision)||r.revision<1||!modes.includes(r.mode as RuleMode)||!priorities.includes(r.priority as Priority)||!stamp(r.firstSeen)||!stamp(r.lastChanged)||r.lastChanged<r.firstSeen||typeof r.acknowledged!=='boolean'||!number(r.sourceCount)||!Number.isInteger(r.sourceCount)||r.sourceCount<0||r.sourceCount>10)return null;
  const evidence=Array.isArray(r.evidence)?r.evidence.map(normalizeEvidence).filter((e):e is MonitorEvidence=>e!==null).slice(0,MAX_EVIDENCE):[];
  return {id,ruleId,revision:r.revision,ruleName,country,mode:r.mode as RuleMode,priority:r.priority as Priority,firstSeen:r.firstSeen,lastChanged:r.lastChanged,acknowledged:r.acknowledged,summary:clean(r.summary,400),evidence,sourceCount:r.sourceCount};
}
export function parseMonitor(raw:string|null|undefined):MonitorState {
  if(!raw)return emptyMonitor();
  try{
    const r=record(JSON.parse(raw));if(r.schema_version!==1)return emptyMonitor();
    const rules=new Map<string,MonitorRule>(),entries=new Map<string,MonitorEntry>();
    if(Array.isArray(r.rules))for(const row of r.rules){const rule=normalizeRule(row);if(rule&&!rules.has(rule.id)&&rules.size<MAX_RULES)rules.set(rule.id,rule);}
    if(Array.isArray(r.entries))for(const row of r.entries){const e=normalizeEntry(row);if(e&&!entries.has(e.id))entries.set(e.id,e);}
    const seen:Record<string,number>={};for(const [key,value] of Object.entries(record(r.seen)))if(RID.test(key)&&stamp(value))seen[key]=value;
    const episodes:Record<string,string>={};for(const [key,value] of Object.entries(record(r.episodes)))if(/^[a-zA-Z0-9_-]{1,100}$/.test(key)&&typeof value==='string'&&RID.test(value))episodes[key]=value;
    return {schema_version:1,rules:[...rules.values()],entries:[...entries.values()].sort((a,b)=>b.firstSeen-a.firstSeen||a.id.localeCompare(b.id)).slice(0,MAX_LOG),seen:Object.fromEntries(Object.entries(seen).sort((a,b)=>b[1]-a[1]).slice(0,MAX_SEEN)),episodes:Object.fromEntries(Object.entries(episodes).slice(0,MAX_RULES*24))};
  }catch{return emptyMonitor();}
}
export function readMonitor(storage:Pick<Storage,'getItem'>|null):MonitorState{try{return parseMonitor(storage?.getItem(MONITOR_KEY));}catch{return emptyMonitor();}}
export function persistMonitor(storage:Pick<Storage,'setItem'>|null,state:MonitorState):boolean{try{if(!storage)return false;storage.setItem(MONITOR_KEY,JSON.stringify(state));return true;}catch{return false;}}
/** Compact stable key for local deduplication; not a cryptographic signature. */
export function monitorKey(value:string):string{
  let h=14695981039346656037n;for(const c of value){h^=BigInt(c.codePointAt(0)!);h=BigInt.asUintN(64,h*1099511628211n);}
  return 'a'+h.toString(16).padStart(16,'0');
}
export function saveRule(state:MonitorState,draft:RuleDraft,id:string):MonitorState {
  if(validateDraft(draft)||!RID.test(id))return state;
  const old=state.rules.find(r=>r.id===id);
  if(!old&&state.rules.length>=MAX_RULES)return state;
  const next=normalizeRule({...draft,id,revision:old?old.revision+1:1});
  if(!next)return state;
  return {...state,rules:old?state.rules.map(r=>r.id===id?next:r):[...state.rules,next]};
}
export function toggleRule(state:MonitorState,id:string):MonitorState {return {...state,rules:state.rules.map(r=>r.id===id?{...r,enabled:!r.enabled}:r)};}
export function removeRule(state:MonitorState,id:string):MonitorState{return {...state,rules:state.rules.filter(r=>r.id!==id)};}
export function acknowledgeMonitor(state:MonitorState,id?:string):MonitorState{return {...state,entries:state.entries.map(e=>!id||e.id===id?{...e,acknowledged:true}:e)};}
function rulePrefix(rule:MonitorRule,cc:string){return rule.id+'-'+rule.revision+'-'+cc;}
function newest(evidence:MonitorEvidence[]):MonitorEvidence[]{
  return [...evidence].sort((a,b)=>(b.time??0)-(a.time??0)||a.key.localeCompare(b.key));
}
function representative(rows:MonitorEvidence[]):MonitorEvidence[]{
  const sorted=newest(rows),sources=new Set<string>(),picked:MonitorEvidence[]=[];
  for(const row of sorted)if(!sources.has(row.source)){sources.add(row.source);picked.push(row);}
  for(const row of sorted)if(picked.length<MAX_EVIDENCE&&!picked.some(p=>p.key===row.key))picked.push(row);
  return newest(picked.slice(0,MAX_EVIDENCE));
}
function equivalent(a:MonitorEntry,b:MonitorEntry){return a.summary===b.summary&&a.sourceCount===b.sourceCount&&JSON.stringify(a.evidence)===JSON.stringify(b.evidence);}
export function evaluateMonitor(old:MonitorState,input:MonitorInput):MonitorEvaluation {
  const activeRules=old.rules.filter(r=>r.enabled).length;
  if(input.paused||!stamp(input.now))return {state:old,newCount:0,waiting:0,activeRules};
  const now=input.now,cutoff=now-RETENTION_DAYS*DAY;
  const entries=new Map(old.entries.filter(e=>e.firstSeen>=cutoff).map(e=>[e.id,e]));
  const seen:Record<string,number>=Object.fromEntries(Object.entries(old.seen).filter(([,at])=>stamp(at)&&at>=cutoff));
  const episodes={...old.episodes};
  const currentPrefixes=new Set(old.rules.map(r=>r.id+'-'+r.revision+'-'));
  for(const key of Object.keys(episodes))if(![...currentPrefixes].some(p=>key.startsWith(p)))delete episodes[key];
  const byCountry=new Map<string,Map<string,Observation>>();
  for(const row of input.observations){
    if(!CC.test(row.country)||!sourceValid(row.source)||!stamp(row.time)||row.time>now||row.time<now-72*HOUR||input.health[row.source]==='unavailable')continue;
    const evidence=normalizeEvidence(row);if(!evidence)continue;
    const candidate={...evidence,source:row.source,country:row.country,time:row.time};
    let records=byCountry.get(row.country);if(!records){records=new Map();byCountry.set(row.country,records);}
    const key=row.source+':'+evidence.key,previous=records.get(key);
    if(!previous||candidate.time>previous.time)records.set(key,candidate);
  }
  let newCount=0,waiting=0;
  function add(rule:MonitorRule,cc:string,id:string,summary:string,evidence:MonitorEvidence[],sourceCount:number){
    if(seen[id]!==undefined||entries.has(id))return false;
    entries.set(id,{id,ruleId:rule.id,revision:rule.revision,ruleName:rule.name,mode:rule.mode,country:cc,priority:rule.priority,firstSeen:now,lastChanged:now,acknowledged:false,summary,evidence:representative(evidence),sourceCount});
    seen[id]=now;newCount++;return true;
  }
  for(const rule of old.rules){
    if(!rule.enabled)continue;
    const countries=rule.scope==='watchlist'?[...new Set(input.watchlist.filter(cc=>CC.test(cc)))].slice(0,24):[rule.scope];
    if(!countries.length){waiting++;continue;}
    for(const cc of countries){
      const prefix=rulePrefix(rule,cc);
      if(rule.mode==='coverage-anomaly'){
        const archive=input.archive;
        const day=archive?.days.filter(d=>d.world&&d.world.captured_at<=now).at(-1);
        if(!archive||!day?.world||now-day.world.captured_at>48*HOUR){waiting++;continue;}
        const anomaly=mentionAnomaly(archive,day.date,cc);
        if(anomaly.score===null){waiting++;continue;}
        if(Math.abs(anomaly.score)<rule.zThreshold)continue;
        const summary='Observed mention coverage '+(anomaly.score>0?'above':'below')+' baseline on '+day.date+' · modified z '+anomaly.score.toFixed(2)+' · count '+anomaly.current+' · median '+anomaly.baseline+' · MAD '+anomaly.mad+' · '+anomaly.samples+' comparable days';
        const evidence:MonitorEvidence[]=[{key:monitorKey('archive:'+day.date+cc),source:'archive',title:'Country archive capture '+day.date,publisher:'Scheduled country archive',time:day.world.captured_at,url:'https://github.com/hass-nation/nexus-threat-radar/blob/main/web/data/country-history.json',basis:'Same successful world-feed set; sampled mention volume, not threat risk'}];
        for(const group of (countryWorldGroups(day,cc)??[]).slice(0,MAX_EVIDENCE-1)){
          const item=group.items[0];evidence.push({key:monitorKey(item.url),source:'news',title:clean(item.title,200),publisher:clean(item.source,100),time:item.published_at,url:monitorUrl(item.url),basis:'Archived literal country-name match'});
        }
        add(rule,cc,monitorKey(prefix+'|archive|'+day.date),summary,evidence,day.world.sources.length);
        continue;
      }
      const rows=[...(byCountry.get(cc)?.values()??[])].filter(e=>rule.sources.includes(e.source)&&e.time>=now-rule.hours*HOUR);
      const types=[...new Set(rows.map(e=>e.source))];
      const fullyCovered=rule.sources.every(s=>input.health[s]==='ok');
      if(!fullyCovered)waiting++;
      if(rule.mode==='observation'){
        for(const row of rows)add(rule,cc,monitorKey(prefix+'|obs|'+row.source+'|'+row.key),'Recent '+MONITOR_LABELS[row.source]+' observation within '+rule.hours+'h', [row],1);
      }else if(types.length>=rule.minFeeds){
        const summary=types.length+' source types in trailing '+rule.hours+'h ('+types.map(t=>MONITOR_LABELS[t]).sort().join(', ')+') · '+rows.length+' distinct sampled records · co-occurrence is not causation';
        const id=episodes[prefix];
        const episodeKeys=rows.map(row=>monitorKey(prefix+'|episode-evidence|'+row.source+'|'+row.key));
        const hasNewEvidence=episodeKeys.some(key=>seen[key]===undefined);
        if(id){
          for(const key of episodeKeys)if(seen[key]===undefined)seen[key]=now;
          const existing=entries.get(id);
          if(existing){
            const candidate={...existing,summary,sourceCount:types.length,evidence:representative(rows),lastChanged:now};
            if(!equivalent(existing,candidate))entries.set(id,candidate);
          }
          // Keep episode active even if its historical row was evicted from the bounded log.
        }else if(hasNewEvidence){
          const next=monitorKey(prefix+'|episode|'+now+'|'+newest(rows)[0]?.key);
          if(add(rule,cc,next,summary,rows,types.length)){
            episodes[prefix]=next;
            for(const key of episodeKeys)if(seen[key]===undefined)seen[key]=now;
          }
        }
      }else if(fullyCovered){
        // Condition no longer meets its rule in current available sample. Not incident resolution.
        delete episodes[prefix];
      }
    }
  }
  const result:MonitorState={schema_version:1,rules:old.rules,entries:[...entries.values()].sort((a,b)=>b.firstSeen-a.firstSeen||a.id.localeCompare(b.id)).slice(0,MAX_LOG),seen:Object.fromEntries(Object.entries(seen).sort((a,b)=>b[1]-a[1]||a[0].localeCompare(b[0])).slice(0,MAX_SEEN)),episodes};
  return {state:result,newCount,waiting,activeRules};
}
export function monitorBrief(entries:readonly MonitorEntry[]):string {
  const utc=(n:number)=>new Date(n).toISOString();
  const lines=['NEXUS RADAR — LOCAL INTELLIGENCE ALERT BRIEF','User-selected monitoring priority is not an assessed threat level.','Observation times may be publication, record or capture timestamps.',''];
  for(const e of entries){lines.push(e.country+' | '+e.priority.toUpperCase()+' | '+e.ruleName,e.summary,'First observed in browser: '+utc(e.firstSeen),'Last evidence change: '+utc(e.lastChanged),'Acknowledged: '+(e.acknowledged?'yes':'no'));
    for(const ev of e.evidence)lines.push('- '+ev.publisher+' | '+(ev.time===null?'undated':utc(ev.time))+' | '+ev.title+' | '+ev.basis+(ev.url?' | '+ev.url:''));
    lines.push('');
  }
  return lines.join('\n');
}
