import type { BearerCredentials } from '@polymarket/bindings';
import { WalletType } from '@polymarket/bindings/gamma';
import { expectEvmAddress } from '@polymarket/types';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RequestRejectedError, TransportError } from '../errors';
import { createBearerSession } from '../session';
import { SignerType } from '../wallet';
import { bearerSocketAuthentication } from './authentication';
import { ClobUserWebSocketManager } from './clob/user';
import { PolyboltConnection } from './realtime/socket';
import { RfqQuoterWebSocketManager } from './rfq/quoter';
import { unusedRequests } from './testing';

const address = expectEvmAddress('0x0000000000000000000000000000000000000001');
const identity = {
  signer: address,
  wallet: address,
  walletType: WalletType.EOA,
};
function pair(sequence = 0): BearerCredentials {
  return {
    accessToken: `access-${sequence}`,
    refreshToken: `synthetic-refresh-${sequence}`,
  };
}
type Frame = { op?: string; type?: string; rid?: string; auth?: object };
class ControlledSocket extends EventTarget {
  static OPEN = 1;
  static CLOSED = 3;
  static CLOSING = 2;
  static sockets: ControlledSocket[] = [];
  static accept = true;
  readyState = 0;
  frames: Frame[] = [];
  constructor() {
    super();
    ControlledSocket.sockets.push(this);
    queueMicrotask(() => {
      this.readyState = 1;
      this.dispatchEvent(new Event('open'));
    });
  }
  send(data: string) {
    if (data === 'PING') {
      this.dispatchEvent(new MessageEvent('message', { data: 'PONG' }));
      return;
    }
    const frame: Frame = JSON.parse(data);
    this.frames.push(frame);
    if (!ControlledSocket.accept) return;
    if (frame.op === 'auth') this.receive({ op: 'authed', rid: frame.rid });
    else if (frame.type === 'auth')
      this.receive({ type: 'auth', success: true });
  }
  receive(frame: object) {
    this.dispatchEvent(
      new MessageEvent('message', { data: JSON.stringify(frame) }),
    );
  }
  close() {
    this.readyState = 3;
    this.dispatchEvent(new Event('close'));
  }
  disconnect(code = 1008, reason = 'authentication expired') {
    this.readyState = 3;
    this.dispatchEvent(new CloseEvent('close', { code, reason }));
  }
}
function maker(
  session: ReturnType<typeof createBearerSession>,
  signTypedData = vi.fn(),
) {
  return new RfqQuoterWebSocketManager({
    session,
    url: 'wss://synthetic.invalid/maker',
    account: () => ({
      signer: address,
      wallet: address,
      signerType: SignerType.OWNER,
      walletType: WalletType.EOA,
    }),
    chainId: 137,
    exchange: address,
    signer: {
      getAddress: async () => address,
      signTypedData,
      signMessage: vi.fn(),
      sendTransaction: vi.fn(),
    },
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('WebSocket', ControlledSocket);
  ControlledSocket.sockets = [];
  ControlledSocket.accept = true;
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('bearer socket boundaries', () => {
  it('CLOB subscribes with accessToken only, renews without resubscribing, and reconnects with current credentials', async () => {
    const original = pair();
    const replacement = pair(1);
    const session = createBearerSession(
      {
        ...unusedRequests,
        refresh: async () => ({ ...replacement, identity, expiresIn: 900 }),
      },
      { ...original, identity, expiresIn: 900 },
    );
    const manager = new ClobUserWebSocketManager({
      session,
      createAuthentication: bearerSocketAuthentication(session),
      url: 'wss://synthetic.invalid/user',
    });
    const handle = await manager.subscribe({ topic: 'user' });
    const socket = ControlledSocket.sockets[0];
    expect(socket?.frames).toEqual([
      { type: 'user', auth: { accessToken: original.accessToken } },
    ]);
    await session.refresh();
    await vi.advanceTimersByTimeAsync(0);
    expect(socket?.frames).toEqual([
      { type: 'user', auth: { accessToken: original.accessToken } },
      { type: 'auth', auth: { accessToken: replacement.accessToken } },
    ]);
    socket?.disconnect();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(ControlledSocket.sockets[1]?.frames).toEqual([
      { type: 'user', auth: { accessToken: replacement.accessToken } },
    ]);
    expect(
      JSON.stringify(ControlledSocket.sockets.map((s) => s.frames)),
    ).not.toContain('refresh');
    await handle.close();
    session.close();
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each([
    'open',
    'reconnecting',
  ])('keeps the CLOB stream on first bind and ends the %s stream on wallet switch', async (state) => {
    const first = expectEvmAddress(
      '0x0000000000000000000000000000000000000002',
    );
    const second = expectEvmAddress(
      '0x0000000000000000000000000000000000000003',
    );
    const initial = pair().accessToken;
    const firstBound = pair(1).accessToken;
    const secondBound = pair(2).accessToken;
    const session = createBearerSession(
      {
        ...unusedRequests,
        refresh: vi.fn(),
        bind: async (token) => {
          const initialBind = token === initial;
          return {
            accessToken: initialBind ? firstBound : secondBound,
            identity: {
              signer: address,
              wallet: initialBind ? first : second,
              walletType: WalletType.DEPOSIT_WALLET,
            },
            expiresIn: 900,
          };
        },
      },
      {
        accessToken: initial,
        refreshToken: 'synthetic-refresh',
        identity: { signer: address },
        expiresIn: 900,
      },
    );
    const manager = new ClobUserWebSocketManager({
      session,
      createAuthentication: bearerSocketAuthentication(session),
      url: 'wss://synthetic.invalid/user',
    });
    const handle = await manager.subscribe({ topic: 'user' });
    const socket = ControlledSocket.sockets[0];
    let settled = false;
    const next = handle[Symbol.asyncIterator]().next();
    next.then(
      () => (settled = true),
      () => (settled = true),
    );
    await session.bind(first);
    await vi.advanceTimersByTimeAsync(0);
    expect(settled).toBe(false);
    expect(socket?.frames).toEqual([
      { type: 'user', auth: { accessToken: initial } },
      { type: 'auth', auth: { accessToken: firstBound } },
    ]);
    if (state === 'reconnecting') socket?.disconnect();
    await session.bind(second);
    await expect(next).rejects.toThrow(
      new TransportError(
        'The wallet binding changed. Subscribe again to receive the events of the new wallet.',
      ),
    );
    await vi.advanceTimersByTimeAsync(1_000);
    // The socket never receives the token of the second wallet.
    expect(ControlledSocket.sockets).toHaveLength(1);
    expect(socket?.frames).toHaveLength(2);
    expect(socket?.readyState).toBe(ControlledSocket.CLOSED);
    session.close();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('closes the current CLOB socket on a wallet switch while an earlier socket is still closing', async () => {
    const wallet = expectEvmAddress(
      '0x0000000000000000000000000000000000000002',
    );
    const session = createBearerSession(
      {
        ...unusedRequests,
        refresh: vi.fn(),
        bind: async () => ({
          accessToken: pair(1).accessToken,
          identity: {
            ...identity,
            wallet,
            walletType: WalletType.DEPOSIT_WALLET,
          },
          expiresIn: 900,
        }),
      },
      { ...pair(), identity, expiresIn: 900 },
    );
    const manager = new ClobUserWebSocketManager({
      session,
      createAuthentication: bearerSocketAuthentication(session),
      url: 'wss://synthetic.invalid/user',
    });
    const original = await manager.subscribe({ topic: 'user' });
    const [first] = ControlledSocket.sockets;
    if (!first) throw new Error('Expected an open socket.');
    vi.spyOn(first, 'close').mockImplementationOnce(() => {
      first.readyState = ControlledSocket.CLOSING;
    });
    const closing = original.close();
    await vi.advanceTimersByTimeAsync(0);
    expect(first.readyState).toBe(ControlledSocket.CLOSING);
    const current = await manager.subscribe({ topic: 'user' });
    await session.bind(wallet);
    await expect(current[Symbol.asyncIterator]().next()).rejects.toThrow(
      'The wallet binding changed',
    );
    const next = await manager.subscribe({ topic: 'user' });
    expect(ControlledSocket.sockets[1]?.readyState).toBe(
      ControlledSocket.CLOSED,
    );
    expect(ControlledSocket.sockets[1]?.frames).toEqual([
      { type: 'user', auth: { accessToken: pair().accessToken } },
    ]);
    expect(ControlledSocket.sockets[2]?.frames).toEqual([
      { type: 'user', auth: { accessToken: pair(1).accessToken } },
    ]);
    first.disconnect();
    await closing;
    await next.close();
    session.close();
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each([
    'event',
    'ack',
    'restart',
    'none',
  ] as const)('bounds consecutive CLOB authentication failures and resets after %s', async (recovery) => {
    const session = createBearerSession(
      {
        ...unusedRequests,
        refresh: async () => ({ ...pair(1), identity, expiresIn: 900 }),
      },
      { ...pair(), identity, expiresIn: 900 },
    );
    const manager = new ClobUserWebSocketManager({
      session,
      createAuthentication: bearerSocketAuthentication(session),
      url: 'wss://synthetic.invalid/user',
    });
    let handle = await manager.subscribe({ topic: 'user' });
    let connections = 1;
    async function unavailable() {
      ControlledSocket.sockets.at(-1)?.disconnect(1013, 'try again later');
      await vi.advanceTimersByTimeAsync(1_000);
    }
    for (let attempt = 0; attempt < 2; attempt++) {
      await unavailable();
      expect(ControlledSocket.sockets).toHaveLength(++connections);
    }
    const socket = ControlledSocket.sockets.at(-1);
    if (recovery === 'event') {
      socket?.receive({
        asset_id: 'token-a',
        event_type: 'order',
        id: 'order-a',
        market: `0x${'aa'.repeat(32)}`,
        original_size: '1',
        owner: 'owner',
        price: '0.5',
        side: 'BUY',
        size_matched: '0',
        timestamp: '1',
        type: 'PLACEMENT',
      });
    } else if (recovery === 'ack') {
      await session.refresh();
      await vi.advanceTimersByTimeAsync(0);
    } else if (recovery === 'restart') {
      await handle.close();
      handle = await manager.subscribe({ topic: 'user' });
      expect(ControlledSocket.sockets).toHaveLength(++connections);
    } else {
      socket?.receive({ event_type: 'unknown' });
      socket?.receive({ type: 'auth', success: false });
    }
    if (recovery === 'event') {
      await expect(
        handle[Symbol.asyncIterator]().next(),
      ).resolves.toMatchObject({ done: false });
    }
    const result = expect(
      handle[Symbol.asyncIterator]().next(),
    ).rejects.toMatchObject({ status: 401 });
    const remaining = recovery === 'none' ? 0 : 2;
    for (let attempt = 0; attempt < remaining; attempt++) {
      await unavailable();
      expect(ControlledSocket.sockets).toHaveLength(++connections);
    }
    await unavailable();
    expect(ControlledSocket.sockets).toHaveLength(connections);
    await result;
    await handle.close();
    session.close();
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each([
    'before',
    'after',
  ])('Polybolt reauthenticates once when the token changes %s the initial ACK and stays open on rejection', async (timing) => {
    const original = pair();
    const replacement = pair(1);
    const session = createBearerSession(
      {
        ...unusedRequests,
        refresh: async () => ({ ...replacement, identity, expiresIn: 900 }),
      },
      { ...original, identity, expiresIn: 900 },
    );
    const failed = vi.fn();
    const connection = new PolyboltConnection({
      session,
      createAuthentication: bearerSocketAuthentication(session),
      url: 'wss://synthetic.invalid/prices',
    });
    await connection.open({
      subscribed: vi.fn(),
      event: vi.fn(),
      dropped: vi.fn(),
      disconnected: vi.fn(),
      failed,
    });
    ControlledSocket.accept = false;
    const initial = connection.authorize();
    await vi.advanceTimersByTimeAsync(110);
    const socket = ControlledSocket.sockets[0];
    if (timing === 'before') await session.refresh();
    socket?.receive({ op: 'authed', rid: socket.frames[0]?.rid });
    await initial;
    if (timing === 'after') await session.refresh();
    await vi.advanceTimersByTimeAsync(110);
    const renewal = socket?.frames.at(-1);
    expect(renewal).toMatchObject({
      op: 'auth',
      auth: { accessToken: replacement.accessToken },
    });
    expect(renewal?.rid).not.toBe(socket?.frames[0]?.rid);
    socket?.receive({ op: 'authed', rid: 'wrong-rid' });
    socket?.receive({ op: 'error', code: 'auth_invalid', rid: renewal?.rid });
    await vi.advanceTimersByTimeAsync(0);
    expect(socket?.readyState).toBe(1);
    expect(socket?.frames).toHaveLength(2);
    expect(failed).not.toHaveBeenCalled();
    expect(JSON.stringify(socket?.frames)).not.toContain('refresh');
    await connection.close();
    session.close();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('Combos sends no CLOB API-key credentials, renews on the same connection, and cleans up', async () => {
    const session = createBearerSession(
      {
        ...unusedRequests,
        refresh: async () => ({ ...pair(1), identity, expiresIn: 900 }),
      },
      { ...pair(), identity, expiresIn: 900 },
    );
    const manager = maker(session);
    const rfq = await manager.connect();
    await session.refresh();
    await vi.advanceTimersByTimeAsync(0);
    const frames = ControlledSocket.sockets[0]?.frames;
    expect(frames).toEqual([
      { type: 'auth', auth: { accessToken: pair().accessToken } },
      { type: 'auth', auth: { accessToken: pair(1).accessToken } },
    ]);
    expect(JSON.stringify(frames)).not.toContain('refresh');
    await rfq.close();
    await manager.shutdown();
    session.close();
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each([
    'timeout',
    'auth_unavailable',
  ])('RFQ retries a failed reconnect on a fresh socket after %s', async (failure) => {
    const session = createBearerSession(
      {
        ...unusedRequests,
        refresh: async () => ({ ...pair(1), identity, expiresIn: 900 }),
      },
      { ...pair(), identity, expiresIn: 900 },
    );
    const manager = maker(session);
    const rfq = await manager.connect();
    ControlledSocket.accept = false;
    ControlledSocket.sockets[0]?.disconnect(1006, 'lost');
    await vi.advanceTimersByTimeAsync(1_000);
    const stalled = ControlledSocket.sockets[1];
    expect(stalled?.frames).toEqual([
      { type: 'auth', auth: { accessToken: pair().accessToken } },
    ]);

    ControlledSocket.accept = true;
    if (failure === 'auth_unavailable')
      stalled?.receive({ type: 'auth', success: false, error: failure });
    await vi.advanceTimersByTimeAsync(30_000);
    expect(stalled?.readyState).toBe(ControlledSocket.CLOSED);
    expect(ControlledSocket.sockets).toHaveLength(3);

    await session.refresh();
    await vi.advanceTimersByTimeAsync(0);
    expect(ControlledSocket.sockets[2]?.frames).toEqual([
      { type: 'auth', auth: { accessToken: pair().accessToken } },
      { type: 'auth', auth: { accessToken: pair(1).accessToken } },
    ]);
    await rfq.close();
    await manager.shutdown();
    session.close();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('RFQ catches up after a refresh during the handshake and listens once after reconnect', async () => {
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
      { ...pair(), identity, expiresIn: 900 },
    );
    const manager = maker(session);
    ControlledSocket.accept = false;
    const connecting = manager.connect();
    await vi.advanceTimersByTimeAsync(0);
    const first = ControlledSocket.sockets[0];
    await session.refresh();
    expect(first?.frames).toHaveLength(1);
    first?.receive({ type: 'auth', success: true });
    const rfq = await connecting;
    expect(first?.frames.at(-1)).toEqual({
      type: 'auth',
      auth: { accessToken: pair(1).accessToken },
    });
    first?.receive({ type: 'auth', success: true });
    await vi.advanceTimersByTimeAsync(11_000);
    expect(first?.frames).toHaveLength(2);
    first?.disconnect();
    ControlledSocket.accept = true;
    await vi.advanceTimersByTimeAsync(1_000);
    await session.refresh();
    await vi.advanceTimersByTimeAsync(0);
    expect(ControlledSocket.sockets[1]?.frames).toEqual([
      { type: 'auth', auth: { accessToken: pair(1).accessToken } },
      { type: 'auth', auth: { accessToken: pair(2).accessToken } },
    ]);
    await rfq.close();
    await manager.shutdown();
    session.close();
    expect(vi.getTimerCount()).toBe(0);
  });
});

it('keeps the CLOB handle across idle expiry after rejected renewal', async () => {
  const expiring = pair();
  const replacement = pair(1);
  const session = createBearerSession(
    {
      ...unusedRequests,
      refresh: async () => ({ ...replacement, identity, expiresIn: 900 }),
    },
    { ...expiring, identity, expiresIn: 60 },
  );
  const manager = new ClobUserWebSocketManager({
    session,
    createAuthentication: bearerSocketAuthentication(session),
    url: 'wss://synthetic.invalid/user',
  });
  const handle = await manager.subscribe({ topic: 'user' });
  ControlledSocket.accept = false;
  await session.refresh();
  ControlledSocket.sockets[0]?.receive({ type: 'auth', success: false });
  await vi.advanceTimersByTimeAsync(0);
  ControlledSocket.accept = true;
  await vi.advanceTimersByTimeAsync(91_000);
  expect(ControlledSocket.sockets).toHaveLength(2);
  expect(ControlledSocket.sockets[1]?.frames).toEqual([
    { type: 'user', auth: { accessToken: replacement.accessToken } },
  ]);
  await handle.close();
  session.close();
  expect(vi.getTimerCount()).toBe(0);
});

function endingSession(): ReturnType<typeof createBearerSession> {
  return createBearerSession(
    {
      ...unusedRequests,
      refresh: async () => {
        throw new RequestRejectedError('Session renewal rejected.', {
          status: 401,
          code: 'invalid_refresh_token',
        });
      },
    },
    { ...pair(), identity, expiresIn: 900 },
  );
}

it('ends CLOB handles when the session ends while the socket is down', async () => {
  const session = endingSession();
  const manager = new ClobUserWebSocketManager({
    session,
    createAuthentication: bearerSocketAuthentication(session),
    url: 'wss://synthetic.invalid/user',
  });
  const handle = await manager.subscribe({ topic: 'user' });
  const ended = expect(
    handle[Symbol.asyncIterator]().next(),
  ).rejects.toMatchObject({ code: 'invalid_refresh_token' });
  ControlledSocket.sockets[0]?.disconnect(1006, '');
  await expect(session.refresh()).rejects.toThrow(RequestRejectedError);
  await vi.advanceTimersByTimeAsync(60_000);
  await ended;
  // Reconnecting cannot recover an ended session, so no new socket is opened.
  expect(ControlledSocket.sockets).toHaveLength(1);
  session.close();
  expect(vi.getTimerCount()).toBe(0);
});

it('ends a maker session when the session ends while the socket is down', async () => {
  const session = endingSession();
  const manager = maker(session);
  const rfq = await manager.connect();
  const ended = expect(
    rfq[Symbol.asyncIterator]().next(),
  ).rejects.toMatchObject({ code: 'invalid_refresh_token' });
  ControlledSocket.sockets[0]?.disconnect(1006, '');
  await expect(session.refresh()).rejects.toThrow(RequestRejectedError);
  await vi.advanceTimersByTimeAsync(60_000);
  await ended;
  expect(ControlledSocket.sockets).toHaveLength(1);
  await manager.shutdown();
  session.close();
  expect(vi.getTimerCount()).toBe(0);
});

it('rejects a maker session when the quoter rejects the access token', async () => {
  const session = createBearerSession(
    {
      ...unusedRequests,
      refresh: async () => ({ ...pair(1), identity, expiresIn: 900 }),
    },
    { ...pair(), identity, expiresIn: 900 },
  );
  const manager = maker(session);
  ControlledSocket.accept = false;
  const connecting = manager.connect();
  const rejected = expect(connecting).rejects.toMatchObject({
    name: 'RequestRejectedError',
    code: 'auth_invalid',
  });
  await vi.advanceTimersByTimeAsync(0);
  ControlledSocket.sockets[0]?.receive({
    type: 'auth',
    success: false,
    error: 'auth_invalid',
  });
  await rejected;
  await vi.advanceTimersByTimeAsync(0);
  expect(ControlledSocket.sockets[0]?.readyState).toBe(3);
  await manager.shutdown();
  session.close();
  expect(vi.getTimerCount()).toBe(0);
});

it.each([
  'close',
  'disconnect',
])('Polybolt ignores an initial ACK invalidated by %s before its continuation', async (stop) => {
  const session = createBearerSession(
    {
      ...unusedRequests,
      refresh: async () => ({ ...pair(1), identity, expiresIn: 900 }),
    },
    { ...pair(), identity, expiresIn: 900 },
  );
  const sessionTimers = vi.getTimerCount();
  const changes = vi.spyOn(session, 'onChange');
  const connection = new PolyboltConnection({
    session,
    createAuthentication: bearerSocketAuthentication(session),
    url: 'wss://synthetic.invalid/prices',
  });
  await connection.open({
    subscribed: vi.fn(),
    event: vi.fn(),
    dropped: vi.fn(),
    disconnected: vi.fn(),
    failed: vi.fn(),
  });
  ControlledSocket.accept = false;
  const authorized = connection.authorize();
  const rejected = expect(authorized).rejects.toMatchObject({
    name: 'TransportError',
  });
  await vi.advanceTimersByTimeAsync(110);
  const socket = ControlledSocket.sockets[0];
  socket?.receive({ op: 'authed', rid: socket.frames[0]?.rid });
  const closing = stop === 'close' ? connection.close() : undefined;
  if (stop === 'disconnect') socket?.disconnect(1006, 'lost');
  try {
    await rejected;
    await closing;
    expect(changes).not.toHaveBeenCalled();
    await connection.close();
    expect(vi.getTimerCount()).toBe(sessionTimers);
  } finally {
    await connection.close();
    session.close();
    expect(vi.getTimerCount()).toBe(0);
  }
});

it.each([
  'shutdown',
  'disconnect',
])('RFQ ignores an initial ACK invalidated by %s before its continuation', async (stop) => {
  const session = createBearerSession(
    {
      ...unusedRequests,
      refresh: async () => ({ ...pair(1), identity, expiresIn: 900 }),
    },
    { ...pair(), identity, expiresIn: 900 },
  );
  const sessionTimers = vi.getTimerCount();
  const changes = vi.spyOn(session, 'onChange');
  const manager = maker(session);
  ControlledSocket.accept = false;
  const connecting = manager.connect();
  const rejected = expect(connecting).rejects.toMatchObject({
    name: 'TransportError',
  });
  await vi.advanceTimersByTimeAsync(0);
  const socket = ControlledSocket.sockets[0];
  socket?.receive({ type: 'auth', success: true });
  const closing = stop === 'shutdown' ? manager.shutdown() : undefined;
  if (stop === 'disconnect') socket?.disconnect(1006, 'lost');
  try {
    await rejected;
    await closing;
    expect(changes).not.toHaveBeenCalled();
    await manager.shutdown();
    expect(vi.getTimerCount()).toBe(sessionTimers);
  } finally {
    await manager.shutdown();
    session.close();
    expect(vi.getTimerCount()).toBe(0);
  }
});
