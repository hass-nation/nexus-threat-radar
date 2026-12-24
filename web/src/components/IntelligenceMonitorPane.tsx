import {createMemo,createSignal,For,Show} from 'solid-js';
import {getCountryFeatures,getCountryName} from '../lib/countryGeometry';
import {DEFAULT_MONITOR_DRAFT,MAX_LOG,MAX_RULES,MONITOR_LABELS,MONITOR_SOURCES,monitorBrief,validateDraft,type MonitorEntry,type MonitorSource,type Priority,type RuleDraft,type RuleMode} from '../lib/intelligenceMonitor';
import type {IntelligenceMonitor} from '../lib/createIntelligenceMonitor';
const MODES:Record<RuleMode,string>={observation:'NEW MATCHING RECORD',cooccurrence:'CROSS-SOURCE CO-OCCURRENCE','coverage-anomaly':'ARCHIVED MENTION ANOMALY'};
const displayCountry=(cc:string)=>getCountryName(cc)??cc;
const utc=(n:number)=>new Date(n).toISOString().replace('T',' ').slice(0,16)+' UTC';
function download(filename:string,content:string,mime:string){
  const url=URL.createObjectURL(new Blob([content],{type:mime}));
  const a=document.createElement('a');a.href=url;a.download=filename;document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),1000);
}
function EntryCard(props:{entry:MonitorEntry;onAck:()=>void;onLocate:()=>void}){
  const [open,setOpen]=createSignal(false);
  return <article class="monitor-entry" classList={{'monitor-unread':!props.entry.acknowledged}}>
    <div class="monitor-entry-head"><span class={'monitor-priority monitor-priority-'+props.entry.priority}>{props.entry.priority.toUpperCase()} PRIORITY</span><Show when={!props.entry.acknowledged}><span class="mini-chip tone-amber">UNREAD</span></Show></div>
    <div class="monitor-entry-title">{props.entry.country} · {props.entry.ruleName}</div>
    <p>{props.entry.summary}</p><small>FIRST SEEN {utc(props.entry.firstSeen)} · {MODES[props.entry.mode]}</small>
    <Show when={props.entry.lastChanged!==props.entry.firstSeen}><small>EVIDENCE UPDATED {utc(props.entry.lastChanged)}</small></Show>
    <div class="monitor-actions">
      <button type="button" class="mini-button" aria-expanded={open()} onClick={()=>setOpen(v=>!v)}>{open()?'HIDE':'EVIDENCE'} ({props.entry.evidence.length})</button>
      <button type="button" class="mini-button" onClick={props.onLocate}>LOCATE</button>
      <Show when={!props.entry.acknowledged}><button type="button" class="mini-button" onClick={props.onAck}>ACKNOWLEDGE</button></Show>
      <button type="button" class="mini-button" onClick={()=>download('nexus-alert-'+props.entry.id+'.txt',monitorBrief([props.entry]),'text/plain;charset=utf-8')}>BRIEF</button>
    </div>
    <Show when={open()}>
      <ul class="monitor-evidence"><For each={props.entry.evidence}>{e=><li>
        <Show when={e.url} fallback={<span>{e.title}</span>}><a href={e.url!} target="_blank" rel="noopener noreferrer">{e.title}</a></Show>
        <small>{e.publisher} · {e.time===null?'UNDATED':utc(e.time)} · {e.basis}</small>
      </li>}</For></ul>
    </Show>
  </article>;
}
export function IntelligenceMonitorPane(props:{monitor:IntelligenceMonitor;watchlist:readonly string[];selectedCountry:string|null;onLocateCountry:(cc:string)=>void}){
  const m=props.monitor;
  const [draft,setDraft]=createSignal<RuleDraft>({...DEFAULT_MONITOR_DRAFT,sources:[...MONITOR_SOURCES]});
  const [editing,setEditing]=createSignal<string|null>(null);
  const [error,setError]=createSignal('');
  const [formOpen,setFormOpen]=createSignal(false);
  const [query,setQuery]=createSignal('');
  const [readFilter,setReadFilter]=createSignal('all');
  const [priorityFilter,setPriorityFilter]=createSignal('all');
  const [limit,setLimit]=createSignal(25);
  const [clearConfirm,setClearConfirm]=createSignal(false);
  const countries=createMemo(()=>[...new Map(getCountryFeatures().filter(c=>c.cc).map(c=>[c.cc!,{cc:c.cc!,name:c.name}] as const)).values()].sort((a,b)=>a.name.localeCompare(b.name)));
  function patch(value:Partial<RuleDraft>){setDraft(d=>({...d,...value}));setError('');}
  function reset(){setDraft({...DEFAULT_MONITOR_DRAFT,sources:[...MONITOR_SOURCES]});setEditing(null);setError('');}
  function save(){
    const err=validateDraft(draft());if(err){setError(err);return;}
    if(!editing()&&m.state().rules.length>=MAX_RULES){setError('Rule limit reached. Delete an unused rule first.');return;}
    if(editing()&&!m.state().rules.some(r=>r.id===editing())){setError('Rule no longer exists; start a new one.');return;}
    m.save(draft(),editing()??undefined);reset();setFormOpen(false);
  }
  function sourceToggle(source:MonitorSource,checked:boolean){patch({sources:checked?[...new Set([...draft().sources,source])]:draft().sources.filter(s=>s!==source)});}
  const filtered=createMemo(()=>m.state().entries.filter(e=>{
    const search=query().trim().toLowerCase();
    return (readFilter()==='all'||(readFilter()==='unread'?!e.acknowledged:e.acknowledged))&&(priorityFilter()==='all'||e.priority===priorityFilter())&&
      (!search||[e.country,displayCountry(e.country),e.ruleName,e.summary,...e.evidence.map(v=>v.title)].some(v=>v.toLowerCase().includes(search)));
  }));
  function exportJson(){download('nexus-intelligence-alerts.json',JSON.stringify({schema_version:1,exported_at:new Date().toISOString(),notice:'Local user-configured monitoring observations; priorities are preferences, not threat levels.',entries:filtered()},null,2),'application/json');}
  return <div class="tab-pane monitor-pane">
    <div class="pane-label-row"><span class="section-label">INTELLIGENCE ALERTS</span><span class="mini-chip tone-amber">{m.unread()} UNREAD</span></div>
    <p class="pane-note">Country and watchlist monitoring in this browser. Scans approximately once a minute while Nexus is open; no background delivery, email or push. Priorities are user-selected, not assessed threat levels.</p>
    <div class="monitor-status">
      <span><strong>{m.activeRules()}</strong> ENABLED RULES</span><span><strong>{m.waiting()}</strong> INCOMPLETE RULE/COUNTRY CHECKS</span><span><strong>{m.lastNew()}</strong> NEW LAST SCAN</span>
    </div>
    <div class="monitor-scan">
      <span>{m.paused()?'PAUSED · REPLAY OR SYNTHETIC MODE':m.lastScan()?'LAST SCAN '+utc(m.lastScan()!):'WAITING FOR FIRST SCAN'}</span>
      <button type="button" class="mini-button" disabled={m.paused()} onClick={m.scanNow}>SCAN NOW</button>
    </div>
    <Show when={!m.storageOk()}><div class="inline-warn" role="status">LOCAL STORAGE UNAVAILABLE · ALERTS AND RULES MAY BE LOST ON RELOAD</div></Show>
    <Show when={m.waiting()>0}><p class="pane-note">Incomplete checks include missing/stale feeds, empty watchlists or insufficient comparable archive days. A feed failure never clears a co-occurrence episode.</p></Show>
    <div class="pane-divider"/>
    <div class="pane-label-row"><span class="section-label">MONITORING RULES · {m.state().rules.length}/{MAX_RULES}</span><button type="button" class="mini-button" aria-expanded={formOpen()} onClick={()=>{reset();setFormOpen(v=>!v);}}>{formOpen()?'CLOSE':'ADD RULE'}</button></div>
    <Show when={formOpen()}>
      <form class="monitor-form" onSubmit={e=>{e.preventDefault();save();}}>
        <label>RULE NAME<input aria-label="Monitoring rule name" maxlength="60" placeholder="e.g. China developments" value={draft().name} onInput={e=>patch({name:e.currentTarget.value})}/></label>
        <label>COUNTRY SCOPE<select aria-label="Rule country scope" value={draft().scope} onChange={e=>patch({scope:e.currentTarget.value})}><option value="watchlist">WATCHLIST ({props.watchlist.length} COUNTRIES)</option><For each={countries()}>{c=><option value={c.cc}>{c.name} ({c.cc})</option>}</For></select></label>
        <Show when={props.selectedCountry}><button type="button" class="mini-button" onClick={()=>patch({scope:props.selectedCountry!})}>USE MAP COUNTRY · {props.selectedCountry}</button></Show>
        <label>TRIGGER<select aria-label="Alert trigger" value={draft().mode} onChange={e=>patch({mode:e.currentTarget.value as RuleMode})}><For each={Object.keys(MODES) as RuleMode[]}>{mode=><option value={mode}>{MODES[mode]}</option>}</For></select></label>
        <Show when={draft().mode!=='coverage-anomaly'} fallback={<>
          <label>ABSOLUTE MODIFIED Z THRESHOLD<input type="number" min="2" max="10" step="0.1" value={draft().zThreshold} onInput={e=>patch({zThreshold:Number(e.currentTarget.value)})}/></label>
          <p class="pane-note">Requires at least seven earlier archive days with the exact same world-feed set and non-zero MAD. Above or below baseline can match.</p>
          <span class="monitor-archive-state">{m.archiveStatus()}</span>
        </>}>
          <fieldset><legend>SOURCE TYPES</legend><For each={MONITOR_SOURCES}>{source=><label class="monitor-check"><input type="checkbox" checked={draft().sources.includes(source)} onChange={e=>sourceToggle(source,e.currentTarget.checked)}/>{MONITOR_LABELS[source]}</label>}</For></fieldset>
          <label>TRAILING WINDOW<select value={String(draft().hours)} onChange={e=>patch({hours:Number(e.currentTarget.value)})}><option value="6">6 HOURS</option><option value="24">24 HOURS</option><option value="72">72 HOURS</option></select></label>
          <Show when={draft().mode==='cooccurrence'}><label>MINIMUM DISTINCT SOURCE TYPES<input type="number" min="2" max={Math.max(2,draft().sources.length)} step="1" value={draft().minFeeds} onInput={e=>patch({minFeeds:Number(e.currentTarget.value)})}/></label></Show>
        </Show>
        <label>MONITORING PRIORITY<select value={draft().priority} onChange={e=>patch({priority:e.currentTarget.value as Priority})}><option value="routine">ROUTINE</option><option value="watch">WATCH</option><option value="high">HIGH</option></select></label>
        <Show when={editing()}><p class="pane-note">Saving changes creates a new rule revision. Prior logged evidence stays attached to the previous revision.</p></Show>
        <Show when={error()}><div class="inline-warn" role="alert">{error()}</div></Show>
        <div class="monitor-actions"><button type="submit" class="mini-button">{editing()?'SAVE REVISION':'CREATE RULE'}</button><button type="button" class="mini-button" onClick={()=>{reset();setFormOpen(false);}}>CANCEL</button></div>
      </form>
    </Show>
    <Show when={m.state().rules.length>0} fallback={<div class="empty-inline">NO RULES · ADD A COUNTRY OR WATCHLIST RULE</div>}>
      <For each={m.state().rules}>{rule=><article class="monitor-rule">
        <div class="monitor-entry-head"><strong>{rule.name}</strong><span class={'mini-chip '+(rule.enabled?'tone-green':'tone-amber')}>{rule.enabled?'ON':'OFF'}</span></div>
        <small>{rule.scope==='watchlist'?'WATCHLIST ('+props.watchlist.length+')':displayCountry(rule.scope)} · {MODES[rule.mode]} · {rule.priority.toUpperCase()} · REV {rule.revision}</small>
        <Show when={rule.mode!=='coverage-anomaly'} fallback={<small>ABS Z ≥ {rule.zThreshold} · {m.archiveStatus()}</small>}><small>{rule.hours}H · {rule.sources.map(s=>MONITOR_LABELS[s]).join(', ')}{rule.mode==='cooccurrence'?' · MIN '+rule.minFeeds+' TYPES':''}</small></Show>
        <div class="monitor-actions"><button class="mini-button" type="button" onClick={()=>m.toggle(rule.id)}>{rule.enabled?'PAUSE':'ENABLE'}</button><button class="mini-button" type="button" onClick={()=>{setEditing(rule.id);setDraft({...rule,sources:[...rule.sources]});setFormOpen(true);setError('');}}>EDIT</button><button class="mini-button danger" type="button" onClick={()=>{m.remove(rule.id);if(editing()===rule.id){reset();setFormOpen(false);}}}>DELETE</button></div>
      </article>}</For>
    </Show>
    <div class="pane-divider"/>
    <div class="pane-label-row"><span class="section-label">ALERT HISTORY · {m.state().entries.length}/{MAX_LOG}</span><button type="button" class="mini-button" disabled={!m.unread()} onClick={()=>m.acknowledge()}>ACK ALL</button></div>
    <div class="monitor-filter">
      <input type="search" aria-label="Search alert history" placeholder="SEARCH COUNTRY, RULE OR EVIDENCE…" value={query()} onInput={e=>{setQuery(e.currentTarget.value);setLimit(25);}}/>
      <select aria-label="Read status filter" value={readFilter()} onChange={e=>{setReadFilter(e.currentTarget.value);setLimit(25);}}><option value="all">ALL STATUS</option><option value="unread">UNREAD</option><option value="read">ACKNOWLEDGED</option></select>
      <select aria-label="Priority filter" value={priorityFilter()} onChange={e=>{setPriorityFilter(e.currentTarget.value);setLimit(25);}}><option value="all">ALL PRIORITIES</option><option value="routine">ROUTINE</option><option value="watch">WATCH</option><option value="high">HIGH</option></select>
    </div>
    <div class="monitor-actions">
      <button type="button" class="mini-button" disabled={!filtered().length} onClick={exportJson}>EXPORT JSON</button>
      <button type="button" class="mini-button" disabled={!filtered().length} onClick={()=>download('nexus-intelligence-brief.txt',monitorBrief(filtered()),'text/plain;charset=utf-8')}>EXPORT BRIEF</button>
      <button type="button" class="mini-button danger" disabled={!m.state().entries.length} onClick={()=>setClearConfirm(true)}>CLEAR HISTORY</button>
    </div>
    <Show when={clearConfirm()}><div class="inline-warn">Remove all history from this browser? Rule definitions and recent deduplication keys stay intact.
      <div class="monitor-actions"><button type="button" class="mini-button danger" onClick={()=>{m.clearHistory();setClearConfirm(false);}}>CONFIRM CLEAR</button><button type="button" class="mini-button" onClick={()=>setClearConfirm(false)}>CANCEL</button></div>
    </div></Show>
    <Show when={filtered().length>0} fallback={<div class="empty-inline">{m.state().entries.length?'NO MATCHING ALERTS':'NO ALERTS RECORDED · MONITORING BEGINS WHEN RULES ARE ENABLED'}</div>}>
      <p class="pane-note">SHOWING {Math.min(limit(),filtered().length)} OF {filtered().length} · last 30 days, up to 250 entries. Acknowledging does not disable a rule.</p>
      <For each={filtered().slice(0,limit())}>{entry=><EntryCard entry={entry} onAck={()=>m.acknowledge(entry.id)} onLocate={()=>props.onLocateCountry(entry.country)}/>}</For>
      <Show when={limit()<filtered().length}><button type="button" class="mini-button" onClick={()=>setLimit(n=>n+25)}>SHOW MORE</button></Show>
    </Show>
  </div>;
}
