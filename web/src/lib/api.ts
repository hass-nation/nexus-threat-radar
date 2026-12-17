// Gateway HTTP client. Only documented endpoints from docs/architecture.md §6.

import { normalizeOverview } from './format';
import type { GatewayMeta, Health, Overview, ReplayResponse } from './types';

export const API_BASE = (import.meta.env.VITE_GATEWAY_BASE || '/api/v1').replace(/\/+$/, '');

export class ApiError extends Error {
  status: number;
  constructor(message: string, status = 0) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
  }
}

function describeError(error: unknown): string {
  if (error instanceof DOMException && error.name === 'AbortError') return 'request timed out';
  if (error instanceof Error) return error.message;
  return String(error);
}

async function requestJson<T>(path: string, timeoutMs = 12_000): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let response: Response;
  try {
    response = await fetch(`${API_BASE}${path}`, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      cache: 'no-store',
      signal: controller.signal,
    });
  } catch (error) {
    throw new ApiError(`gateway unreachable: ${describeError(error)}`, 0);
  } finally {
    clearTimeout(timer);
  }

  const text = await response.text();
  if (!response.ok) {
    let message = text.slice(0, 240) || `HTTP ${response.status}`;
    try {
      const parsed = JSON.parse(text) as { error?: string; message?: string };
      if (parsed.error) message = parsed.error;
      else if (parsed.message) message = parsed.message;
    } catch {
      // Non-JSON error body (e.g. a static host's HTML 404 page on GitHub
      // Pages): summarise instead of dumping raw markup into the banner.
      if (/^\s*</.test(text)) {
        message =
          'gateway returned a non-JSON response — point VITE_GATEWAY_BASE at the Zig gateway (127.0.0.1:8080) for live data';
      }
    }
    throw new ApiError(`HTTP ${response.status}: ${message}`, response.status);
  }

  try {
    return JSON.parse(text) as T;
  } catch {
    throw new ApiError('gateway returned invalid JSON', response.status);
  }
}

export async function getOverview(): Promise<Overview> {
  return normalizeOverview(await requestJson<unknown>('/overview'));
}

export async function getHealth(): Promise<Health> {
  return requestJson<Health>('/health', 5000);
}

export async function getMeta(): Promise<GatewayMeta> {
  return requestJson<GatewayMeta>('/meta', 5000);
}

export async function getReplay(from: number, to: number, limit = 500): Promise<ReplayResponse> {
  const params = new URLSearchParams({
    from: String(Math.trunc(from)),
    to: String(Math.trunc(to)),
    limit: String(Math.trunc(limit)),
  });
  const raw = await requestJson<ReplayResponse>(`/replay?${params.toString()}`, 15_000);
  const rows = Array.isArray(raw.rows) ? raw.rows : [];
  const prepared = rows
    .map((row) => ({
      kind: String(row?.kind ?? ''),
      scope: String(row?.scope ?? ''),
      observed_at: Number(row?.observed_at),
      fetched_at: Number(row?.fetched_at),
      payload: row?.payload,
    }))
    .filter((row) => row.kind && Number.isFinite(row.fetched_at))
    .sort((a, b) => a.fetched_at - b.fetched_at);
  return {
    from: Number.isFinite(Number(raw.from)) ? Number(raw.from) : from,
    to: Number.isFinite(Number(raw.to)) ? Number(raw.to) : to,
    count: Number.isFinite(Number(raw.count)) ? Number(raw.count) : prepared.length,
    rows: prepared as ReplayResponse['rows'],
  };
}
