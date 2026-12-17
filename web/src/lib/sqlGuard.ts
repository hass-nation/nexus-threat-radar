// Local SQL console guard. DuckDB-Wasm runs in this tab; the console only
// accepts read-only analytical statements so the loaded buffer cannot be
// mutated through the UI.
export const READ_ONLY_KEYWORDS = [
  'select',
  'with',
  'describe',
  'explain',
  'show',
  'pragma',
  'summarize',
  'from',
  'values',
  'table',
];

/** Strip leading whitespace and SQL comments, then check the statement head. */
export function readOnlySqlError(sql: string): string | null {
  const stripped = sql
    .replace(/^(?:\s*(?:--[^\n]*\n|\/\*[\s\S]*?\*\/))*\s*/g, '')
    .trim();
  if (!stripped) return 'ENTER A SQL QUERY';
  const first = (stripped.match(/^([a-z]+)/i)?.[1] ?? '').toLowerCase();
  if (!READ_ONLY_KEYWORDS.includes(first)) {
    return 'LOCAL CONSOLE ACCEPTS READ-ONLY ANALYTICAL QUERIES ONLY (SELECT / WITH / DESCRIBE / EXPLAIN / SUMMARIZE).';
  }
  return null;
}
