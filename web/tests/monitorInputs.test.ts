import {describe,it,expect} from 'vitest';
import {collectMonitorObservations} from '../src/lib/monitorInputs';
import type {MarketOverview,MarketSnapshot,SnapshotNewsItem} from '../src/lib/marketLive';
const NOW=Date.UTC(2026,11,24,12),HOUR=3600000;
const item=(title:string,source_id='bbc',id='1'):SnapshotNewsItem=>({id,title,source_id,source:source_id,url:'https://example.com/'+id,domain:'example.com',published_at:NOW-1000,country:null,language:'English'});
function fakeMarket(news:SnapshotNewsItem[],sources:MarketSnapshot['sources']):MarketOverview{
  return {snapshot:{status:'ok',data:{news,sources}}} as unknown as MarketOverview;
}
describe('monitor source eligibility',()=>{
  it('excludes failed or stale world sources and local-only country editions',()=>{
    const status=(fetched_at:number,kind:'ok'|'error'='ok')=>({status:kind,fetched_at,observed_at:fetched_at,error:kind==='error'?'failed':null});
    const market=fakeMarket([item('China and United States meet'),item('China statement','guardian','2'),item('China coverage','cnbc','3'),item('China edition','local','4'),item('Chinatown story','bbc','5')],{
      bbc:status(NOW),guardian:status(NOW,'error'),cnbc:status(NOW-4*HOUR),local:status(NOW)
    });
    const result=collectMonitorObservations({overview:null,market,hazards:null,now:NOW});
    expect(result.health.news).toBe('partial');
    expect(result.observations.map(e=>e.country).sort()).toEqual(['CN','US']);
    expect(result.observations.every(e=>e.publisher==='bbc')).toBe(true);
  });
  it('does not fabricate observations for absent feeds',()=>{
    const result=collectMonitorObservations({overview:null,market:null,hazards:null,now:NOW});
    expect(result.observations).toEqual([]);
    expect(Object.values(result.health).every(v=>v==='unavailable')).toBe(true);
  });
});
