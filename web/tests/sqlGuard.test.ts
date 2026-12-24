import { describe, expect, it } from 'vitest';
import { DEFAULT_SQL_QUERY, SQL_PRESETS } from '../src/lib/duckdb';
import { maskSqlLiterals, readOnlySqlError } from '../src/lib/sqlGuard';

describe('read-only SQL guard', () => {
  it('accepts the built-in default and preset queries', () => {
    expect(readOnlySqlError(DEFAULT_SQL_QUERY)).toBeNull();
    for (const preset of SQL_PRESETS) expect(readOnlySqlError(preset.sql), preset.label).toBeNull();
  });

  it('accepts one statement with an optional trailing semicolon', () => {
    expect(readOnlySqlError('SELECT 1;')).toBeNull();
    expect(readOnlySqlError('SELECT 1;  -- done\n')).toBeNull();
    expect(readOnlySqlError("SELECT replace(name, 'a', 'b') FROM series")).toBeNull();
  });

  it('ignores semicolons and keywords inside literals, identifiers and comments', () => {
    expect(readOnlySqlError("SELECT 'a; DROP TABLE x' AS s")).toBeNull();
    expect(readOnlySqlError("SELECT 'it''s; fine' AS s")).toBeNull();
    expect(readOnlySqlError('SELECT "delete" FROM t')).toBeNull();
    expect(readOnlySqlError('SELECT 1 /* ; insert */')).toBeNull();
  });

  it('rejects multiple statements', () => {
    expect(readOnlySqlError('SELECT 1; DROP TABLE snapshots')).toContain('ONE STATEMENT');
    expect(readOnlySqlError('select 1; delete from series_points')).toContain('ONE STATEMENT');
    expect(readOnlySqlError('SELECT 1;;')).toContain('ONE STATEMENT');
  });

  it('rejects write keywords hidden behind a read-only first keyword', () => {
    expect(readOnlySqlError('WITH x AS (SELECT 1) INSERT INTO t SELECT * FROM x')).toContain('READ-ONLY');
    expect(readOnlySqlError('EXPLAIN ANALYZE DELETE FROM series_points')).toContain('READ-ONLY');
    expect(readOnlySqlError('EXPLAIN ANALYZE UPDATE t SET v = 0')).toContain('READ-ONLY');
  });

  it('rejects pragma and other non-read statements', () => {
    expect(readOnlySqlError('PRAGMA enable_external_access=true')).toContain('READ-ONLY');
    expect(readOnlySqlError('SET threads = 1')).toContain('READ-ONLY');
    expect(readOnlySqlError("ATTACH 'x.db'")).toContain('READ-ONLY');
  });

  it('rejects unterminated literals and comments', () => {
    expect(readOnlySqlError("SELECT 'open")).toContain('UNTERMINATED');
    expect(readOnlySqlError('SELECT 1 /* open')).toContain('UNTERMINATED');
    expect(maskSqlLiterals("a 'b' c")).toBe('a     c');
  });
});
