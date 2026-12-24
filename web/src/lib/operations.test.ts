import { describe, expect, it } from 'vitest';
import { normalizeOperations, sourceAvailability } from './operations';
const now = 1_798_000_000_000;
const check = (checked_at: number, status: 'ok' | 'error', extra = {}) => ({
  checked_at, outcome: 'written', sources: { fed: {status, last_success_at: checked_at, observed_at: checked_at} }, ...extra,
});
describe('operations', () => {
  it('counts only actual source checks, with absent checks excluded', () => {
    const rows = normalizeOperations({ schema_version:1, checks: [
      check(now-3000,'ok'), check(now-2000,'error'),
      check(now-1000,'ok',{sources:{bbc:{status:'ok'}}}),
    ]}, now);
    expect(sourceAvailability(rows,'fed',now-4000,now)).toMatchObject({successes:1,failures:1,total:2,rate:0.5});
    expect(sourceAvailability(rows,'ecb',now-4000,now).rate).toBeNull();
  });
  it('deduplicates, discards malformed and out-of-window entries, sorts', () => {
    const rows = normalizeOperations({ schema_version:1, checks:[
      check(now,'ok'), check(now-1000,'ok'), check(now,'error'),
      check(now+600_000,'ok'), check(now-15*86_400_000,'ok'), {}, check(now-500,'ok',{outcome:'unknown'}),
    ]}, now);
    expect(rows.map(r=>r.checked_at)).toEqual([now-1000,now]);
    expect(rows[1].sources.fed.status).toBe('error');
  });
  it('treats malformed counts as unknown and rejects unsupported ledgers', () => {
    const rows = normalizeOperations({schema_version:1, checks:[check(now,'ok',{local_configured:10,local_successful:11,published_news:-1})]},now);
    expect(rows[0].local_successful).toBeNull();
    expect(rows[0].published_news).toBeNull();
    expect(()=>normalizeOperations({schema_version:99,checks:[]},now)).toThrow();
  });
});
