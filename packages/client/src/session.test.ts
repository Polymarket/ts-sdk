import type {
  AccessTokenResponse,
  AuthMetadata,
  BearerCredentials,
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
import { AuthSession, accessTokenIdentity } from './session';

const sub = '0x0000000000000000000000000000000000000001';
const wallet = expectEvmAddress('0x0000000000000000000000000000000000000002');
function tokens(
  sequence = 0,
  seconds = 900,
  claims: Record<string, unknown> = {},
): BearerCredentials {
  return {
    accessToken: `test.${btoa(JSON.stringify({ sub, client_id: 'synthetic-client', exp: Math.floor(Date.now() / 1000) + seconds, jti: sequence, ...claims }))}.test`,
    refreshToken: `synthetic-refresh-${sequence}`,
  };
}
function issue(pair: BearerCredentials, expiresIn = 900): TokenResponse {
  return { ...pair, expiresIn };
}
afterEach(() => vi.useRealTimers());

describe('shared session policy', () => {
  it('single-flights timer, HTTP and socket callers, adopts both tokens, and notifies after adoption', async () => {
    vi.useFakeTimers();
    const original = tokens();
    const deferred = Promise.withResolvers<TokenResponse>();
    const refresh = vi.fn(() => deferred.promise);
    const changed = vi.fn(async (pair: BearerCredentials) => {
      expect(session.credentials).toEqual(pair);
    });
    const session = new AuthSession({
      credentials: original,
      identity: accessTokenIdentity(original.accessToken),
      expiresIn: 900,
      refresh,
      onCredentialsChanged: changed,
    });
    session.start();
    await vi.advanceTimersByTimeAsync(870_000);
    const http = session.recover(0);
    const socket = session.ready();
    const updated = tokens(1);
    deferred.resolve(issue(updated));
    await Promise.all([http, socket]);
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(session.credentials).toEqual(updated);
    expect(changed).toHaveBeenCalledExactlyOnceWith(updated);
    await session.recover(0);
    expect(refresh).toHaveBeenCalledTimes(1);
    session.close();
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each([
    'sync',
    'async',
  ])('ignores %s persistence failure without discarding adopted tokens or scheduling', async (kind) => {
    vi.useFakeTimers();
    const updated = tokens(1);
    const session = new AuthSession({
      credentials: tokens(),
      identity: accessTokenIdentity(tokens().accessToken),
      refresh: async () => issue(updated),
      onCredentialsChanged: () => {
        if (kind === 'sync') throw new Error('storage unavailable');
        return Promise.reject(new Error('storage unavailable'));
      },
    });
    await expect(session.refresh()).resolves.toEqual(updated);
    expect(vi.getTimerCount()).toBe(1);
    session.close();
  });

  it('keeps the session through transient renewal failures and renews on the retry timer', async () => {
    vi.useFakeTimers();
    const original = tokens();
    const updated = tokens(1);
    const changed = vi.fn();
    const failed = vi.fn();
    const refresh = vi
      .fn<() => Promise<TokenResponse>>()
      .mockRejectedValueOnce(new TransportError('unavailable'))
      .mockRejectedValueOnce(
        new RequestRejectedError('Unavailable', { status: 503 }),
      )
      .mockRejectedValueOnce(new TransportError('unavailable'))
      .mockResolvedValueOnce(issue(updated));
    const session = new AuthSession({
      credentials: original,
      identity: accessTokenIdentity(original.accessToken),
      expiresIn: 900,
      refresh,
      onCredentialsChanged: changed,
    });
    session.onFailure(failed);
    session.start();
    await vi.advanceTimersByTimeAsync(870_750);
    expect(refresh).toHaveBeenCalledTimes(3);
    // The current bearer is still valid, so callers keep working while renewal backs off.
    await expect(session.ready()).resolves.toEqual(original);
    expect(refresh).toHaveBeenCalledTimes(3);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(refresh).toHaveBeenCalledTimes(4);
    expect(session.credentials).toEqual(updated);
    expect(changed).toHaveBeenCalledExactlyOnceWith(updated);
    expect(failed).not.toHaveBeenCalled();
    session.close();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('reports a run of transient renewal failures once, and again after a renewal succeeds', async () => {
    vi.useFakeTimers();
    const unavailable = new TransportError('unavailable');
    const updated = tokens(1);
    const refresh = vi
      .fn<() => Promise<TokenResponse>>()
      .mockRejectedValueOnce(unavailable)
      .mockRejectedValueOnce(unavailable)
      .mockRejectedValueOnce(unavailable)
      .mockRejectedValueOnce(unavailable)
      .mockRejectedValueOnce(unavailable)
      .mockRejectedValueOnce(unavailable)
      .mockResolvedValueOnce(issue(updated))
      .mockRejectedValue(unavailable);
    const failed = vi.fn();
    const session = new AuthSession({
      credentials: tokens(),
      identity: accessTokenIdentity(tokens().accessToken),
      expiresIn: 900,
      refresh,
      onRefreshFailed: failed,
    });
    const first = session.refresh().catch((error: unknown) => error);
    await vi.advanceTimersByTimeAsync(1_000);
    await expect(first).resolves.toBe(unavailable);
    expect(failed).toHaveBeenCalledExactlyOnceWith(unavailable);
    // The retry timer's renewal fails as well, within the same outage.
    await vi.advanceTimersByTimeAsync(2_000);
    expect(refresh).toHaveBeenCalledTimes(6);
    expect(failed).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(2_000);
    expect(refresh).toHaveBeenCalledTimes(7);
    expect(session.credentials).toEqual(updated);
    const later = session.refresh().catch((error: unknown) => error);
    await vi.advanceTimersByTimeAsync(1_000);
    await expect(later).resolves.toBe(unavailable);
    expect(failed).toHaveBeenCalledTimes(2);
    session.close();
  });

  it('reports nothing when a renewal recovers within its own retries', async () => {
    vi.useFakeTimers();
    const updated = tokens(1);
    const refresh = vi
      .fn<() => Promise<TokenResponse>>()
      .mockRejectedValueOnce(new TransportError('unavailable'))
      .mockResolvedValueOnce(issue(updated));
    const failed = vi.fn();
    const session = new AuthSession({
      credentials: tokens(),
      identity: accessTokenIdentity(tokens().accessToken),
      expiresIn: 900,
      refresh,
      onRefreshFailed: failed,
    });
    const renewal = session.refresh();
    await vi.advanceTimersByTimeAsync(250);
    await expect(renewal).resolves.toEqual(updated);
    expect(failed).not.toHaveBeenCalled();
    session.close();
  });

  it('reports a refused renewal once, even when the callback throws', async () => {
    const rejection = new RequestRejectedError('Rejected', {
      status: 401,
      code: 'invalid_refresh_token',
    });
    const failed = vi.fn(() => {
      throw new Error('callback failed');
    });
    const session = new AuthSession({
      credentials: tokens(),
      identity: accessTokenIdentity(tokens().accessToken),
      expiresIn: 900,
      refresh: async () => {
        throw rejection;
      },
      onRefreshFailed: failed,
    });
    await expect(session.refresh()).rejects.toBe(rejection);
    await expect(session.ready()).rejects.toBe(rejection);
    expect(failed).toHaveBeenCalledExactlyOnceWith(rejection);
    session.close();
  });

  it('takes the account from the renewal identity rather than from the token', async () => {
    const identity = {
      signer: expectEvmAddress(sub),
      wallet,
      clobApiKey: 'synthetic-key',
    };
    const session = new AuthSession({
      credentials: tokens(),
      identity: accessTokenIdentity(tokens().accessToken),
      expiresIn: 900,
      refresh: async () => ({ ...issue(tokens(1)), identity }),
    });
    expect(session.identity.wallet).toBeUndefined();
    await session.refresh();
    expect(session.identity).toEqual(identity);
    session.close();
  });

  it('renews a session whose tokens the runtime holds without exposing or persisting tokens', async () => {
    vi.useFakeTimers();
    const identity = { signer: expectEvmAddress(sub), wallet };
    const refresh = vi.fn(
      async (): Promise<AuthMetadata> => ({
        identity: { ...identity, clobApiKey: 'synthetic-key' },
        expiresIn: 900,
      }),
    );
    const changed = vi.fn();
    const adopted = vi.fn();
    const session = new AuthSession({
      identity,
      expiresIn: 60,
      refresh,
      onCredentialsChanged: changed,
    });
    session.onChange(adopted);
    session.start();
    await expect(session.ready()).resolves.toBeUndefined();
    expect(refresh).not.toHaveBeenCalled();
    const generation = session.generation;
    await vi.advanceTimersByTimeAsync(30_000);
    expect(refresh).toHaveBeenCalledExactlyOnceWith(
      undefined,
      expect.any(AbortSignal),
    );
    expect(session.credentials).toBeUndefined();
    expect(session.identity.clobApiKey).toBe('synthetic-key');
    expect(session.generation).toBe(generation + 1);
    expect(session.expiresAt()).toBe(Date.now() + 900_000);
    expect(adopted).toHaveBeenCalledOnce();
    expect(changed).not.toHaveBeenCalled();
    session.close();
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
    const session = new AuthSession({
      credentials: original,
      identity: accessTokenIdentity(original.accessToken),
      expiresIn: 900,
      refresh,
    });
    session.onFailure(failed);
    await expect(session.refresh()).rejects.toBe(rejection);
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(failed).toHaveBeenCalledExactlyOnceWith(rejection);
    await expect(session.ready()).rejects.toBe(rejection);
    const revoke = vi.fn(async () => undefined);
    await session.logout(revoke);
    expect(revoke).toHaveBeenCalledExactlyOnceWith(original);
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('schedules renewal from the issued lifetime rather than the local clock', async () => {
    vi.useFakeTimers();
    // The local clock runs 20 minutes ahead of the server, so `exp` looks past.
    const skew = 1_200;
    const original = tokens(0, 900 - skew);
    const updated = tokens(1, 900 - skew);
    const refresh = vi.fn(async () => issue(updated));
    const session = new AuthSession({
      credentials: original,
      identity: accessTokenIdentity(original.accessToken),
      expiresIn: 900,
      refresh,
    });
    session.start();
    await expect(session.ready()).resolves.toEqual(original);
    expect(refresh).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(870_000);
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(session.credentials).toEqual(updated);
    await expect(session.ready()).resolves.toEqual(updated);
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
        : issue(
            tokens(1, 900, {
              sub: '0x0000000000000000000000000000000000000003',
            }),
          );
    const session = new AuthSession({
      credentials: original,
      identity: accessTokenIdentity(original.accessToken),
      refresh: async () => bad,
      onCredentialsChanged: changed,
    });
    await expect(session.refresh()).rejects.toBeInstanceOf(
      UnexpectedResponseError,
    );
    expect(session.credentials).toEqual(original);
    expect(changed).not.toHaveBeenCalled();
    expect(() => session.assertActive()).toThrow(UnexpectedResponseError);
    session.close();
  });

  it('binds a wallet by adopting the upgraded access token and keeping the refresh token', async () => {
    const original = tokens();
    const upgraded = tokens(1, 900, { wallet, signature_type: 3 });
    const changed = vi.fn();
    const session = new AuthSession({
      credentials: original,
      identity: accessTokenIdentity(original.accessToken),
      expiresIn: 900,
      refresh: vi.fn(),
      onCredentialsChanged: changed,
    });
    const upgrade = vi.fn(async () => ({
      accessToken: upgraded.accessToken,
      expiresIn: 900,
    }));
    await session.bindWallet(wallet, upgrade);
    expect(upgrade).toHaveBeenCalledExactlyOnceWith(
      original,
      expect.any(AbortSignal),
    );
    const bound = {
      accessToken: upgraded.accessToken,
      refreshToken: original.refreshToken,
    };
    expect(session.credentials).toEqual(bound);
    expect(changed).toHaveBeenCalledExactlyOnceWith(bound);
    await expect(
      session.bindWallet(
        expectEvmAddress('0x0000000000000000000000000000000000000004'),
        upgrade,
      ),
    ).rejects.toBeInstanceOf(UnexpectedResponseError);
    session.close();
  });

  it('renews a token close to expiry before the bind and renews a short-lived bound token at once', async () => {
    vi.useFakeTimers();
    const original = tokens(0, 10);
    const renewed = tokens(1);
    const bound = tokens(2, 10, { wallet, signature_type: 3 });
    const rebound = tokens(3, 900, { wallet, signature_type: 3 });
    const refresh = vi
      .fn(async (): Promise<TokenResponse> => issue(rebound))
      .mockResolvedValueOnce(issue(renewed));
    const upgrade = vi.fn(async () => ({
      accessToken: bound.accessToken,
      expiresIn: 10,
    }));
    const session = new AuthSession({
      credentials: original,
      identity: accessTokenIdentity(original.accessToken),
      expiresIn: 10,
      refresh,
    });
    await session.bindWallet(wallet, upgrade);
    expect(upgrade).toHaveBeenCalledExactlyOnceWith(
      renewed,
      expect.any(AbortSignal),
    );
    expect(session.credentials).toEqual({
      accessToken: bound.accessToken,
      refreshToken: renewed.refreshToken,
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(refresh).toHaveBeenCalledTimes(2);
    await session.ready();
    expect(session.credentials).toEqual(rebound);
    session.close();
  });

  it('starts a renewal requested during a bind after the bind, with the bound token', async () => {
    const original = tokens();
    const bound = tokens(1, 900, { wallet, signature_type: 3 });
    const renewed = tokens(2, 900, { wallet, signature_type: 3 });
    const dispatched = Promise.withResolvers<void>();
    const answer = Promise.withResolvers<AccessTokenResponse>();
    const refresh = vi.fn(async () => issue(renewed));
    const session = new AuthSession({
      credentials: original,
      identity: accessTokenIdentity(original.accessToken),
      expiresIn: 900,
      refresh,
    });
    const binding = session.bindWallet(wallet, () => {
      dispatched.resolve();
      return answer.promise;
    });
    await dispatched.promise;
    // Two callers ask for a renewal while the bind request is pending.
    const renewals = Promise.all([session.refresh(), session.recover(0)]);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(refresh).not.toHaveBeenCalled();
    answer.resolve({ accessToken: bound.accessToken, expiresIn: 900 });
    await binding;
    await renewals;
    expect(refresh).toHaveBeenCalledExactlyOnceWith(
      { accessToken: bound.accessToken, refreshToken: original.refreshToken },
      expect.any(AbortSignal),
    );
    expect(session.credentials).toEqual(renewed);
    expect(session.identity.wallet).toBe(wallet);
    session.close();
  });

  it('gives up a bind that does not finish within the request timeout and renews before it throws', async () => {
    vi.useFakeTimers();
    const original = tokens();
    const renewed = tokens(1, 900, { wallet, signature_type: 3 });
    const renewal = Promise.withResolvers<TokenResponse>();
    const refresh = vi.fn(() => renewal.promise);
    const session = new AuthSession({
      credentials: original,
      identity: accessTokenIdentity(original.accessToken),
      expiresIn: 900,
      refresh,
    });
    let bindSignal: AbortSignal | undefined;
    const binding = session.bindWallet(wallet, (_credentials, signal) => {
      bindSignal = signal;
      // The answer never completes, and the callback ignores the signal.
      return new Promise<never>(() => undefined);
    });
    let settled = false;
    binding.then(
      () => (settled = true),
      () => (settled = true),
    );
    await vi.advanceTimersByTimeAsync(30_000);
    expect(bindSignal?.aborted).toBe(true);
    // The server may have applied the bind, so the session renews at once.
    expect(refresh).toHaveBeenCalledExactlyOnceWith(
      original,
      expect.any(AbortSignal),
    );
    expect(settled).toBe(false);
    renewal.resolve(issue(renewed));
    await expect(binding).rejects.toBeInstanceOf(TransportError);
    // The renewal names the wallet that the server bound.
    expect(session.credentials).toEqual(renewed);
    expect(session.identity.wallet).toBe(wallet);
    session.close();
  });

  it('adopts a renewal that carries a wallet bound by another client', async () => {
    const boundElsewhere = tokens(1, 900, {
      wallet,
      signature_type: 3,
      clob_api_key: 'synthetic-api-key',
    });
    const changed = vi.fn();
    const session = new AuthSession({
      credentials: tokens(),
      identity: accessTokenIdentity(tokens().accessToken),
      refresh: async () => issue(boundElsewhere),
    });
    session.onChange(changed);

    await expect(session.refresh()).resolves.toEqual(boundElsewhere);
    expect(session.identity.wallet).toBe(wallet);
    expect(changed).toHaveBeenCalledOnce();
    expect(() => session.assertActive()).not.toThrow();
    session.close();
  });

  it('ends the session when a renewal belongs to a different signer', async () => {
    const session = new AuthSession({
      credentials: tokens(),
      identity: accessTokenIdentity(tokens().accessToken),
      refresh: async () =>
        issue(
          tokens(1, 900, { sub: '0x0000000000000000000000000000000000000003' }),
        ),
    });

    await expect(session.refresh()).rejects.toBeInstanceOf(
      UnexpectedResponseError,
    );
    expect(() => session.assertActive()).toThrow(UnexpectedResponseError);
    session.close();
  });

  it('close rejects a started refresh even if the dependency ignores cancellation', async () => {
    const original = tokens();
    const changed = vi.fn();
    const pending = Promise.withResolvers<TokenResponse>();
    const started = Promise.withResolvers<void>();
    const session = new AuthSession({
      credentials: original,
      identity: accessTokenIdentity(original.accessToken),
      refresh: () => {
        started.resolve();
        return pending.promise;
      },
      onCredentialsChanged: changed,
    });
    const refreshing = session.refresh();
    await started.promise;
    session.close();
    pending.resolve(issue(tokens(1)));
    await expect(refreshing).rejects.toThrow('closed');
    expect(session.credentials).toEqual(original);
    expect(changed).not.toHaveBeenCalled();
  });

  it('cancelling one waiter preserves the refresh shared by other operations', async () => {
    const pending = Promise.withResolvers<TokenResponse>();
    const original = tokens();
    const session = new AuthSession({
      credentials: original,
      identity: accessTokenIdentity(original.accessToken),
      refresh: () => pending.promise,
    });
    const abort = new AbortController();
    const cancelled = session.recover(0, abort.signal);
    const other = session.refresh();
    abort.abort();
    await expect(cancelled).rejects.toMatchObject({
      name: 'RequestAbortedError',
    });
    const updated = tokens(1);
    pending.resolve(issue(updated));
    await expect(other).resolves.toEqual(updated);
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
  const session = new AuthSession({
    credentials: tokens(),
    identity: accessTokenIdentity(tokens().accessToken),
    expiresIn: 900,
    refresh,
  });
  const revoke = vi.fn(async () => {
    throw new RequestRejectedError('Rejected', { status, code });
  });
  await expect(session.logout(revoke)).rejects.toMatchObject({ status, code });
  expect(revoke).toHaveBeenCalledTimes(attempts);
  expect(refresh).toHaveBeenCalledTimes(attempts - 1);
  expect(() => session.assertActive()).toThrow('closed');
});

it('does not adopt an ordinary refresh that completes while revocation is pending', async () => {
  vi.useFakeTimers();
  const original = tokens();
  const pendingRefresh = Promise.withResolvers<TokenResponse>();
  const pendingRevocation = Promise.withResolvers<void>();
  const changed = vi.fn();
  let refreshSignal: AbortSignal | undefined;
  const started = Promise.withResolvers<void>();
  const session = new AuthSession({
    credentials: original,
    identity: accessTokenIdentity(original.accessToken),
    expiresIn: 900,
    onCredentialsChanged: changed,
    refresh: async (_credentials, signal) => {
      refreshSignal = signal;
      started.resolve();
      return pendingRefresh.promise;
    },
  });
  const ordinaryRefresh = session.refresh();
  const failed = expect(ordinaryRefresh).rejects.toThrow('closed');
  await started.promise;
  const ending = session.logout(async () => pendingRevocation.promise);
  expect(refreshSignal?.aborted).toBe(true);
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
  const session = new AuthSession({
    credentials: original,
    identity: accessTokenIdentity(original.accessToken),
    refresh,
  });
  const operation = session.refresh();
  expect(session.refresh()).toBe(operation);
  await started.promise;
  const ready = vi.fn((pair: BearerCredentials | undefined) => pair);
  const recovered = vi.fn();
  const consumer = session.ready().then(ready);
  const late401 = session.recover(-1).then(recovered);
  await Promise.resolve();
  expect(ready).not.toHaveBeenCalled();
  expect(recovered).not.toHaveBeenCalled();
  const updated = tokens(1);
  pending.resolve(issue(updated));
  await expect(consumer).resolves.toEqual(updated);
  await late401;
  expect(refresh).toHaveBeenCalledExactlyOnceWith(
    original,
    expect.any(AbortSignal),
  );
  session.close();
});

it('installs the lock before a refresh callback can synchronously reenter', async () => {
  let reentrant: Promise<BearerCredentials | undefined> | undefined;
  const updated = tokens(1);
  const refresh = vi.fn(async () => {
    reentrant = session.refresh();
    return issue(updated);
  });
  const session = new AuthSession({
    credentials: tokens(),
    identity: accessTokenIdentity(tokens().accessToken),
    refresh,
  });
  const operation = session.refresh();
  await expect(operation).resolves.toEqual(updated);
  expect(reentrant).toBe(operation);
  expect(refresh).toHaveBeenCalledTimes(1);
  session.close();
});

it('closing before a queued refresh starts skips its callback and never persists credentials', async () => {
  const refresh = vi.fn(async () => issue(tokens(1)));
  const changed = vi.fn();
  const session = new AuthSession({
    credentials: tokens(),
    identity: accessTokenIdentity(tokens().accessToken),
    refresh,
    onCredentialsChanged: changed,
  });
  const ordinary = expect(session.refresh()).rejects.toThrow('closed');
  session.close();
  await ordinary;
  expect(refresh).not.toHaveBeenCalled();
  expect(changed).not.toHaveBeenCalled();
});

it('renews an expired bearer once for revocation after a rate-limited renewal', async () => {
  vi.useFakeTimers();
  const original = tokens(0, -1);
  const renewed = tokens(1);
  const limited = new RateLimitError('rate limited', { retryAfter: 6 });
  const refresh = vi
    .fn(async () => issue(renewed))
    .mockRejectedValueOnce(limited);
  const changed = vi.fn();
  const session = new AuthSession({
    credentials: original,
    identity: accessTokenIdentity(original.accessToken),
    refresh,
    onCredentialsChanged: changed,
  });
  await expect(session.refresh()).rejects.toBe(limited);
  const revoke = vi.fn(async () => undefined);
  await session.logout(revoke);
  expect(refresh).toHaveBeenCalledTimes(2);
  expect(revoke).toHaveBeenCalledExactlyOnceWith(renewed);
  expect(changed).not.toHaveBeenCalled();
  expect(vi.getTimerCount()).toBe(0);
});
