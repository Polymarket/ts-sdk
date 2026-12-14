import { afterEach, expect, it, vi } from 'vitest';
import { AuthenticatedServiceClient } from './AuthenticatedServiceClient';
import { ServiceClient } from './ServiceClient';

const prepare = async () => ({});

const root = 'https://offline.invalid/prefix';
afterEach(() => vi.useRealTimers());

it.each([
  'post',
  'put',
] as const)('re-resolves combined headers once and preserves the exact %s request on replay', async (method) => {
  const params = new URLSearchParams({ original: 'value' });
  const json = { original: 'value' };
  let token = 'before';
  const seen: Request[] = [];
  const refreshToken = vi.fn(async () => {
    token = 'after';
    params.set('original', 'changed');
    json.original = 'changed';
  });
  const service = new AuthenticatedServiceClient(
    {
      root,
      headers: { 'x-config': 'configured' },
      resolveHeaders: async (request) => {
        expect(request.path).toBe('/private');
        expect(request.json).toEqual({ original: 'value' });
        return { 'x-app': 'application' };
      },
      fetch: async (input, init) => {
        seen.push(new Request(input, init));
        return seen.length === 1
          ? Response.json({ code: 'expired_access_token' }, { status: 401 })
          : Response.json('accepted');
      },
    },
    {
      prepare: async () => ({ headers: { authorization: `Bearer ${token}` } }),
      refresh: refreshToken,
    },
  );
  await expect(service[method](`/private?${params}`, { json })).resolves.toBe(
    'accepted',
  );
  expect(refreshToken).toHaveBeenCalledTimes(1);
  expect(seen.map((request) => request.headers.get('authorization'))).toEqual([
    'Bearer before',
    'Bearer after',
  ]);
  for (const request of seen) {
    expect(request.method).toBe(method.toUpperCase());
    expect(request.url).toBe(`${root}/private?original=value`);
    expect(await request.json()).toEqual({ original: 'value' });
    expect(request.headers.get('x-config')).toBe('configured');
    expect(request.headers.get('x-app')).toBe('application');
  }
});

it('replays an expired-token response once and preserves a second rejection', async () => {
  const refreshToken = vi.fn(async () => {});
  const fetch = vi.fn(async () =>
    Response.json(
      { code: 'expired_access_token', message: 'rejected' },
      { status: 401 },
    ),
  );
  const service = new AuthenticatedServiceClient(
    { root, fetch },
    { prepare, refresh: refreshToken },
  );
  await expect(service.get('/private')).rejects.toMatchObject({
    status: 401,
    code: 'expired_access_token',
  });
  expect(refreshToken).toHaveBeenCalledTimes(1);
  expect(fetch).toHaveBeenCalledTimes(2);
});

it.each([
  'headers',
  'refresh',
])('cancels a stalled %s callback without dispatching a late replay', async (stage) => {
  const entered = Promise.withResolvers<void>();
  const stalled = Promise.withResolvers<void>();
  const controller = new AbortController();
  const waitAt = async (callback: string) => {
    if (stage === callback) {
      entered.resolve();
      await stalled.promise;
    }
  };
  const fetch = vi.fn(async () =>
    Response.json({ code: 'expired_access_token' }, { status: 401 }),
  );
  const service = new AuthenticatedServiceClient(
    {
      root,
      fetch,
      resolveHeaders: async () => {
        await waitAt('headers');
        return {};
      },
    },
    { prepare, refresh: async () => waitAt('refresh') },
  );
  const rejected = expect(
    service.get('/private', { signal: controller.signal }),
  ).rejects.toMatchObject({ name: 'RequestAbortedError' });
  await entered.promise;
  controller.abort();
  await rejected;
  stalled.resolve();
  await Promise.resolve();
  expect(fetch).toHaveBeenCalledTimes(stage === 'headers' ? 0 : 1);
});

it.each([
  ['json', 401, 'invalid_refresh_token'],
  ['raw', 401, 'invalid_refresh_token'],
  ['json', 401, 'invalid_api_key'],
  ['json', 503, 'identity_provider_unavailable'],
] as const)('preserves the access rejection only for an invalid refresh token (%s, %s, %s)', async (responseType, status, code) => {
  const original = { code: 'expired_access_token', message: 'Access expired' };
  const fetch = vi.fn(async (input: RequestInfo | URL) =>
    new Request(input).url.endsWith('/v1/auth/refresh')
      ? Response.json({ code, message: 'Refresh rejected' }, { status })
      : Response.json(original, { status: 401 }),
  );
  const authApi = new ServiceClient({ root, fetch });
  const refreshToken = vi.fn(async () => {
    await authApi.post('/v1/auth/refresh', {
      json: { refresh_token: 'synthetic' },
    });
  });
  const service = new AuthenticatedServiceClient(
    { root, fetch },
    { prepare, refresh: refreshToken },
  );
  if (responseType === 'raw') {
    const response = await service.get('/private', { responseType });
    expect(response.status).toBe(401);
    await expect(response.json()).resolves.toEqual(original);
  } else {
    await expect(service.get('/private')).rejects.toMatchObject({
      status,
      code: code === 'invalid_refresh_token' ? original.code : code,
    });
  }
  expect(refreshToken).toHaveBeenCalledTimes(1);
  expect(fetch).toHaveBeenCalledTimes(2);
});

it('excludes header and refresh waits from the per-attempt HTTP timeout', async () => {
  vi.useFakeTimers();
  const headers = Promise.withResolvers<HeadersInit>();
  const refreshed = Promise.withResolvers<void>();
  const fetch = vi.fn(async () =>
    fetch.mock.calls.length === 1
      ? Response.json({ code: 'expired_access_token' }, { status: 401 })
      : Response.json('accepted'),
  );
  const service = new AuthenticatedServiceClient(
    {
      root,
      fetch,
      resolveHeaders: () => headers.promise,
    },
    { prepare, refresh: () => refreshed.promise },
  );
  const pending = service.get('/private', { timeout: 50 });
  await vi.advanceTimersByTimeAsync(1_000);
  expect(fetch).not.toHaveBeenCalled();
  headers.resolve({});
  await vi.advanceTimersByTimeAsync(1_000);
  expect(fetch).toHaveBeenCalledTimes(1);
  refreshed.resolve();
  await expect(pending).resolves.toBe('accepted');
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(vi.getTimerCount()).toBe(0);
});

it('applies the HTTP timeout to the replay attempt and removes its timer', async () => {
  vi.useFakeTimers();
  const fetch = vi.fn(async () =>
    fetch.mock.calls.length === 1
      ? Response.json({ code: 'expired_access_token' }, { status: 401 })
      : new Promise<Response>(() => {}),
  );
  const service = new AuthenticatedServiceClient(
    {
      root,
      fetch,
    },
    { prepare, refresh: async () => {} },
  );
  const rejected = expect(
    service.get('/private', { timeout: 50 }),
  ).rejects.toMatchObject({
    name: 'TransportError',
    cause: { name: 'TimeoutError' },
  });
  await vi.advanceTimersByTimeAsync(50);
  await rejected;
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(vi.getTimerCount()).toBe(0);
});

it('preserves serialized JSON bytes without rounding numbers on dispatch or replay', async () => {
  const rawJSON: (value: string) => unknown = Reflect.get(JSON, 'rawJSON');
  const json = { nonce: rawJSON('9007199254740993') };
  const expected = JSON.stringify(json);
  const bodies: string[] = [];
  const service = new AuthenticatedServiceClient(
    {
      root,
      resolveHeaders: async (request) => {
        expect(request.body).toBe(expected);
        return {};
      },
      fetch: async (input) => {
        bodies.push(await new Request(input).text());
        return bodies.length === 1
          ? Response.json({ code: 'expired_access_token' }, { status: 401 })
          : Response.json(true);
      },
    },
    { prepare, refresh: async () => {} },
  );
  await service.post('/private', { json });
  expect(bodies).toEqual([expected, expected]);
});

it.each([
  'get',
  'post',
] as const)('preserves per-call retries for %s', async (method) => {
  const fetch = vi
    .fn(async () => Response.json('accepted'))
    .mockRejectedValueOnce(new TypeError('Network request failed'));
  const service = new AuthenticatedServiceClient(
    {
      root,
      fetch,
    },
    { prepare, refresh: async () => {} },
  );
  const pending =
    method === 'post'
      ? service.post('/batch', { retries: 1, json: ['1'] })
      : service.get('/batch', { retries: 1 });
  await expect(pending).resolves.toBe('accepted');
  expect(fetch).toHaveBeenCalledTimes(2);
});

it.each([
  '/command',
  '/v1/auth/session',
])('does not retry workflow GET %s with retries set to 0', async (path) => {
  const fetch = vi
    .fn(async () => Response.json('accepted'))
    .mockRejectedValueOnce(new TypeError('Network request failed'));
  const refreshToken = vi.fn(async () => {});
  const service = new AuthenticatedServiceClient(
    { root, fetch },
    { prepare, refresh: refreshToken },
  );
  const options = { retries: 0, responseType: 'json' as const };

  await expect(service.get(path, options)).rejects.toMatchObject({
    name: 'TransportError',
    cause: { message: 'Network request failed' },
  });
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(refreshToken).not.toHaveBeenCalled();
});

it.each([
  'get',
  'post',
] as const)('does not spend the %s retry budget on HTTP timeouts', async (method) => {
  vi.useFakeTimers();
  const fetch = vi.fn(async () => new Promise<Response>(() => {}));
  const service = new AuthenticatedServiceClient(
    {
      root,
      fetch,
    },
    { prepare, refresh: async () => {} },
  );
  const options = { retries: 1, timeout: 50 };
  const pending =
    method === 'post'
      ? service.post('/batch', options)
      : service.get('/batch', options);
  const rejected = expect(pending).rejects.toMatchObject({
    name: 'TransportError',
    cause: { name: 'TimeoutError' },
  });
  await vi.advanceTimersByTimeAsync(1_000);
  await rejected;
  expect(fetch).toHaveBeenCalledTimes(1);
});

it('shares the network retry budget across an authenticated replay', async () => {
  const limited = () =>
    Response.json({}, { status: 429, headers: { 'Retry-After': '0' } });
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(limited())
    .mockResolvedValueOnce(
      Response.json({ code: 'expired_access_token' }, { status: 401 }),
    )
    .mockResolvedValueOnce(limited());
  const refresh = vi.fn(async () => {});
  const service = new AuthenticatedServiceClient(
    { root, fetch },
    { prepare, refresh },
  );
  await expect(service.get('/private', { retries: 1 })).rejects.toMatchObject({
    name: 'RateLimitError',
  });
  expect(fetch).toHaveBeenCalledTimes(3);
  expect(refresh).toHaveBeenCalledOnce();
});
