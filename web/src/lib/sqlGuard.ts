// Local SQL console guard. DuckDB-Wasm runs in this tab; the console only
// accepts a single read-only analytical statement so the loaded buffer cannot
// be mutated through the UI. DuckDB's `conn.query` executes every statement in
// its input, so checking only the first keyword is not enough: the guard also
// rejects multiple statements and write keywords anywhere in the code (for
// example `WITH … INSERT` or `EXPLAIN ANALYZE DELETE`, which execute).
export const READ_ONLY_KEYWORDS = [
  'select',
  'with',
  'describe',
  'explain',
  'show',
  'summarize',
  'from',
  'values',
  'table',
];

/** Keywords that modify data, schema, settings or the environment. */
export const FORBIDDEN_KEYWORDS = [
  'alter',
  'attach',
  'call',
  'checkpoint',
  'copy',
  'create',
  'delete',
  'detach',
  'drop',
  'export',
  'import',
  'insert',
  'install',
  'load',
  'merge',
  'pragma',
  'truncate',
  'update',
  'vacuum',
];

const REJECT_MESSAGE =
  'LOCAL CONSOLE ACCEPTS READ-ONLY ANALYTICAL QUERIES ONLY (SELECT / WITH / DESCRIBE / EXPLAIN / SUMMARIZE).';

/**
 * Replace string literals, quoted identifiers and comments with spaces so the
 * remaining text contains only SQL keywords, identifiers and punctuation.
 * Returns null for an unterminated literal or comment.
 */
export function maskSqlLiterals(sql: string): string | null {
  let out = '';
  let i = 0;
  while (i < sql.length) {
    const c = sql[i];
    const next = sql[i + 1];
    if (c === '-' && next === '-') {
      const end = sql.indexOf('\n', i);
      const stop = end === -1 ? sql.length : end;
      out += ' '.repeat(stop - i);
      i = stop;
    } else if (c === '/' && next === '*') {
      const end = sql.indexOf('*/', i + 2);
      if (end === -1) return null;
      out += ' '.repeat(end + 2 - i);
      i = end + 2;
    } else if (c === "'" || c === '"') {
      // SQL escapes a quote inside a literal by doubling it.
      let j = i + 1;
      for (;;) {
        if (j >= sql.length) return null;
        if (sql[j] === c) {
          if (sql[j + 1] === c) {
            j += 2;
            continue;
          }
          break;
        }
        j += 1;
      }
      out += ' '.repeat(j + 1 - i);
      i = j + 1;
    } else {
      out += c;
      i += 1;
    }
  }
  return out;
}

/** Return an operator-facing error, or null when the statement may run. */
export function readOnlySqlError(sql: string): string | null {
  const masked = maskSqlLiterals(sql);
  if (masked === null) return 'UNTERMINATED STRING, IDENTIFIER OR COMMENT';
  // A single trailing semicolon is fine; any other one starts a new statement.
  const code = masked.trim().replace(/;\s*$/, '');
  if (!code) return 'ENTER A SQL QUERY';
  if (code.includes(';')) return 'LOCAL CONSOLE RUNS ONE STATEMENT AT A TIME.';
  const words = code.toLowerCase().match(/[a-z_][a-z0-9_]*/g) ?? [];
  if (!READ_ONLY_KEYWORDS.includes(words[0] ?? '')) return REJECT_MESSAGE;
  if (words.some((word) => FORBIDDEN_KEYWORDS.includes(word))) return REJECT_MESSAGE;
  return null;
}
