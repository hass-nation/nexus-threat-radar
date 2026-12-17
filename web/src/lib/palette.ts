// Tiny fuzzy matcher for the command palette (no dependency).

export interface PaletteCandidate {
  label: string;
  group?: string;
  keywords?: string;
  hint?: string;
}

export interface PaletteAction extends PaletteCandidate {
  id: string;
  run: () => void;
  accent?: 'green' | 'amber' | 'red';
  confirmLabel?: string;
}

/**
 * Returns a positive score when all query characters appear in order in the
 * candidate text, otherwise 0. Contiguous, prefix and word-boundary matches
 * score higher so that "globe reset" ranks "Reset globe camera" sensibly.
 */
export function fuzzyScore(query: string, text: string): number {
  const q = query.trim().toLowerCase();
  const t = text.toLowerCase();
  if (!q) return 1;
  const direct = t.indexOf(q);
  if (direct !== -1) {
    return 200 - direct + (direct === 0 ? 60 : 0);
  }
  let score = 0;
  let ti = 0;
  let lastMatch = -2;
  let consecutive = 0;
  for (let qi = 0; qi < q.length; qi += 1) {
    const needle = q[qi];
    if (needle === ' ') {
      consecutive = 0;
      continue;
    }
    const found = t.indexOf(needle, ti);
    if (found === -1) return 0;
    const gap = found - lastMatch;
    if (found === lastMatch + 1) {
      consecutive += 1;
      score += 8 + consecutive * 3;
    } else {
      consecutive = 0;
      score += 2;
      const prev = found > 0 ? t[found - 1] : ' ';
      if (/[\s\-_/·:]/.test(prev)) score += 6;
    }
    lastMatch = found;
    ti = found + 1;
  }
  return score;
}

/** Filter and rank actions, preserving declaration order on equal scores. */
export function filterActions<T extends PaletteCandidate>(actions: T[], query: string): T[] {
  const q = query.trim();
  if (!q) return [...actions];
  return actions
    .map((action, index) => {
      const labelScore = fuzzyScore(q, action.label);
      const haystack = `${action.group ?? ''} ${action.keywords ?? ''}`;
      const metaScore = fuzzyScore(q, haystack) * 0.45;
      return { action, index, score: Math.max(labelScore, metaScore) };
    })
    .filter((entry) => entry.score > 0)
    .sort((a, b) => b.score - a.score || a.index - b.index)
    .map((entry) => entry.action);
}
