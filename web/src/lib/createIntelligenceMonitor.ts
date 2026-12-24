import {createEffect,createMemo,createSignal,on,onCleanup,onMount,untrack} from 'solid-js';
import {normalizeCountryArchive,type CountryArchive} from './countryArchive';
import {collectMonitorObservations,type SourceInputs} from './monitorInputs';
import {acknowledgeMonitor,evaluateMonitor,MONITOR_KEY,parseMonitor,persistMonitor,readMonitor,removeRule,saveRule,toggleRule,type MonitorState,type RuleDraft,type MonitorEvaluation} from './intelligenceMonitor';
const ARCHIVE_URL=import.meta.env.BASE_URL+'data/country-history.json';
export interface MonitorOptions {
  storage:Storage|null;now:()=>number;watchlist:()=>readonly string[];paused:()=>boolean;inputs:()=>SourceInputs;
}
export function createIntelligenceMonitor(options:MonitorOptions){
  const [state,setState]=createSignal<MonitorState>(readMonitor(options.storage));
  const [storageOk,setStorageOk]=createSignal(Boolean(options.storage));
  const [archive,setArchive]=createSignal<CountryArchive|null>(null);
  const [archiveStatus,setArchiveStatus]=createSignal('NOT REQUESTED');
  const [lastScan,setLastScan]=createSignal<number|null>(null);
  const [waiting,setWaiting]=createSignal(0);
  const [lastNew,setLastNew]=createSignal(0);
  let lastArchiveAttempt=0,controller:AbortController|null=null;
  const unread=createMemo(()=>state().entries.filter(e=>!e.acknowledged).length);
  const activeRules=createMemo(()=>state().rules.filter(r=>r.enabled).length);
  const ruleKey=createMemo(()=>JSON.stringify(state().rules));
  const minute=createMemo(()=>Math.floor(options.now()/60000));
  function commit(next:MonitorState){
    if(JSON.stringify(state())===JSON.stringify(next))return;
    setState(next);setStorageOk(persistMonitor(options.storage,next));
  }
  async function refreshArchive(force=false){
    const needed=state().rules.some(r=>r.enabled&&r.mode==='coverage-anomaly');
    if(!needed||options.paused()||controller)return;
    const now=options.now();
    if(!force&&now-lastArchiveAttempt<15*60000)return;
    lastArchiveAttempt=now;
    const request=new AbortController();controller=request;
    setArchiveStatus('LOADING');
    const timer=setTimeout(()=>request.abort(),15000);
    try{
      const response=await fetch(ARCHIVE_URL,{cache:'no-store',signal:request.signal});
      if(!response.ok)throw new Error(response.status===404?'WAITING FOR ARCHIVE':'ARCHIVE HTTP '+response.status);
      const data=normalizeCountryArchive(await response.json());
      if(!data)throw new Error('INVALID ARCHIVE');
      if(controller!==request)return;
      setArchive(data);setArchiveStatus('CAPTURED '+new Date(data.updated_at).toISOString().slice(0,16).replace('T',' ')+' UTC');
    }catch(error){
      if(controller!==request)return;
      setArchive(null);setArchiveStatus(error instanceof Error?error.message.slice(0,120):'ARCHIVE UNAVAILABLE');
    }finally{
      clearTimeout(timer);
      if(controller===request){controller=null;untrack(scan);}
    }
  }
  function scan(){
    if(options.paused())return;
    const current=state();
    const needsLive=current.rules.some(r=>r.enabled&&r.mode!=='coverage-anomaly');
    const source=needsLive?collectMonitorObservations(options.inputs()):{observations:[],health:{news:'unavailable',outage:'unavailable',quake:'unavailable',gdacs:'unavailable',eonet:'unavailable'} as const};
    const result:MonitorEvaluation=evaluateMonitor(current,{...source,watchlist:options.watchlist(),now:options.now(),paused:options.paused(),archive:archive()});
    commit(result.state);setWaiting(result.waiting);setLastNew(result.newCount);setLastScan(options.now());
  }
  createEffect(on([minute,ruleKey,()=>options.watchlist().join(','),options.paused],()=>{
    untrack(()=>{scan();void refreshArchive();});
  }));
  function onStorage(event:StorageEvent){
    if(event.key!==MONITOR_KEY||event.storageArea!==options.storage)return;
    setState(parseMonitor(event.newValue));setStorageOk(true);
  }
  onMount(()=>window.addEventListener('storage',onStorage));
  onCleanup(()=>{window.removeEventListener('storage',onStorage);const pending=controller;controller=null;pending?.abort();});
  function newId(){return typeof crypto!=='undefined'&&typeof crypto.randomUUID==='function'?crypto.randomUUID():('rule-'+Date.now()+'-'+Math.random().toString(36).slice(2,10));}
  return {state,storageOk,archiveStatus,lastScan,waiting,lastNew,unread,activeRules,paused:options.paused,
    save:(draft:RuleDraft,id?:string)=>commit(saveRule(state(),draft,id??newId())),
    toggle:(id:string)=>commit(toggleRule(state(),id)),
    remove:(id:string)=>commit(removeRule(state(),id)),
    acknowledge:(id?:string)=>commit(acknowledgeMonitor(state(),id)),
    clearHistory:()=>commit({...state(),entries:[]}),
    scanNow:()=>{scan();void refreshArchive(true);},
  };
}
export type IntelligenceMonitor=ReturnType<typeof createIntelligenceMonitor>;
