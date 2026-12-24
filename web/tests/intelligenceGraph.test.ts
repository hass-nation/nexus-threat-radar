import {describe,it,expect} from 'vitest';
import {buildIntelligenceGraph,buildMatchers,mentionedCountries,graphNeighbors,radialGraph,normalizeTradeSnapshot,type GraphInput} from '../src/lib/intelligenceGraph';
import type {SnapshotNewsItem} from '../src/lib/marketLive';
import type {SituationEvent} from '../src/lib/situation';
const now=Date.UTC(2026,11,24,12);
const countries=[{cc:'CN',name:"People's Republic of China"},{cc:'US',name:'United States of America'},{cc:'GB',name:'United Kingdom'},
 {cc:'GE',name:'Georgia'},{cc:'CD',name:'Democratic Republic of the Congo'},{cc:'CG',name:'Republic of the Congo'}];
const news=(title:string,overrides:Partial<SnapshotNewsItem>={}):SnapshotNewsItem=>({id:'one',source_id:'bbc',source:'BBC News',title,url:'https://example.com/one',domain:'example.com',published_at:now-1000,country:null,language:'English',...overrides});
const event=(overrides:Partial<SituationEvent>={}):SituationEvent=>({id:'o1',source:'outage',badge:'OUTAGE',tone:'amber',time:now-1000,title:'Source location record',detail:'',url:'https://example.com/outage',scope:'global',cc:null,associations:[{cc:'CN',basis:'source-location-code'},{cc:'US',basis:'source-location-code'}],...overrides});
const input=(overrides:Partial<GraphInput>={}):GraphInput=>({countries,news:[],healthyNews:new Set(['bbc','guardian']),events:[],trade:null,now,...overrides});
const raw={schema_version:1,year:2024,updated_at:now,countries:['CN','US','GB'],reports:[{
 reporter:'CN',flow:'M',status:'ok',checked_at:now,fetched_at:now-1000,world_usd:100,partners:[{cc:'US',usd:25,share_pct:999},{cc:'GB',usd:0,share_pct:3}],error:null,source_url:'https://comtradeapi.un.org/public/v1/preview/C/A/HS'}]};
describe('evidence graph relationships',()=>{
 it('matches full phrases, excludes ambiguous names and prefers longer overlaps',()=>{
  const m=buildMatchers(countries);
  expect(mentionedCountries('China and United States of America',m)).toEqual(['CN','US']);
  expect(mentionedCountries('Chinatown in Georgia',m)).toEqual([]);
  expect(mentionedCountries('Democratic Republic of the Congo',m)).toEqual(['CD']);
 });
 it('deduplicates article URLs and never treats publisher as a country',()=>{
  const g=buildIntelligenceGraph(input({news:[news('China and United States meet'),news('China and United States meet',{id:'duplicate'}),news('UK and China',{id:'2',source_id:'bad'})]}));
  expect(g.edges.filter(e=>e.kind==='mention')).toHaveLength(1);
  expect(g.edges.find(e=>e.kind==='mention')?.count).toBe(1);
  expect(g.nodes.get('source:news-bbc')?.kind).toBe('source');
  expect(g.edges.filter(e=>e.kind==='publisher')).toHaveLength(2);
  expect(g.ignoredNews).toBe(1);
 });
 it('excludes undated, old, future and failed feed rows',()=>{
  const g=buildIntelligenceGraph(input({news:[news('China and United States',{published_at:null}),news('China and United States',{published_at:now+1}),news('China and United States',{published_at:now-8*86400000}),news('China and United States',{source_id:'un'})]}));
  expect(g.edges).toHaveLength(0);expect(g.ignoredNews).toBe(4);
 });
 it('only links shared countries on the same explicitly coded outage row',()=>{
  const g=buildIntelligenceGraph(input({events:[event(),event({id:'o2',associations:[{cc:'GB',basis:'map-point'}]}),event({id:'o3',source:'quake',associations:[{cc:'GB',basis:'map-point'},{cc:'CN',basis:'map-point'}]})]}));
  expect(g.edges.filter(e=>e.kind==='shared')).toHaveLength(1);
  expect(g.edges.filter(e=>e.kind==='shared')[0].evidence[0].basis).toBe('Source location code');
  expect(g.edges.some(e=>e.kind==='shared'&&(e.from==='country:GB'||e.to==='country:GB'))).toBe(false);
 });
});
describe('trade graph boundaries and presentation',()=>{
 it('recomputes shares against the declared world total and preserves observed zero',()=>{
  const t=normalizeTradeSnapshot(raw)!;
  expect(t.reports[0].partners).toEqual([{cc:'US',usd:25,share_pct:25},{cc:'GB',usd:0,share_pct:0}]);
  const g=buildIntelligenceGraph(input({trade:t}));
  const neighbors=graphNeighbors(g,'CN','trade');
  expect(neighbors.map(n=>n.node.cc)).toEqual(['US','GB']);
  expect(neighbors[0].edges[0].trade).toMatchObject({reporter:'CN',flow:'M',year:2024,status:'ok'});
 });
 it('keeps mirror declarations separate and does not create edges for missing captures',()=>{
  const snapshot=normalizeTradeSnapshot({...raw,reports:[raw.reports[0],{...raw.reports[0],reporter:'US',flow:'X',status:'error',partners:[{cc:'CN',usd:26}]},{...raw.reports[0],reporter:'GB',flow:'X',status:'error',fetched_at:null}]})!;
  const g=buildIntelligenceGraph(input({trade:snapshot}));
  const link=graphNeighbors(g,'CN','trade').find(n=>n.node.cc==='US')!;
  expect(link.edges).toHaveLength(2);
  expect(link.edges.map(e=>e.trade?.usd).sort()).toEqual([25,26]);
  expect(link.edges.some(e=>e.trade?.status==='error')).toBe(true);
 });
 it('drops invalid values, conflicting duplicates and unsafe URLs',()=>{
  const snapshot=normalizeTradeSnapshot({...raw,reports:[{...raw.reports[0],source_url:'javascript:alert(1)',partners:[{cc:'US',usd:1},{cc:'US',usd:2},{cc:'GB',usd:-1}]}]})!;
  expect(snapshot.reports[0].partners).toEqual([]);
  expect(snapshot.reports[0].source_url).toBeNull();
 });
 it('returns deterministic bounded diagram positions and filters',()=>{
  const g=buildIntelligenceGraph(input({news:[news('China and United States meet')],trade:normalizeTradeSnapshot(raw)}));
  const list=graphNeighbors(g,'CN','all');
  expect(radialGraph(list,1)).toHaveLength(1);
  expect(radialGraph(list,0)).toEqual([]);
  expect(radialGraph(list,10)).toEqual(radialGraph(list,10));
  expect(graphNeighbors(g,'CN','publisher').every(n=>n.node.kind==='source')).toBe(true);
 });
});
