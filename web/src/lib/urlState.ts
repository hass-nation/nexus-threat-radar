/**
 * Shareable deep-link state for the static NEXUS terminal.
 *
 * The selected country and the open intelligence tab are encoded in the query
 * string (`?country=DE&tab=news`) so a view can be copied and reopened without
 * a backend. All helpers are pure and never throw on malformed input.
 */

export const RIGHT_TABS = [
  'ddos',
  'outages',
  'bgp',
  'country',
  'provenance',
  'news',
  'maritime',
  'markets',
] as const;

export type RightTab = (typeof RIGHT_TABS)[number];

export interface UrlState {
  country: string | null;
  tab: RightTab | null;
}

const COUNTRY_RE = /^[A-Za-z]{2}$/;

function isRightTab(value: string): value is RightTab {
  return (RIGHT_TABS as readonly string[]).includes(value);
}

/** Parse `country` and `tab` from a query string. Invalid values become null. */
export function parseUrlState(search: string): UrlState {
  let params: URLSearchParams;
  try {
    params = new URLSearchParams(search ?? '');
  } catch {
    return { country: null, tab: null };
  }

  const rawCountry = (params.get('country') ?? '').trim();
  const country = COUNTRY_RE.test(rawCountry) ? rawCountry.toUpperCase() : null;

  const rawTab = (params.get('tab') ?? '').trim().toLowerCase();
  const tab = isRightTab(rawTab) ? rawTab : null;

  return { country, tab };
}

/**
 * Build a query string that carries the given state while keeping any
 * unrelated parameters from `currentSearch`. Returns '' when no parameters
 * remain, otherwise a string that starts with '?'.
 */
export function buildUrlSearch(
  state: { country: string | null; tab: RightTab | null },
  currentSearch = '',
): string {
  const params = new URLSearchParams(currentSearch ?? '');

  const rawCountry = (state.country ?? '').trim();
  if (COUNTRY_RE.test(rawCountry)) {
    params.set('country', rawCountry.toUpperCase());
  } else {
    params.delete('country');
  }

  const rawTab = (state.tab ?? '').trim().toLowerCase();
  if (isRightTab(rawTab)) {
    params.set('tab', rawTab);
  } else {
    params.delete('tab');
  }

  const query = params.toString();
  return query ? `?${query}` : '';
}
