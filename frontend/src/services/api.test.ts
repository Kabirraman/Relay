import { afterEach, describe, expect, it, vi } from 'vitest';
import { api } from './api';
afterEach(() => vi.unstubAllGlobals());
describe('telemetry API', () => {
  it('encodes device IDs and passes cancellation signals', async () => {
    const fetcher = vi.fn().mockResolvedValue(new Response('[]'));
    vi.stubGlobal('fetch', fetcher);
    const signal = new AbortController().signal;
    await expect(api.aggregates('a/b ?', 1, signal)).resolves.toEqual([]);
    expect(fetcher).toHaveBeenCalledWith(
      '/api/devices/a%2Fb%20%3F/aggregates?hours=1',
      expect.objectContaining({ signal }),
    );
  });
  it('rejects unsuccessful HTTP responses', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('', { status: 503 })));
    await expect(api.stats()).rejects.toThrow('503');
  });
  it('rejects unexpected response contracts before rendering', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('{"temperature":12}')));
    await expect(api.devices()).rejects.toThrow('Unexpected API response');
  });
});
