import type {
  AccessTokenResponse,
  BearerCredentials,
  IssuedIdentity,
  TokenResponse,
} from '@polymarket/bindings';
import { expectEvmAddress } from '@polymarket/types';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  RateLimitError,
  RequestRejectedError,
  TransportError,
  UnexpectedResponseError,
} from './errors';
import { createBearerSession } from './session';
import { SessionRenewal } from './session-renewal';

const unusedRequests = {
  bind: () => expect.unreachable('Unexpected wallet bind'),
  logout: () => expect.unreachable('Unexpected logout'),
};

const signer = expectEvmAddress('0x0000000000000000000000000000000000000001');
const wallet = expectEvmAddress('0x0000000000000000000000000000000000000002');
const identity = { signer };
const boundIdentity = { signer, wallet, walletType: 3 } as const;

function tokens(sequence = 0): BearerCredentials {
  return {
    accessToken: `access-${sequence}`,
    refreshToken: `refresh-${sequence}`,
  };
}
function issue(
  pair: BearerCredentials,
  expiresIn = 900,
  issuedIdentity: IssuedIdentity = identity,
): TokenResponse {
  return { ...pair, expiresIn, identity: issuedIdentity };
}
afterEach(() => vi.useRealTimers());

describe('SessionRenewal', () => {
  it('retries transient failures before reporting the outage and scheduling a later attempt', async () => {
    vi.useFakeTimers();
    const unavailable = new TransportError('Unavailable');
    const refresh = vi
      .fn<() => Promise<void>>()
      .mockRejectedValueOnce(unavailable)
      .mockRejectedValueOnce(
        new RequestRejectedError('Unavailable', { status: 503 }),
      )
      .mockRejectedValueOnce(unavailable)
      .mockResolvedValueOnce(undefined);
    const onRefreshFailed = vi.fn();
    const ended = vi.fn();
    const renewal: SessionRenewal = new SessionRenewal(
      () => renewal.run(refresh),
      onRefreshFailed,
    );
    renewal.onEnd(ended);
    try {
      renewal.schedule(Date.now() + 90_000);
      await vi.advanceTimersByTimeAsync(59_999);
      expect(refresh).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      expect(refresh).toHaveBeenCalledOnce();
      await vi.advanceTimersByTimeAsync(250);
      expect(refresh).toHaveBeenCalledTimes(2);
      expect(onRefreshFailed).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(500);
      expect(refresh).toHaveBeenCalledTimes(3);
      expect(onRefreshFailed).toHaveBeenCalledExactlyOnceWith(unavailable);
      await vi.advanceTimersByTimeAsync(1_000);
      expect(refresh).toHaveBeenCalledTimes(4);
      expect(renewal.retrying).toBe(false);
      expect(ended).not.toHaveBeenCalled();
    } finally {
      renewal.close();
    }
  });

  it('reports each outage once, resets after success, and reports a final rejection separately', async () => {
    vi.useFakeTimers();
    const outage = new RateLimitError('Unavailable', { retryAfter: 6 });
    const rejected = new RequestRejectedError('Sign in again', { status: 401 });
    const refresh = vi
      .fn<() => Promise<void>>()
      .mockRejectedValueOnce(outage)
      .mockRejectedValueOnce(outage)
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(outage)
      .mockRejectedValueOnce(rejected);
    const onRefreshFailed = vi
      .fn()
      .mockImplementationOnce(() => {
        throw new Error('listener failed');
      })
      .mockRejectedValueOnce(new Error('listener rejected'));
    const renewal: SessionRenewal = new SessionRenewal(
      () => renewal.run(refresh),
      onRefreshFailed,
    );
    try {
      await expect(renewal.run(refresh)).rejects.toBe(outage);
      await vi.advanceTimersByTimeAsync(6_000);
      expect(onRefreshFailed.mock.calls).toEqual([[outage]]);
      await vi.advanceTimersByTimeAsync(6_000);
      expect(renewal.retrying).toBe(false);

      await expect(renewal.run(refresh)).rejects.toBe(outage);
      await vi.advanceTimersByTimeAsync(6_000);
      expect(onRefreshFailed.mock.calls).toEqual([
        [outage],
        [outage],
        [rejected],
      ]);
      expect(() => renewal.assertActive()).toThrow(rejected);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      renewal.close();
    }
  });
});

describe('shared session policy', () => {
  it('shares a scheduled refresh with explicit refresh and request preparation, then publishes the new pair', async () => {
    vi.useFakeTimers();
    const original = tokens();
    const deferred = Promise.withResolvers<TokenResponse>();
    const refresh = vi.fn(() => deferred.promise);
    const changed = vi.fn(async (pair: BearerCredentials) => {
      expect(session.credentials).toEqual(pair);
    });
    const session = createBearerSession(
      { ...unusedRequests, refresh },
      issue(original),
      { onCredentialsChanged: changed },
    );
    await vi.advanceTimersByTimeAsync(870_000);
    const refreshing = session.refresh();
    const preparing = session.prepare();
    const updated = tokens(1);
    deferred.resolve(issue(updated));
    await Promise.all([refreshing, preparing]);
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(session.credentials).toEqual(updated);
    expect(changed).toHaveBeenCalledExactlyOnceWith(updated);
    session.close();
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each([
    'sync',
    'async',
  ])('ignores %s persistence failure without discarding adopted tokens or scheduling', async (kind) => {
    vi.useFakeTimers();
    const updated = tokens(1);
    const session = createBearerSession(
      { ...unusedRequests, refresh: async () => issue(updated) },
      issue(tokens()),
      {
        onCredentialsChanged: () => {
          if (kind === 'sync') throw new Error('storage unavailable');
          return Promise.reject(new Error('storage unavailable'));
        },
      },
    );
    await session.refresh();
    expect(session.credentials).toEqual(updated);
    expect(vi.getTimerCount()).toBe(1);
    session.close();
  });

  it('keeps the current token usable during backoff and adopts the next renewal', async () => {
    vi.useFakeTimers();
    const original = tokens();
    const updated = tokens(1);
    const outage = new RateLimitError('Unavailable', { retryAfter: 6 });
    const refresh = vi
      .fn(async () => issue(updated))
      .mockRejectedValueOnce(outage);
    const changed = vi.fn();
    const session = createBearerSession(
      { ...unusedRequests, refresh },
      issue(original),
      {
        onCredentialsChanged: changed,
      },
    );
    try {
      await expect(session.refresh()).rejects.toBe(outage);
      await expect(session.prepare()).resolves.toEqual({
        headers: { Authorization: `Bearer ${original.accessToken}` },
      });
      expect(refresh).toHaveBeenCalledOnce();
      await vi.advanceTimersByTimeAsync(6_000);
      expect(session.credentials).toEqual(updated);
      expect(changed).toHaveBeenCalledExactlyOnceWith(updated);
    } finally {
      session.close();
    }
  });

  it('ends the session on a definite rejection and still revokes a valid bearer', async () => {
    vi.useFakeTimers();
    const original = tokens();
    const rejection = new RequestRejectedError('Rejected', {
      status: 401,
      code: 'invalid_refresh_token',
    });
    const refresh = vi.fn(async () => {
      throw rejection;
    });
    const failed = vi.fn();
    const revoke = vi.fn(async () => undefined);
    const session = createBearerSession(
      { ...unusedRequests, logout: revoke, refresh },
      issue(original),
    );
    session.onFailure(failed);
    await expect(session.refresh()).rejects.toBe(rejection);
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(failed).toHaveBeenCalledExactlyOnceWith(rejection);
    await expect(session.prepare()).rejects.toBe(rejection);

    await session.logout();
    expect(revoke).toHaveBeenCalledExactlyOnceWith(original.accessToken);
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('schedules renewal from the issued lifetime rather than the local clock', async () => {
    vi.useFakeTimers();
    // The token is opaque. Only the server-supplied lifetime controls renewal.
    vi.setSystemTime(new Date('2030-01-01T12:00:00Z'));
    const original = tokens(0);
    const updated = tokens(1);
    const refresh = vi.fn(async () => issue(updated));
    const session = createBearerSession(
      { ...unusedRequests, refresh },
      issue(original),
    );
    await expect(session.prepare()).resolves.toEqual({
      headers: { Authorization: `Bearer ${original.accessToken}` },
    });
    expect(refresh).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(870_000);
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(session.credentials).toEqual(updated);
    await expect(session.prepare()).resolves.toEqual({
      headers: { Authorization: `Bearer ${updated.accessToken}` },
    });
    session.close();
  });

  it.each([
    'identity',
    'expiry',
  ])('ends the session when renewal returns a changed %s', async (kind) => {
    const original = tokens();
    const changed = vi.fn();
    const bad =
      kind === 'expiry'
        ? issue(tokens(1), 10)
        : issue(tokens(1), 900, {
            signer: expectEvmAddress(
              '0x0000000000000000000000000000000000000003',
            ),
          });
    const session = createBearerSession(
      { ...unusedRequests, refresh: async () => bad },
      issue(original),
      { onCredentialsChanged: changed },
    );
    await expect(session.refresh()).rejects.toBeInstanceOf(
      UnexpectedResponseError,
    );
    expect(session.credentials).toEqual(original);
    expect(changed).not.toHaveBeenCalled();
    await expect(session.prepare()).rejects.toThrow(UnexpectedResponseError);
    session.close();
  });

  it('binds a wallet by adopting the upgraded access token and keeping the refresh token', async () => {
    const original = tokens();
    const upgraded = tokens(1);
    const changed = vi.fn();
    const upgrade = vi.fn(async () => ({
      accessToken: upgraded.accessToken,
      identity: boundIdentity,
      expiresIn: 900,
    }));
    const session = createBearerSession(
      { ...unusedRequests, bind: upgrade, refresh: vi.fn() },
      issue(original),
      { onCredentialsChanged: changed },
    );
    await session.bind(wallet);
    expect(upgrade).toHaveBeenCalledExactlyOnceWith(
      original.accessToken,
      wallet,
      expect.any(AbortSignal),
    );
    const bound = {
      accessToken: upgraded.accessToken,
      refreshToken: original.refreshToken,
    };
    expect(session.credentials).toEqual(bound);
    expect(changed).toHaveBeenCalledExactlyOnceWith(bound);
    await expect(
      session.bind(
        expectEvmAddress('0x0000000000000000000000000000000000000004'),
      ),
    ).rejects.toBeInstanceOf(UnexpectedResponseError);
    session.close();
  });

  it('renews a token close to expiry before the bind and renews a short-lived bound token at once', async () => {
    vi.useFakeTimers();
    const original = tokens(0);
    const renewed = tokens(1);
    const bound = tokens(2);
    const rebound = tokens(3);
    const refresh = vi
      .fn(
        async (): Promise<TokenResponse> => issue(rebound, 900, boundIdentity),
      )
      .mockResolvedValueOnce(issue(renewed));
    const upgrade = vi.fn(async () => ({
      accessToken: bound.accessToken,
      identity: boundIdentity,
      expiresIn: 10,
    }));
    const session = createBearerSession(
      { ...unusedRequests, bind: upgrade, refresh },
      issue(original, 10),
    );
    await session.bind(wallet);
    expect(upgrade).toHaveBeenCalledExactlyOnceWith(
      renewed.accessToken,
      wallet,
      expect.any(AbortSignal),
    );
    expect(session.credentials).toEqual({
      accessToken: bound.accessToken,
      refreshToken: renewed.refreshToken,
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(refresh).toHaveBeenCalledTimes(2);
    await session.prepare();
    expect(session.credentials).toEqual(rebound);
    session.close();
  });

  it('starts a renewal requested during a bind after the bind, with the bound token', async () => {
    const original = tokens();
    const bound = tokens(1);
    const renewed = tokens(2);
    const dispatched = Promise.withResolvers<void>();
    const answer = Promise.withResolvers<AccessTokenResponse>();
    const refresh = vi.fn(async () => issue(renewed, 900, boundIdentity));
    const session = createBearerSession(
      {
        ...unusedRequests,
        bind: () => {
          dispatched.resolve();
          return answer.promise;
        },
        refresh,
      },
      issue(original),
    );
    const binding = session.bind(wallet);
    await dispatched.promise;
    // Two callers ask for a renewal while the bind request is pending.
    const renewals = Promise.all([session.refresh(), session.refresh()]);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(refresh).not.toHaveBeenCalled();
    answer.resolve({
      accessToken: bound.accessToken,
      identity: boundIdentity,
      expiresIn: 900,
    });
    await binding;
    await renewals;
    expect(refresh).toHaveBeenCalledExactlyOnceWith(
      original.refreshToken,
      expect.any(AbortSignal),
    );
    expect(session.credentials).toEqual(renewed);
    expect(session.identity.wallet).toBe(wallet);
    session.close();
  });

  it('gives up a bind that does not finish within the request timeout and renews before it throws', async () => {
    vi.useFakeTimers();
    const original = tokens();
    const renewed = tokens(1);
    const renewal = Promise.withResolvers<TokenResponse>();
    const refresh = vi.fn(() => renewal.promise);
    const session = createBearerSession(
      {
        ...unusedRequests,
        bind: (_accessToken, _wallet, signal) => {
          bindSignal = signal;
          // The answer never completes, and the callback ignores the signal.
          return new Promise<never>(() => undefined);
        },
        refresh,
      },
      issue(original),
    );
    let bindSignal: AbortSignal | undefined;
    const binding = session.bind(wallet);
    let settled = false;
    binding.then(
      () => (settled = true),
      () => (settled = true),
    );
    await vi.advanceTimersByTimeAsync(30_000);
    expect(bindSignal?.aborted).toBe(true);
    // The server may have applied the bind, so the session renews at once.
    expect(refresh).toHaveBeenCalledExactlyOnceWith(
      original.refreshToken,
      expect.any(AbortSignal),
    );
    expect(settled).toBe(false);
    renewal.resolve(issue(renewed, 900, boundIdentity));
    await expect(binding).rejects.toBeInstanceOf(TransportError);
    // The renewal names the wallet that the server bound.
    expect(session.credentials).toEqual(renewed);
    expect(session.identity.wallet).toBe(wallet);
    session.close();
  });

  it('adopts a renewal that carries a wallet bound by another client', async () => {
    const boundElsewhere = tokens(1);
    const changed = vi.fn();
    const session = createBearerSession(
      {
        ...unusedRequests,
        refresh: async () => issue(boundElsewhere, 900, boundIdentity),
      },
      issue(tokens()),
    );
    session.onChange(changed);

    await session.refresh();
    expect(session.credentials).toEqual(boundElsewhere);
    expect(session.identity.wallet).toBe(wallet);
    expect(changed).toHaveBeenCalledExactlyOnceWith(boundElsewhere);
    await session.prepare();
    session.close();
  });

  it('close rejects a started refresh even if the dependency ignores cancellation', async () => {
    const original = tokens();
    const changed = vi.fn();
    const onRefreshFailed = vi.fn();
    const pending = Promise.withResolvers<TokenResponse>();
    const started = Promise.withResolvers<void>();
    const session = createBearerSession(
      {
        ...unusedRequests,
        refresh: () => {
          started.resolve();
          return pending.promise;
        },
      },
      issue(original),
      { onCredentialsChanged: changed, onRefreshFailed },
    );
    const refreshing = session.refresh();
    await started.promise;
    session.close();
    pending.resolve(issue(tokens(1)));
    await expect(refreshing).rejects.toThrow('closed');
    expect(session.credentials).toEqual(original);
    expect(changed).not.toHaveBeenCalled();
    expect(onRefreshFailed).not.toHaveBeenCalled();
  });

  it('cancelling one waiter preserves the refresh shared by other operations', async () => {
    const pending = Promise.withResolvers<TokenResponse>();
    const original = tokens();
    const session = createBearerSession(
      { ...unusedRequests, refresh: () => pending.promise },
      issue(original),
    );
    const abort = new AbortController();
    const other = session.refresh();
    const cancelled = session.prepare(abort.signal);
    abort.abort();
    await expect(cancelled).rejects.toMatchObject({
      name: 'RequestAbortedError',
    });
    const updated = tokens(1);
    pending.resolve(issue(updated));
    await other;
    expect(session.credentials).toEqual(updated);
    session.close();
  });
});

it.each([
  { status: 401, code: 'expired_access_token', attempts: 2 },
  { status: 401, code: 'invalid_access_token', attempts: 1 },
  { status: 503, code: 'identity_provider_unavailable', attempts: 1 },
])('bounds logout replay for $status/$code', async ({
  status,
  code,
  attempts,
}) => {
  const refresh = vi.fn(async () => issue(tokens(1)));
  const revoke = vi.fn(async () => {
    throw new RequestRejectedError('Rejected', { status, code });
  });
  const session = createBearerSession(
    { ...unusedRequests, logout: revoke, refresh },
    issue(tokens()),
  );

  await expect(session.logout()).rejects.toMatchObject({ status, code });
  expect(revoke).toHaveBeenCalledTimes(attempts);
  expect(refresh).toHaveBeenCalledTimes(attempts - 1);
  await expect(session.prepare()).rejects.toThrow('closed');
});

it('preserves the logout rejection when its refresh token is invalid', async () => {
  const expired = new RequestRejectedError('Logout rejected', {
    status: 401,
    code: 'expired_access_token',
  });
  const revoke = vi.fn().mockRejectedValue(expired);
  const refresh = vi.fn().mockRejectedValue(
    new RequestRejectedError('Refresh rejected', {
      status: 401,
      code: 'invalid_refresh_token',
    }),
  );
  const session = createBearerSession(
    { ...unusedRequests, logout: revoke, refresh },
    issue(tokens()),
  );
  await expect(session.logout()).rejects.toBe(expired);
  expect(revoke).toHaveBeenCalledTimes(1);
});

it('drains a dispatched refresh before revocation without publishing its credentials', async () => {
  vi.useFakeTimers();
  const original = tokens();
  const pendingRefresh = Promise.withResolvers<TokenResponse>();
  const pendingRevocation = Promise.withResolvers<void>();
  const changed = vi.fn();
  let refreshSignal: AbortSignal | undefined;
  const started = Promise.withResolvers<void>();
  const session = createBearerSession(
    {
      ...unusedRequests,
      logout: () => pendingRevocation.promise,
      refresh: async (_credentials, signal) => {
        refreshSignal = signal;
        started.resolve();
        return pendingRefresh.promise;
      },
    },
    issue(original),
    { onCredentialsChanged: changed },
  );
  const ordinaryRefresh = session.refresh();
  const failed = expect(ordinaryRefresh).rejects.toThrow('closed');
  await started.promise;
  const ending = session.logout();
  expect(refreshSignal?.aborted).toBe(false);
  pendingRefresh.resolve(issue(tokens(1)));
  await failed;
  pendingRevocation.resolve();
  await ending;
  expect(session.credentials).toEqual(original);
  expect(changed).not.toHaveBeenCalled();
  expect(vi.getTimerCount()).toBe(0);
});

it('waits for an explicit refresh even while the current bearer is fresh', async () => {
  const pending = Promise.withResolvers<TokenResponse>();
  const started = Promise.withResolvers<void>();
  const original = tokens();
  const refresh = vi.fn(() => {
    started.resolve();
    return pending.promise;
  });
  const session = createBearerSession(
    { ...unusedRequests, refresh },
    issue(original),
  );
  const operation = session.refresh();
  expect(session.refresh()).toBe(operation);
  await started.promise;
  const ready = vi.fn((prepared: Pick<RequestInit, 'headers'>) => prepared);
  const recovered = vi.fn();
  const consumer = session.prepare().then(ready);
  const late401 = session.refresh().then(recovered);
  await Promise.resolve();
  expect(ready).not.toHaveBeenCalled();
  expect(recovered).not.toHaveBeenCalled();
  const updated = tokens(1);
  pending.resolve(issue(updated));
  await expect(consumer).resolves.toEqual({
    headers: { Authorization: `Bearer ${updated.accessToken}` },
  });
  await late401;
  expect(refresh).toHaveBeenCalledExactlyOnceWith(
    original.refreshToken,
    expect.any(AbortSignal),
  );
  session.close();
});

it('installs the lock before a refresh callback can synchronously reenter', async () => {
  let reentrant: Promise<void> | undefined;
  const updated = tokens(1);
  const refresh = vi.fn(async () => {
    reentrant = session.refresh();
    return issue(updated);
  });
  const session = createBearerSession(
    { ...unusedRequests, refresh },
    issue(tokens()),
  );
  const operation = session.refresh();
  await operation;
  expect(session.credentials).toEqual(updated);
  expect(reentrant).toBe(operation);
  expect(refresh).toHaveBeenCalledTimes(1);
  session.close();
});

it('closing before a queued refresh starts skips its callback and never persists credentials', async () => {
  const refresh = vi.fn(async () => issue(tokens(1)));
  const changed = vi.fn();
  const session = createBearerSession(
    { ...unusedRequests, refresh },
    issue(tokens()),
    { onCredentialsChanged: changed },
  );
  const ordinary = expect(session.refresh()).rejects.toThrow('closed');
  session.close();
  await ordinary;
  expect(refresh).not.toHaveBeenCalled();
  expect(changed).not.toHaveBeenCalled();
});

it('renews an expired bearer once for revocation after a rate-limited renewal', async () => {
  vi.useFakeTimers();
  const original = tokens(0);
  const renewed = tokens(1);
  const limited = new RateLimitError('rate limited', { retryAfter: 6 });
  const refresh = vi
    .fn(async () => issue(renewed))
    .mockRejectedValueOnce(limited);
  const changed = vi.fn();
  const revoke = vi.fn(async () => undefined);
  const session = createBearerSession(
    { ...unusedRequests, logout: revoke, refresh },
    issue(original, 0),
    { onCredentialsChanged: changed },
  );
  await expect(session.refresh()).rejects.toBe(limited);

  await session.logout();
  expect(refresh).toHaveBeenCalledTimes(2);
  expect(revoke).toHaveBeenCalledExactlyOnceWith(renewed.accessToken);
  expect(changed).not.toHaveBeenCalled();
  expect(vi.getTimerCount()).toBe(0);
});
