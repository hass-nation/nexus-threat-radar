import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiError, getOverview } from '../src/lib/api';

function stubFetch(status: number, body: string) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => ({
      ok: status >= 200 && status < 300,
      status,
      text: async () => body,
    })),
  );
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('gateway HTTP client errors', () => {
  it('summarises HTML error bodies instead of dumping markup into banners', async () => {
    stubFetch(404, '<!DOCTYPE html><html><head><title>404</title></head><body>Not Found</body></html>');
    const error = await getOverview().catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ApiError);
    expect((error as Error).message).toContain('non-JSON');
    expect((error as Error).message).not.toContain('<!DOCTYPE');
    expect((error as Error).message).not.toContain('<html');
  });

  it('passes through JSON gateway error messages', async () => {
    stubFetch(404, JSON.stringify({ error: 'boom' }));
    await expect(getOverview()).rejects.toThrow('HTTP 404: boom');
  });
});
