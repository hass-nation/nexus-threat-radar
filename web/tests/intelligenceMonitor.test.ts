import {describe,it,expect} from 'vitest';
import {DEFAULT_MONITOR_DRAFT,MAX_LOG,acknowledgeMonitor,emptyMonitor,evaluateMonitor,monitorBrief,monitorKey,monitorUrl,parseMonitor,removeRule,saveRule,toggleRule,validateDraft,type MonitorInput,type MonitorState,type Observation,type RuleDraft} from '../src/lib/intelligenceMonitor';
import type {CountryArchive,ArchiveDay} from '../src/lib/countryArchive';
const NOW=Date.UTC(2026,11,24,12),HOUR=3600000,DAY=24*HOUR;
const health={news:'ok',outage:'ok',quake:'ok',gdacs:'ok',eonet:'ok'} as const;
const observation=(source:Observation['source']='news',id='one',country='CN',time=NOW-HOUR):Observation=>({source,key:monitorKey(id),country,time,title:'Observed record '+id,publisher:source,url:'https://example.com/'+id,basis:'Explicit association'});
const input=(observations:Observation[]=[],overrides:Partial<MonitorInput>={}):MonitorInput=>({now:NOW,watchlist:['CN'],observations,health,archive:null,paused:false,...overrides});
const state=(mode:RuleDraft['mode']='observation',overrides:Partial<RuleDraft>={}):MonitorState=>saveRule(emptyMonitor(),{...DEFAULT_MONITOR_DRAFT,name:'Test monitor',mode,...overrides},'rule-1');
const evaluation=(s:MonitorState,observations:Observation[],overrides:Partial<MonitorInput>={})=>evaluateMonitor(s,input(observations,overrides));
describe('local rule state and deduplication',()=>{
  it('validates source thresholds and rejects malformed storage/unsafe links',()=>{
    expect(validateDraft({...DEFAULT_MONITOR_DRAFT,name:'A',sources:['news'],minFeeds:2})).not.toBeNull();
    expect(validateDraft({...DEFAULT_MONITOR_DRAFT,name:'A',mode:'coverage-anomaly',zThreshold:NaN})).not.toBeNull();
    expect(parseMonitor('{broken')).toEqual(emptyMonitor());
    expect(monitorUrl('javascript:alert(1)')).toBeNull();
    expect(monitorUrl('https://user:password@example.com/')).toBeNull();
    expect(parseMonitor(JSON.stringify({schema_version:1,rules:[{...DEFAULT_MONITOR_DRAFT,id:'a',revision:1,name:'',scope:'CN'}]})).rules).toHaveLength(0);
  });
  it('deduplicates within a scan and after reloading the local ledger',()=>{
    const row=observation(),first=evaluation(state(),[row,row]);
    expect(first.newCount).toBe(1);
    const ack=acknowledgeMonitor(first.state,first.state.entries[0].id);
    const reloaded=parseMonitor(JSON.stringify(ack)),again=evaluation(reloaded,[row],{now:NOW+HOUR});
    expect(again.newCount).toBe(0);
    expect(again.state.entries[0].acknowledged).toBe(true);
    expect(again.state.entries[0].firstSeen).toBe(NOW);
  });
  it('limits observation rules to tracked countries, sources and trailing time',()=>{
    const s=state('observation',{scope:'watchlist',sources:['news'],hours:6});
    const first=evaluation(s,[observation(),observation('news','gb','GB'),observation('quake','q'),observation('news','old','CN',NOW-7*HOUR),observation('news','future','CN',NOW+1000)]);
    expect(first.state.entries).toHaveLength(1);expect(first.state.entries[0].country).toBe('CN');
    expect(evaluation(s,[observation()],{watchlist:[]}).waiting).toBe(1);
  });
  it('does not evaluate disabled or replay/synthetic-paused rules',()=>{
    const s=state();
    expect(evaluation(s,[observation()],{paused:true}).state).toBe(s);
    expect(evaluation(toggleRule(s,'rule-1'),[observation()]).newCount).toBe(0);
    expect(removeRule(s,'rule-1').rules).toHaveLength(0);
  });
  it('retains prior rule revisions and creates a new dedup namespace on editing',()=>{
    const s=evaluation(state(),[observation()]).state;
    const next=saveRule(s,{...s.rules[0],name:'Revised monitor'},'rule-1');
    expect(next.rules[0].revision).toBe(2);
    const result=evaluation(next,[observation()]);
    expect(result.newCount).toBe(1);expect(result.state.entries.map(e=>e.revision).sort()).toEqual([1,2]);
  });
  it('keeps recent dedup keys when bounded history is evicted or explicitly cleared',()=>{
    const rows=Array.from({length:MAX_LOG+10},(_,i)=>observation('news','id'+i));
    const first=evaluation(state(),rows);
    expect(first.state.entries).toHaveLength(MAX_LOG);
    const cleared={...first.state,entries:[]};
    expect(evaluation(cleared,rows).newCount).toBe(0);
    const old=evaluation(first.state,[],{now:NOW+31*DAY});
    expect(old.state.entries).toHaveLength(0);expect(Object.keys(old.state.seen)).toHaveLength(0);
  });
});
describe('cross-source episode state',()=>{
  const s=state('cooccurrence',{sources:['news','quake'],minFeeds:2});
  const news=observation(),quake=observation('quake','earthquake');
  it('requires distinct types and preserves evidence for each',()=>{
    expect(evaluation(s,[news,observation('news','other')]).newCount).toBe(0);
    const first=evaluation(s,[news,quake]);
    expect(first.newCount).toBe(1);expect(first.state.entries[0].sourceCount).toBe(2);
    expect(first.state.entries[0].evidence.map(e=>e.source).sort()).toEqual(['news','quake']);
    expect(evaluation(first.state,[news,quake],{now:NOW+1000}).newCount).toBe(0);
  });
  it('updates one episode, does not clear on missing sources and re-arms only with new evidence',()=>{
    const first=evaluation(s,[news,quake]).state;
    const updated=evaluation(first,[news,quake,observation('news','new')],{now:NOW+1000});
    expect(updated.newCount).toBe(0);expect(updated.state.entries[0].lastChanged).toBe(NOW+1000);
    const partial=evaluation(updated.state,[news],{now:NOW+2000,health:{...health,quake:'unavailable'}});
    expect(Object.keys(partial.state.episodes)).toHaveLength(1);expect(partial.waiting).toBe(1);
    const cleared=evaluation(partial.state,[news],{now:NOW+3000});
    expect(Object.keys(cleared.state.episodes)).toHaveLength(0);
    const repeat=evaluation(cleared.state,[news,quake],{now:NOW+4000});
    expect(repeat.newCount).toBe(0);
    const fresh=evaluation(repeat.state,[news,quake,observation('quake','brandnew')],{now:NOW+5000});
    expect(fresh.newCount).toBe(1);
  });
  it('excludes unavailable source rows even if their old payload remains loaded',()=>{
    const result=evaluation(s,[news,quake],{health:{...health,quake:'unavailable'}});
    expect(result.newCount).toBe(0);expect(result.waiting).toBe(1);
  });
});
describe('archive anomalies and brief',()=>{
  const at=(d:number)=>Date.UTC(2026,11,d,10);
  const day=(d:number,n:number,sources=['bbc','guardian']):ArchiveDay=>({date:'2026-12-'+String(d).padStart(2,'0'),local:{},world:{captured_at:at(d),sources,items:Array.from({length:n},(_,i)=>({title:'Headline '+i,source:'BBC',source_id:'bbc',url:'https://example.com/'+d+'/'+i,published_at:at(d),countries:['CN']}))}});
  const archive=(days:ArchiveDay[]):CountryArchive=>({schema_version:1,updated_at:NOW,days});
  it('requires seven earlier comparable days and emits one evidenced alert per date',()=>{
    const rule=state('coverage-anomaly',{scope:'CN'});
    const sparse=archive([day(20,2),day(24,10)]);
    expect(evaluation(rule,[],{archive:sparse}).waiting).toBe(1);
    const full=archive([...[0,1,1,2,2,3,4].map((n,i)=>day(16+i,n)),day(23,100,['bbc']),day(24,10)]);
    const first=evaluation(rule,[],{archive:full});
    expect(first.newCount).toBe(1);expect(first.state.entries[0].summary).toContain('modified z 5.40');
    expect(first.state.entries[0].evidence.some(e=>e.source==='archive')).toBe(true);
    expect(evaluation(first.state,[],{archive:full,now:NOW+1000}).newCount).toBe(0);
    expect(evaluation(rule,[],{archive:full,now:NOW+3*DAY}).waiting).toBe(1);
    expect(monitorBrief(first.state.entries)).toContain('not an assessed threat level');
    expect(monitorBrief(first.state.entries)).toContain('https://github.com/hass-nation/nexus-threat-radar/blob/main/web/data/country-history.json');
  });
  it('does not score zero median dispersion',()=>{
    const full=archive([...Array.from({length:7},(_,i)=>day(16+i,2)),day(24,20)]);
    const result=evaluation(state('coverage-anomaly'),[],{archive:full});
    expect(result.newCount).toBe(0);expect(result.waiting).toBe(1);
  });
});
