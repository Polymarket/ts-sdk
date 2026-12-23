import { expectEvmAddress } from '@polymarket/types';
import type { WebSocketLink } from 'msw';
import type { SetupServerApi } from 'msw/node';
import { expect, vi } from 'vitest';
import { TransportError } from '../errors';
import { createBearerSession } from '../session';

export const unusedRequests = {
  bind: () => expect.unreachable('Unexpected wallet bind'),
  logout: () => expect.unreachable('Unexpected logout'),
};

export type CapturedConnection = {
  close(): Promise<void>;
  send(data: unknown): Promise<void>;
};

export function collectFrames(
  server: SetupServerApi,
  link: WebSocketLink,
): unknown[] {
  const frames: unknown[] = [];

  server.use(
    link.addEventListener('connection', ({ client }) => {
      client.addEventListener('message', (event) => {
        frames.push(JSON.parse(String(event.data)));
      });
    }),
  );

  return frames;
}

export function captureConnection(
  server: SetupServerApi,
  link: WebSocketLink,
): CapturedConnection {
  let clientConnection:
    | { close: () => void; send: (data: string) => void }
    | undefined;

  server.use(
    link.addEventListener('connection', ({ client }) => {
      clientConnection = client;
    }),
  );

  async function getClient(): Promise<NonNullable<typeof clientConnection>> {
    await vi.waitFor(() => {
      expect(clientConnection).toBeDefined();
    });
    if (clientConnection === undefined) {
      throw new Error('Expected websocket connection.');
    }
    return clientConnection;
  }

  return {
    async close() {
      const client = await getClient();
      client.close();
    },
    async send(data) {
      const client = await getClient();
      client.send(JSON.stringify(data));
    },
  };
}

export function waitForNextEvent<TEvent>(
  handle: AsyncIterable<TEvent>,
): Promise<IteratorResult<TEvent>> {
  return handle[Symbol.asyncIterator]().next();
}

export type ExpectDropsUnknownFrameOptions<TEvent> = {
  /**
   * Frames sent before the unknown frame that the stream treats as expected
   * control frames (for example request acknowledgements); like unknown
   * frames, they must not produce events.
   */
  expectedControlFrames?: unknown[];
  /** `toMatchObject` matcher for the event produced by `validFrame`. */
  expectedEvent: unknown;
  link: WebSocketLink;
  server: SetupServerApi;
  /**
   * Opens the stream under test and returns its event iterable plus a
   * cleanup callback.
   */
  subscribe: () => Promise<{
    close: () => Promise<void>;
    events: AsyncIterable<TEvent>;
  }>;
  unknownFrame: unknown;
  validFrame: unknown;
};

/**
 * Asserts the shared unknown-frame contract for a websocket stream: an
 * unrecognized frame is dropped without emitting an event, and the connection
 * and subscription survive — proven by the valid frame sent afterwards being
 * delivered as the next event.
 */
export async function expectDropsUnknownFrame<TEvent>(
  options: ExpectDropsUnknownFrameOptions<TEvent>,
): Promise<void> {
  const connection = captureConnection(options.server, options.link);
  const { close, events } = await options.subscribe();

  try {
    const next = waitForNextEvent(events);

    for (const frame of options.expectedControlFrames ?? []) {
      await connection.send(frame);
    }
    await connection.send(options.unknownFrame);
    await connection.send(options.validFrame);

    await expect(next).resolves.toMatchObject({
      done: false,
      value: options.expectedEvent,
    });
  } finally {
    await close();
  }
}

/** A bearer session for socket tests. */
export function testSession(): ReturnType<typeof createBearerSession> {
  return createBearerSession(
    {
      ...unusedRequests,
      refresh: () =>
        Promise.reject(new TransportError('Renewal is not used in this test.')),
    },
    {
      accessToken: 'test-access',
      refreshToken: 'test-refresh',
      identity: {
        signer: expectEvmAddress('0x0000000000000000000000000000000000000001'),
      },
      expiresIn: 900,
    },
  );
}

type SentSubscription = {
  channel: string;
  filter: { symbol: string; window_seconds?: number; provider?: string };
};
type SentOperation = {
  op: string;
  rid: string;
  subscriptions?: SentSubscription[];
};

// Controlled WebSocket boundary: real pool, session, request encoding and
// acknowledgement parsing run together without a metered connection.
export class TestWebSocket extends EventTarget {
  static OPEN = 1;
  static CLOSING = 2;
  static CLOSED = 3;
  static connections: TestWebSocket[] = [];
  static servedProvider: (
    subscription: SentSubscription,
  ) => string | undefined = () => undefined;
  readyState = 0;
  readonly operations: SentOperation[] = [];
  readonly frames: Record<string, unknown>[] = [];

  constructor() {
    super();
    TestWebSocket.connections.push(this);
    queueMicrotask(() => {
      this.readyState = TestWebSocket.OPEN;
      this.dispatchEvent(new Event('open'));
    });
  }

  send(data: string): void {
    if (data === 'PING') {
      this.dispatchEvent(new MessageEvent('message', { data: 'PONG' }));
      return;
    }
    const frame = JSON.parse(data) as SentOperation & Record<string, unknown>;
    const { op, rid, subscriptions } = frame;
    this.frames.push(frame);
    this.operations.push({ op, rid, subscriptions });
    if (op === 'auth' || op === 'ping') {
      this.receive({ op: op === 'auth' ? 'authed' : 'pong', rid });
      return;
    }
    for (const subscription of subscriptions ?? [])
      this.receive({
        op: op === 'subscribe' ? 'subscribed' : 'unsubscribed',
        rid,
        channel: subscription.channel,
        provider:
          op === 'subscribe'
            ? TestWebSocket.servedProvider(subscription)
            : undefined,
      });
  }

  receive(frame: object): void {
    this.dispatchEvent(
      new MessageEvent('message', { data: JSON.stringify(frame) }),
    );
  }

  disconnect(): void {
    this.readyState = TestWebSocket.CLOSED;
    this.dispatchEvent(
      new CloseEvent('close', { code: 4002, reason: 'Slow consumer.' }),
    );
  }

  close(): void {
    this.readyState = TestWebSocket.CLOSED;
    this.dispatchEvent(new Event('close'));
  }
}
