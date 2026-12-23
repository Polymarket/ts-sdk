import type { BearerCredentials, TokenResponse } from '@polymarket/bindings';
import { expectEvmAddress } from '@polymarket/types';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { RequestRejectedError } from '../errors';
import { createBearerSession } from '../session';
import { BearerAuthentication } from './authentication';
import { unusedRequests } from './testing';

const identity = {
  signer: expectEvmAddress('0x0000000000000000000000000000000000000001'),
};
function pair(sequence = 0): BearerCredentials {
  return {
    accessToken: `access-${sequence}`,
    refreshToken: `refresh-${sequence}`,
  };
}
afterEach(() => vi.useRealTimers());

describe('acknowledged socket lifecycle', () => {
  it('does not extend the accepted deadline before acknowledgement or after rejection', async () => {
    vi.useFakeTimers();
    const original = pair();
    const replacement = pair(1);
    const session = createBearerSession(
      {
        ...unusedRequests,
        refresh: async () => ({ ...replacement, identity, expiresIn: 900 }),
      },
      { ...original, identity, expiresIn: 60 },
    );
    const pending = Promise.withResolvers<void>();
    const authenticate = vi.fn(() => pending.promise);
    const fail = vi.fn();
    const expired = vi.fn();
    const socket = new BearerAuthentication({
      session,
      authenticate,
      fail,
      expired,
    });
    await socket.prepare();
    socket.accepted(original.accessToken);
    await session.refresh();
    expect(authenticate).not.toHaveBeenCalled();
    socket.reauthenticate();
    expect(authenticate).toHaveBeenCalledExactlyOnceWith(
      replacement.accessToken,
    );
    pending.reject(
      new RequestRejectedError('invalid renewal', { status: 401 }),
    );
    await vi.advanceTimersByTimeAsync(90_000);
    expect(expired).toHaveBeenCalledOnce();
    expect(fail).not.toHaveBeenCalled();
    socket.stop();
    session.close();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('sends a newer pair queued while a rejected renewal was pending', async () => {
    vi.useFakeTimers();
    const original = pair();
    let sequence = 0;
    const session = createBearerSession(
      {
        ...unusedRequests,
        refresh: async () => ({
          ...pair(++sequence),
          identity,
          expiresIn: 900,
        }),
      },
      { ...original, identity, expiresIn: 60 },
    );
    const first = Promise.withResolvers<void>();
    const authenticate = vi.fn(async () => {
      if (authenticate.mock.calls.length === 1) await first.promise;
    });
    const socket = new BearerAuthentication({
      session,
      authenticate,
      fail: vi.fn(),
      expired: vi.fn(),
    });
    await socket.prepare();
    socket.accepted(original.accessToken);
    await session.refresh();
    socket.reauthenticate();
    await session.refresh();
    socket.reauthenticate();
    first.reject(new RequestRejectedError('invalid renewal', { status: 401 }));
    await vi.advanceTimersByTimeAsync(0);
    expect(authenticate).toHaveBeenLastCalledWith(
      session.credentials.accessToken,
    );
    expect(authenticate).toHaveBeenCalledTimes(2);
    socket.stop();
    session.close();
  });

  it('adopts acknowledged renewal without changing subscriptions and renews again when a newer pair arrives during ack', async () => {
    vi.useFakeTimers();
    const original = pair();
    let sequence = 0;
    const session = createBearerSession(
      {
        ...unusedRequests,
        refresh: async () => ({
          ...pair(++sequence),
          identity,
          expiresIn: 900,
        }),
      },
      { ...original, identity, expiresIn: 60 },
    );
    const first = Promise.withResolvers<void>();
    const authenticate = vi.fn(async () => {
      if (authenticate.mock.calls.length === 1) await first.promise;
    });
    const fail = vi.fn();
    const socket = new BearerAuthentication({
      session,
      authenticate,
      fail,
      expired: vi.fn(),
    });
    await socket.prepare();
    socket.accepted(original.accessToken);
    await session.refresh();
    socket.reauthenticate();
    await session.refresh();
    socket.reauthenticate();
    first.resolve();
    await vi.advanceTimersByTimeAsync(0);
    expect(authenticate).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(90_000);
    expect(fail).not.toHaveBeenCalled();
    socket.stop();
    session.close();
  });

  it.each([
    false,
    true,
  ])('bounds unavailable retries and cancels backoff (stop early: %s)', async (stopEarly) => {
    vi.useFakeTimers();
    const original = pair();
    const session = createBearerSession(
      {
        ...unusedRequests,
        refresh: async () => ({ ...pair(1), identity, expiresIn: 900 }),
      },
      { ...original, identity, expiresIn: 60 },
    );
    const authenticate = vi.fn(async () => {
      throw new RequestRejectedError('unavailable', {
        status: 503,
        code: 'auth_unavailable',
      });
    });
    const socket = new BearerAuthentication({
      session,
      authenticate,
      fail: vi.fn(),
      expired: vi.fn(),
    });
    await socket.prepare();
    socket.accepted(original.accessToken);
    await session.refresh();
    socket.reauthenticate();
    if (!stopEarly) await vi.advanceTimersByTimeAsync(750);
    const attempts = stopEarly ? 1 : 3;
    expect(authenticate).toHaveBeenCalledTimes(attempts);
    socket.stop();
    session.close();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(authenticate).toHaveBeenCalledTimes(attempts);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('reconnect preparation joins the same proactive refresh as HTTP', async () => {
    const original = pair();
    const deferred = Promise.withResolvers<TokenResponse>();
    const refresh = vi.fn(() => deferred.promise);
    const session = createBearerSession(
      { ...unusedRequests, refresh },
      { ...original, identity, expiresIn: 1 },
    );
    const socket = new BearerAuthentication({
      session,
      authenticate: async () => undefined,
      fail: vi.fn(),
      expired: vi.fn(),
    });
    const connecting = socket.prepare();
    const http = session.prepare();
    const updated = pair(1);
    deferred.resolve({ ...updated, identity, expiresIn: 900 });
    await connecting;
    expect(socket.handshakeToken()).toBe(updated.accessToken);
    await expect(http).resolves.toEqual({
      headers: { Authorization: `Bearer ${updated.accessToken}` },
    });
    expect(refresh).toHaveBeenCalledTimes(1);
    socket.stop();
    session.close();
  });
});
