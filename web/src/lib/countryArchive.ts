// Country-level observations archived by the market snapshot job. No synthetic history.
export interface ArchivedHeadline {
  title: string; url: string; published_at: number | null; source: string; source_id: string;
}
export interface WorldHeadline extends ArchivedHeadline { countries: string[] }
export interface LocalCapture { captured_at: number; items: ArchivedHeadline[] }
export interface WorldCapture { captured_at: number; sources: string[]; items: WorldHeadline[] }
export interface ArchiveDay { date: string; local: Record<string, LocalCapture>; world: WorldCapture | null }
export interface CountryArchive { schema_version: 1; updated_at: number; days: ArchiveDay[] }
const CODE = /^[A-Z]{2}$/;
const SOURCE = /^[a-z0-9_-]{1,24}$/;
const DAY = 86400000;
const WORLD_SOURCES = new Set(['bbc','guardian','aljazeera','un','cnbc','gdelt']);
const record = (v: unknown): Record<string, unknown> => v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : {};
const positive = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v > 0;
const str = (v: unknown, max = 2048) => typeof v === 'string' ? v.trim().slice(0,max) : '';
export function validArchiveDate(v: unknown): v is string {
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
  const ms = Date.parse(v + 'T00:00:00Z');
  return Number.isFinite(ms) && new Date(ms).toISOString().slice(0,10) === v;
}
const dateOf = (ms: number) => new Date(ms).toISOString().slice(0,10);
function validCaptureTime(value: unknown, date: string, updated: number): value is number {
  return positive(value) && value <= updated && value < 8.64e15 && dateOf(value) === date;
}
function headline(raw: unknown): ArchivedHeadline | null {
  const r = record(raw);
  const title = str(r.title, 1000), url = str(r.url, 4096), source = str(r.source, 120), source_id = str(r.source_id, 24);
  if (!title || !source || !SOURCE.test(source_id)) return null;
  try { const parsed = new URL(url); if (!['http:', 'https:'].includes(parsed.protocol) || !parsed.hostname || parsed.username || parsed.password) return null; } catch { return null; }
  return {title,url,source,source_id,published_at:positive(r.published_at) && r.published_at < 8.64e15 ? r.published_at : null};
}
function normalizeDay(raw: unknown, updated: number): ArchiveDay | null {
  const r = record(raw);
  if (!validArchiveDate(r.date)) return null;
  const date = r.date;
  const local: Record<string,LocalCapture> = {};
  for (const [cc,value] of Object.entries(record(r.local))) {
    if (!CODE.test(cc)) continue;
    const entry = record(value);
    if (!validCaptureTime(entry.captured_at,date,updated) || !Array.isArray(entry.items)) continue;
    const unique = new Map<string,ArchivedHeadline>();
    for (const item of entry.items) { const h = headline(item); if (h?.source_id === 'local' && !unique.has(h.url)) unique.set(h.url,h); }
    const items = [...unique.values()].slice(0,3);
    if (items.length) local[cc] = {captured_at:entry.captured_at,items};
  }
  let world: WorldCapture | null = null;
  const w = record(r.world);
  if (validCaptureTime(w.captured_at,date,updated) && Array.isArray(w.sources) && Array.isArray(w.items)) {
    const sources = [...new Set(w.sources.filter((s): s is string=>typeof s==='string' && WORLD_SOURCES.has(s)))].sort();
    if (sources.length) {
      const seen = new Set<string>(), items:WorldHeadline[] = [];
      for (const item of w.items) {
        const h = headline(item), o = record(item);
        if (!h || !sources.includes(h.source_id) || !Array.isArray(o.countries)) continue;
        const countries = [...new Set(o.countries.filter((s): s is string=>typeof s==='string' && CODE.test(s)))].sort();
        const key = h.source_id+'|'+h.url;
        if (!countries.length || seen.has(key)) continue;
        seen.add(key); items.push({...h,countries});
        if (items.length>=65) break;
      }
      world = {captured_at:w.captured_at,sources,items};
    }
  }
  return {date,local,world};
}
export function normalizeCountryArchive(raw: unknown): CountryArchive | null {
  const r = record(raw);
  if (r.schema_version!==1 || !positive(r.updated_at) || r.updated_at>=8.64e15 || !Array.isArray(r.days)) return null;
  const updated = r.updated_at, last = dateOf(updated), first = dateOf(updated-29*DAY);
  const days = new Map<string,ArchiveDay>();
  for (const item of r.days) { const d=normalizeDay(item,updated); if (d && d.date>=first && d.date<=last) days.set(d.date,d); }
  return {schema_version:1,updated_at:updated,days:[...days.values()].sort((a,b)=>a.date.localeCompare(b.date))};
}
/** Calendar days, not the last N non-empty records. Missing days are null. */
export function archiveCalendar(archive: CountryArchive, window: number): {date:string; day:ArchiveDay|null}[] {
  const dayMap = new Map(archive.days.map(d=>[d.date,d]));
  const end = Date.parse(dateOf(archive.updated_at)+'T00:00:00Z');
  const n = Number.isFinite(window) ? Math.max(1,Math.min(30,Math.floor(window))) : 7;
  return Array.from({length:n},(_,i)=>{const date=dateOf(end-(n-1-i)*DAY);return {date,day:dayMap.get(date)??null};});
}
export function archiveCountries(archive: CountryArchive): string[] {
  const codes = new Set<string>();
  for (const day of archive.days) {
    Object.keys(day.local).forEach(cc=>codes.add(cc));
    day.world?.items.forEach(item=>item.countries.forEach(cc=>codes.add(cc)));
  }
  return [...codes].sort();
}
export function titleKey(title:string):string {
  return title.normalize('NFKC').toLocaleLowerCase('en').replace(/[^\p{L}\p{N}]+/gu,' ').trim();
}
export interface HeadlineGroup { key:string; items:WorldHeadline[]; feeds:string[] }
export function countryWorldGroups(day: ArchiveDay|null, cc: string): HeadlineGroup[]|null {
  if (!day?.world) return null;
  const groups = new Map<string,WorldHeadline[]>();
  for (const item of day.world.items) {
    if (!item.countries.includes(cc)) continue;
    const key = titleKey(item.title) || item.url;
    const list = groups.get(key)??[]; list.push(item); groups.set(key,list);
  }
  return [...groups].map(([key,items])=>({key,items,feeds:[...new Set(items.map(i=>i.source_id))].sort()}))
    .sort((a,b)=>Math.max(...b.items.map(i=>i.published_at??0))-Math.max(...a.items.map(i=>i.published_at??0)));
}
export interface CountryDayMetrics { local: number|null; world: number|null; feedMatches: number|null; matchingFeeds: number|null }
export function countryDayMetrics(day:ArchiveDay|null, cc:string):CountryDayMetrics {
  const groups=countryWorldGroups(day,cc);
  return {local:day?.local[cc]?.items.length??null,world:groups?.length??null,
    feedMatches:groups===null?null:groups.filter(g=>g.feeds.length>1).length,
    matchingFeeds:groups===null?null:new Set(groups.flatMap(g=>g.feeds)).size};
}
const median=(a:number[])=>{const s=[...a].sort((x,y)=>x-y);const n=s.length;return n%2?s[(n-1)/2]:(s[n/2-1]+s[n/2])/2;};
export interface MentionAnomaly { current:number|null; baseline:number|null; mad:number|null; samples:number; score:number|null; reason:'no-capture'|'insufficient-history'|'zero-dispersion'|'scored' }
export function mentionAnomaly(archive: CountryArchive, date:string,cc:string):MentionAnomaly {
  const day=archive.days.find(d=>d.date===date);
  const current=countryWorldGroups(day??null,cc)?.length??null;
  if (!day?.world||current===null) return {current,baseline:null,mad:null,samples:0,score:null,reason:'no-capture'};
  const signature=day.world.sources.join('|');
  const baseline=archive.days.filter(d=>d.date<date && d.world?.sources.join('|')===signature)
    .map(d=>countryWorldGroups(d,cc)!.length);
  if (baseline.length<7) return {current,baseline:null,mad:null,samples:baseline.length,score:null,reason:'insufficient-history'};
  const centre=median(baseline),mad=median(baseline.map(n=>Math.abs(n-centre)));
  if (mad===0) return {current,baseline:centre,mad,samples:baseline.length,score:null,reason:'zero-dispersion'};
  return {current,baseline:centre,mad,samples:baseline.length,score:0.67448975*(current-centre)/mad,reason:'scored'};
}
