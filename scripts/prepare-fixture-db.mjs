#!/usr/bin/env node
// Prepares the isolated `nexus_it` database used only by the synthetic fixture
// integration test. The target database name is fixed; this script refuses to
// create fixture tables in the production `nexus` database.
//
// Usage: node scripts/prepare-fixture-db.mjs
// Env:   NEXUS_CLICKHOUSE_URL      (default http://127.0.0.1:8123)
//        NEXUS_CLICKHOUSE_USER     (default "default")
//        NEXUS_CLICKHOUSE_PASSWORD (default empty)

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const CLICKHOUSE_URL = (process.env.NEXUS_CLICKHOUSE_URL ?? 'http://127.0.0.1:8123').replace(/\/+$/, '');
const CLICKHOUSE_USER = process.env.NEXUS_CLICKHOUSE_USER ?? 'default';
const CLICKHOUSE_PASSWORD = process.env.NEXUS_CLICKHOUSE_PASSWORD ?? '';
const TARGET_DB = 'nexus_it';

if (process.argv.includes('--help') || process.argv.includes('-h')) {
  console.log(
    'Usage: node scripts/prepare-fixture-db.mjs\n\n' +
      'Drops and recreates the isolated ClickHouse database nexus_it from ops/clickhouse/init.sql. ' +
      'The production database nexus is never modified by this script.',
  );
  process.exit(0);
}

const sqlFile = fileURLToPath(new URL('../ops/clickhouse/init.sql', import.meta.url));
const raw = readFileSync(sqlFile, 'utf8');
const statements = raw
  .split(/\r?\n/)
  .filter((line) => !line.trim().startsWith('--'))
  .join('\n')
  .split(';')
  .map((statement) => statement.trim())
  .filter(Boolean);

async function clickhouse(sql) {
  const headers = {};
  if (CLICKHOUSE_USER) headers['X-ClickHouse-User'] = CLICKHOUSE_USER;
  if (CLICKHOUSE_PASSWORD) headers['X-ClickHouse-Key'] = CLICKHOUSE_PASSWORD;
  const res = await fetch(`${CLICKHOUSE_URL}/?database=default`, { method: 'POST', headers, body: sql });
  const text = await res.text();
  if (!res.ok) {
    throw new Error(`ClickHouse HTTP ${res.status} for "${sql.slice(0, 60)}": ${text.replace(/\s+/g, ' ').slice(0, 400)}`);
  }
  return text;
}

if (statements.length === 0) throw new Error('ops/clickhouse/init.sql has no statements');

await clickhouse(`DROP DATABASE IF EXISTS ${TARGET_DB}`);
let applied = 0;
for (const statement of statements) {
  let target;
  if (/^CREATE DATABASE IF NOT EXISTS nexus$/i.test(statement)) {
    target = statement.replace(/nexus$/i, TARGET_DB);
  } else if (/^CREATE TABLE IF NOT EXISTS nexus\./i.test(statement)) {
    target = statement.replace(/^CREATE TABLE IF NOT EXISTS nexus\./i, `CREATE TABLE IF NOT EXISTS ${TARGET_DB}.`);
  } else {
    throw new Error(`Unexpected statement in ops/clickhouse/init.sql: ${statement.slice(0, 80)}`);
  }
  if (/\bnexus\s*\./i.test(target)) {
    throw new Error('Refusing an un-rewritten reference to the production nexus database');
  }
  await clickhouse(target);
  applied += 1;
}

const tableCount = (await clickhouse(`SELECT count() FROM system.tables WHERE database = '${TARGET_DB}'`)).trim();
console.log(
  `Prepared isolated fixture database ${TARGET_DB}: ${applied} statements applied, ${tableCount} tables. ` +
    'The production database nexus was not modified by this script.',
);
