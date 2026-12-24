import {describe,it,expect} from 'vitest';
import {archiveCalendar,archiveCountries,countryDayMetrics,countryWorldGroups,mentionAnomaly,normalizeCountryArchive,titleKey,type CountryArchive,type ArchiveDay} from '../src/lib/countryArchive';
const at=(d:number)=>Date.UTC(2026,11,d,12);
const date=(d:number)=>'2026-12-'+String(d).padStart(2,'0');
const item=(title:string, source_id='bbc',n=1,countries=['CN'])=>({title,source_id,source:source_id,url:'https://example.com/'+source_id+'/'+n,published_at:at(1),countries});
const day=(d:number,items:ReturnType<typeof item>[],sources=['bbc','guardian']):ArchiveDay=>({date:date(d),local:{},world:{captured_at:at(d),sources,items}});
const archive=(days:ArchiveDay[],latest=15):CountryArchive=>({schema_version:1,updated_at:at(latest),days});
describe('country archive boundaries',()=>{
  it('rejects invalid schemas, dates, non-http links and stale captures',()=>{
    expect(normalizeCountryArchive({schema_version:2})).toBeNull();
    const raw={schema_version:1,updated_at:at(15),days:[
      {date:'2026-12-32',local:{},world:null},
      {date:date(15),local:{CN:{captured_at:at(14),items:[item('Old','local')]}},
       world:{captured_at:at(15),sources:['bbc','unknown'],items:[item('Valid'),{...item('Unsafe'),url:'javascript:alert(1)'}]}}
    ]};
    const a=normalizeCountryArchive(raw)!;
    expect(a.days).toHaveLength(1);
    expect(a.days[0].local).toEqual({});
    expect(a.days[0].world?.sources).toEqual(['bbc']);
    expect(a.days[0].world?.items).toHaveLength(1);
  });
  it('distinguishes unavailable days from captured zero matches',()=>{
    const a=archive([day(13,[])]);
    const calendar=archiveCalendar(a,3);
    expect(calendar.map(d=>d.date)).toEqual([date(13),date(14),date(15)]);
    expect(countryDayMetrics(calendar[0].day,'CN').world).toBe(0);
    expect(countryDayMetrics(calendar[1].day,'CN').world).toBeNull();
    expect(countryDayMetrics(calendar[0].day,'CN').local).toBeNull();
  });
  it('groups identical headlines across feeds, not independent events',()=>{
    const d=day(15,[item('China: Trade talks'),item('CHINA – trade talks','guardian'),item('Other story','bbc',2,['GB'])]);
    expect(titleKey('CHINA – trade talks')).toBe('china trade talks');
    expect(countryWorldGroups(d,'CN')?.[0].feeds).toEqual(['bbc','guardian']);
    expect(countryDayMetrics(d,'CN')).toEqual({local:null,world:1,feedMatches:1,matchingFeeds:2});
    expect(archiveCountries(archive([d]))).toEqual(['CN','GB']);
  });
});
describe('explainable mention anomaly',()=>{
  const countRows=(d:number,n:number,sources=['bbc','guardian'])=>day(d,Array.from({length:n},(_,i)=>item('Headline '+i,'bbc',i)),sources);
  it('requires seven comparable earlier dates and excludes different sources and future dates',()=>{
    const rows=[...Array.from({length:6},(_,i)=>countRows(i+1,i%3)),countRows(9,15,['bbc']),countRows(12,20),countRows(13,10)];
    const a=mentionAnomaly(archive(rows),date(12),'CN');
    expect(a.reason).toBe('insufficient-history');expect(a.samples).toBe(6);expect(a.score).toBeNull();
  });
  it('reports median, MAD, samples and robust score',()=>{
    const rows=[...[0,1,1,2,2,3,4].map((n,i)=>countRows(i+1,n)),countRows(12,10)];
    const a=mentionAnomaly(archive(rows),date(12),'CN');
    expect(a).toMatchObject({current:10,baseline:2,mad:1,samples:7,reason:'scored'});
    expect(a.score).toBeCloseTo(5.395918);
  });
  it('does not generate a score when baseline dispersion is zero',()=>{
    const rows=[...Array.from({length:7},(_,i)=>countRows(i+1,2)),countRows(12,10)];
    expect(mentionAnomaly(archive(rows),date(12),'CN')).toMatchObject({reason:'zero-dispersion',score:null,baseline:2,mad:0});
  });
});
