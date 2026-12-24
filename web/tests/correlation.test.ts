import { describe, expect, it } from 'vitest';
import { CORRELATION_EVIDENCE_LIMIT, CORRELATION_LIMIT, correlateSituation } from '../src/lib/correlation';
import type { AssociationBasis } from '../src/lib/correlation';
import type { SituationEvent, SituationSource } from '../src/lib/situation';

const NOW = Date.UTC(2026, 11, 24, 0);
const H = 3_600_000;
function row(id: string, source: SituationSource, ageHours: number, cc = 'DE', basis?: AssociationBasis): SituationEvent {
  return {
    id, source, time: NOW - ageHours * H, title: id, detail: '', url: null,
    scope: 'global', cc, tone: 'amber', badge: source,
    associations: [{ cc, basis: basis ?? (source === 'news' ? 'headline-mention' : source === 'outage' ? 'source-location-code' : 'map-point') }],
  };
}

describe('country/time co-occurrence', () => {
  it('groups distinct feeds by explicitly associated country and ordered source timestamps', () => {
    const events = [row('quake', 'quake', 1), row('outage', 'outage', 2), row('news', 'news', 3)];
    const result = correlateSituation(events, NOW);
    expect(result.groups).toHaveLength(1);
    expect(result.groups[0]).toMatchObject({ country: 'DE', first: NOW - 3 * H, last: NOW - H, count: 3, sources: ['quake', 'outage', 'news'] });
    expect(result.groups[0].evidence.map(r => r.event.id)).toEqual(['quake', 'outage', 'news']);
    expect(result.eligibleObservations).toBe(3);
  });
  it('does not group unrelated countries or multiple rows from just one feed', () => {
    expect(correlateSituation([row('a', 'quake', 1), row('b', 'outage', 2, 'FR')], NOW).groups).toEqual([]);
    expect(correlateSituation([row('a', 'news', 1), row('b', 'news', 2)], NOW).groups).toEqual([]);
  });
  it('does not infer country association from the row cc or source scope', () => {
    const noAssociation = { ...row('quake', 'quake', 1), associations: undefined };
    const badNews = row('news', 'news', 1, 'DE', 'map-point');
    const other = row('outage', 'outage', 2);
    expect(correlateSituation([noAssociation, badNews, other], NOW).groups).toEqual([]);
  });
  it('excludes routine observations, unknown, future and older-than-seven-day timestamps', () => {
    const events = [row('new', 'quake', 1), row('bgp','bgp',1), row('weather','weather',1), row('port','chokepoint',1),
      row('vessel','vessel',1), row('space','space',1), row('future','outage',-1), row('old','outage',169),
      { ...row('unknown','outage',1), time: null }, { ...row('nan','outage',1), time: NaN }];
    expect(correlateSituation(events, NOW,72).groups).toEqual([]);
    expect(correlateSituation(events, NOW,72).eligibleObservations).toBe(1);
  });
  it('includes exact boundary but never extends a group by transitive chaining', () => {
    const events = [row('a','quake',1), row('b','outage',7), row('c','gdacs',13), row('d','news',19)];
    const r = correlateSituation(events,NOW,6);
    expect(r.groups).toHaveLength(2);
    expect(r.groups.every(g => g.last - g.first <= 6*H)).toBe(true);
    expect(r.groups.flatMap(g => g.evidence.map(e => e.event.id))).toEqual(['a','b','c','d']);
  });
  it('skips unmatched newer windows to recover older valid associations', () => {
    const r = correlateSituation([row('solo','quake',1),row('b','news',30),row('c','outage',31)],NOW,6);
    expect(r.groups).toHaveLength(1);
    expect(r.groups[0].evidence.map(e => e.event.id)).toEqual(['b','c']);
  });
  it('deduplicates IDs and produces deterministic ordering for shuffled input', () => {
    const events = [row('same','quake',2),row('same','quake',1),row('outage','outage',2),row('news','news',2)];
    const r = correlateSituation(events,NOW);
    expect(r.groups[0].count).toBe(3);
    expect(correlateSituation([...events].reverse(),NOW)).toEqual(r);
  });
  it('keeps multiple explicit countries separate and filters selected country', () => {
    const a = row('shared','outage',2);
    a.associations!.push({cc:'FR',basis:'source-location-code'});
    const events = [a,row('de','quake',1),row('fr','gdacs',1,'FR')];
    expect(correlateSituation(events,NOW).totalGroups).toBe(2);
    expect(correlateSituation(events,NOW,24,'fr').groups.map(g=>g.country)).toEqual(['FR']);
    expect(correlateSituation(events,NOW).eligibleObservations).toBe(3);
  });
  it('includes one representative per feed before clipping large evidence sets', () => {
    const events = [...Array.from({length:30},(_,i)=>row('q'+i,'quake',i/100)),row('o','outage',2),row('n','news',3)];
    const g = correlateSituation(events,NOW).groups[0];
    expect(g.count).toBe(32);
    expect(g.evidence).toHaveLength(CORRELATION_EVIDENCE_LIMIT);
    expect(new Set(g.evidence.map(e=>e.source))).toEqual(new Set(g.sources));
  });
  it('reports uncapped count while limiting display windows', () => {
    const events = Array.from({length:15},(_,i)=>[row('q'+i,'quake',i*10),row('o'+i,'outage',i*10+1)]).flat();
    const r = correlateSituation(events,NOW,6);
    expect(r.groups).toHaveLength(CORRELATION_LIMIT);
    expect(r.totalGroups).toBe(15);
  });
});

describe('reference scan parity', () => {
  it('matches a simple reference implementation in 1000 deterministic randomized cases', () => {
    let seed = 679;
    const random = () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed / 4294967296;
    };
    const sources = ['quake','outage','gdacs','news','eonet'] as const;
    const windows = [6,24,72] as const;
    for (let i = 0; i < 1000; i++) {
      const window = windows[i % windows.length];
      let remaining = Array.from({ length: Math.floor(random() * 90) }, (_, j) =>
        row('e' + j, sources[Math.floor(random() * sources.length)], Math.floor(random() * 168)));
      const actual = correlateSituation(remaining, NOW, window);
      remaining = [...remaining].sort((a,b) => b.time! - a.time! ||
        a.source.localeCompare(b.source) || a.id.localeCompare(b.id));
      const expected: number[][] = [];
      while (remaining.length) {
        const chunk = remaining.filter(item => remaining[0].time! - item.time! <= window * H);
        if (new Set(chunk.map(item => item.source)).size >= 2) {
          expected.push([chunk.at(-1)!.time!, chunk[0].time!, chunk.length]);
          remaining = remaining.slice(chunk.length);
        } else {
          remaining.shift();
        }
      }
      expect(actual.totalGroups).toBe(expected.length);
      expect(actual.groups.map(group => [group.first,group.last,group.count]))
        .toEqual(expected.slice(0,CORRELATION_LIMIT));
    }
  });
});
