import { PerpsKlineInterval } from '@polymarket/bindings/perps';
import { HttpResponse, http, ws } from 'msw';
import { setupServer } from 'msw/node';
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from 'vitest';
import { createPublicClient } from '../../clients';
import { production } from '../../environments';
import { ServiceClient } from '../../ServiceClient';
import { captureConnection, collectFrames, waitForNextEvent } from '../testing';
import { PerpsSubscriptionManager } from './subscription';

const perpsSubscriptions = ws.link(production.perps.accountWs);
const server = setupServer();
const manager = new PerpsSubscriptionManager({
  url: production.perps.accountWs,
  api: new ServiceClient({ root: production.perps.rest }),
});

// Refuse the first installation from market 10, then serve quotes on the same socket.
function drainingBbo(op: 'subscribe' | 'resync', retryAfterMs: number) {
  const requestIds: number[] = [];
  const refusal = Promise.withResolvers<void>();
  const quote = {
    type: 'bbo',
    schema: 0,
    wal_identity: '91',
    ch: 'bbo::10',
    ts: 1,
    ets: null,
    sq: '42',
    data: { iid: 10, bp: '123.45', bq: '1', ap: '123.50', aq: '2' },
  };
  server.use(
    perpsSubscriptions.addEventListener('connection', ({ client }) => {
      client.addEventListener('message', (event) => {
        const command = JSON.parse(String(event.data));
        if (command.channel !== 'bbo' || command.market !== 10) return;
        if (op === 'resync' && command.op === 'subscribe') {
          client.send(JSON.stringify({ ...quote, sq: '41' }));
          client.send(
            JSON.stringify({ type: 'gap', schema: 0, action: 'resubscribe' }),
          );
        }
        if (command.op !== op) return;
        requestIds.push(command.request_id);
        if (requestIds.length === 1) {
          client.send(
            JSON.stringify({
              type: 'error',
              schema: 0,
              code: 'draining',
              request_id: command.request_id,
              retryable: true,
              retry_after_ms: retryAfterMs,
            }),
          );
          refusal.resolve();
        } else {
          client.send(JSON.stringify(quote));
        }
      });
    }),
  );
  return { requestIds, refused: refusal.promise };
}

describe('PerpsSubscriptionManager', () => {
  beforeAll(() => {
    server.listen({ onUnhandledRequest: 'bypass' });
  });

  afterEach(async () => {
    await manager.close();
    server.resetHandlers();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  afterAll(() => {
    server.close();
  });

  it('shares a socket for all-market and specific handles and sends one native command per selector', async () => {
    const frames = collectFrames(server, perpsSubscriptions);
    const single = await manager.subscribe({
      instrumentId: 1,
      topic: 'perps.tickers',
    });
    await manager.subscribe({ topic: 'perps.tickers' });
    await manager.subscribe({ topic: 'perps.statistics' });
    const duplicate = await manager.subscribe({ topic: 'perps.tickers' });
    await duplicate.close();
    await single.close();
    await vi.waitFor(() =>
      expect(frames).toEqual([
        {
          request_id: expect.any(Number),
          op: 'subscribe',
          channel: 'tickers',
          market: 1,
        },
        {
          request_id: expect.any(Number),
          op: 'subscribe',
          channel: 'tickers::all',
        },
        {
          request_id: expect.any(Number),
          op: 'subscribe',
          channel: 'statistics::all',
        },
        {
          request_id: expect.any(Number),
          op: 'unsubscribe',
          channel: 'tickers',
          market: 1,
        },
      ]),
    );
  });

  it('delivers a ready statistic after the cold pending control and drops v1 frames', async () => {
    const connection = captureConnection(server, perpsSubscriptions);
    const handle = await manager.subscribe({
      topic: 'perps.statistics',
      instrumentId: 1,
    });
    const next = waitForNextEvent(handle);
    await connection.send({
      schema: 0,
      type: 'error',
      code: 'statistics_pending',
      market: 1,
      seq: '5',
      ch: 'statistics::1',
    });
    await connection.send({
      ch: 'statistics::1',
      data: { iid: 1, vol: '99', open: '1', klines: [] },
      sq: '5',
      ts: 0,
      ets: 0,
    });
    await connection.send({
      schema: 0,
      type: 'statistics',
      wal_identity: '1',
      ch: 'statistics::1',
      market: 1,
      data: { iid: 1, vol: '7.1', open: '1', klines: [] },
      sq: '6',
      ts: 1,
      ets: null,
    });
    await expect(next).resolves.toMatchObject({
      value: {
        topic: 'perps.statistics',
        payload: { volume: '7.1' },
        sequence: '6',
      },
    });
  });

  it('resyncs active selectors after a gap', async () => {
    const frames: Record<string, unknown>[] = [];
    server.use(
      perpsSubscriptions.addEventListener('connection', ({ client }) => {
        client.addEventListener('message', (event) => {
          const frame = JSON.parse(String(event.data));
          frames.push(frame);
          if (frame.op === 'subscribe')
            client.send(
              JSON.stringify({ schema: 0, type: 'gap', action: 'resubscribe' }),
            );
        });
      }),
    );
    await manager.subscribe({ topic: 'perps.bbo', instrumentId: 2 });
    await vi.waitFor(() =>
      expect(frames).toEqual(
        ['subscribe', 'resync'].map((op) => ({
          op,
          channel: 'bbo',
          market: 2,
          request_id: expect.any(Number),
        })),
      ),
    );
  });

  it.each([
    'subscribe',
    'resync',
  ] as const)('keeps the same quote iterator through a retryable %s refusal', async (op) => {
    vi.useFakeTimers();
    const retryAfterMs = 275;
    const { requestIds, refused } = drainingBbo(op, retryAfterMs);
    const handle = await createPublicClient().subscribe([
      { topic: 'perps.bbo', instrumentId: 10 },
    ]);
    const iterator = handle[Symbol.asyncIterator]();
    try {
      await refused;
      await vi.advanceTimersByTimeAsync(0);
      if (op === 'resync')
        await expect(iterator.next()).resolves.toMatchObject({
          value: { sequence: '41' },
        });
      await vi.advanceTimersByTimeAsync(retryAfterMs - 1);
      expect(requestIds).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(1);
      expect(requestIds).toHaveLength(2);
      expect(requestIds[1]).not.toBe(requestIds[0]);
      await expect(iterator.next()).resolves.toMatchObject({
        done: false,
        value: { sequence: '42', payload: { bidPrice: '123.45' } },
      });
    } finally {
      await handle.close();
    }
  });

  it('cancels a pending drain retry when the last handle for its channel closes', async () => {
    vi.useFakeTimers();
    const { requestIds, refused } = drainingBbo('subscribe', 275);
    const client = createPublicClient();
    const other = await client.subscribe([
      { topic: 'perps.bbo', instrumentId: 20 },
    ]);
    const handle = await client.subscribe([
      { topic: 'perps.bbo', instrumentId: 10 },
    ]);
    try {
      await refused;
      await vi.advanceTimersByTimeAsync(0);
      await handle.close();
      await vi.advanceTimersByTimeAsync(300);
      expect(requestIds).toHaveLength(1);
    } finally {
      await handle.close();
      await other.close();
    }
  });

  it('reports incomplete all-market coverage on the affected handle', async () => {
    server.use(
      perpsSubscriptions.addEventListener('connection', ({ client }) => {
        client.addEventListener('message', (event) => {
          const frame = JSON.parse(String(event.data));
          if (frame.channel === 'tickers::all' && frame.op === 'subscribe')
            client.send(
              JSON.stringify({
                schema: 0,
                type: 'selector',
                request_id: frame.request_id,
                coverage: [{ market: 4, coverage: 'redirect' }],
              }),
            );
        });
      }),
    );
    await manager.subscribe({ topic: 'perps.bbo', instrumentId: 1 });
    const all = await manager.subscribe({ topic: 'perps.tickers' });
    await expect(waitForNextEvent(all)).rejects.toThrow(
      'coverage is incomplete',
    );
  });

  it('requires the negotiated public protocol', async () => {
    const offers: string[] = [];
    class NoEcho extends EventTarget {
      static readonly OPEN = 1;
      static readonly CLOSED = 3;
      readyState = 0;
      readonly protocol = '';
      constructor(_url: string, protocol: string) {
        super();
        offers.push(protocol);
        queueMicrotask(() => {
          this.readyState = 1;
          this.dispatchEvent(new Event('open'));
        });
      }
      close() {
        this.readyState = 3;
        this.dispatchEvent(new Event('close'));
      }
    }
    vi.stubGlobal('WebSocket', NoEcho);
    try {
      await expect(
        manager.subscribe({ topic: 'perps.bbo', instrumentId: 1 }),
      ).rejects.toThrow('negotiate');
      expect(offers).toEqual(['matchbox-push-v0']);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('delivers book, trade and candle decimals from the first frame using one catalog lookup', async () => {
    const reads: string[] = [];
    server.use(
      http.get(
        `${production.perps.rest}/v1/info/instruments`,
        ({ request }) => {
          reads.push(new URL(request.url).search);
          return HttpResponse.json([
            { instrument_id: 10, price_decimals: 2, quantity_decimals: 4 },
          ]);
        },
      ),
    );
    const native = { schema: 0, market: 10, wal_identity: '91', seq: '42' };
    const book = {
      ...native,
      type: 'book_snapshot',
      depth: 20,
      bids: [['12345', '7']],
      asks: [],
    };
    const trades = {
      ...native,
      type: 'trades',
      omitted: '0',
      trades: [
        [
          '41',
          true,
          '1000000',
          '7',
          '86415',
          [['9007199254740993', '7', '86415']],
        ],
      ],
    };
    const candle = {
      ...native,
      type: 'candle',
      ts: 1,
      ets: null,
      status: 'ready',
      interval: '1m',
      candles: [['0', '12345', '12350', '12300', '12349', '7', '1', false]],
    };
    const frames = new Map<string, unknown>([
      ['book::10', book],
      ['trades', trades],
      ['candles', candle],
    ]);
    server.use(
      perpsSubscriptions.addEventListener('connection', ({ client }) => {
        client.addEventListener('message', (event) => {
          const command = JSON.parse(String(event.data));
          if (command.op === 'subscribe')
            client.send(JSON.stringify(frames.get(command.channel)));
        });
      }),
    );
    const client = createPublicClient();
    const stream = await client.subscribe([
      { topic: 'perps.book', instrumentId: 10 },
      { topic: 'perps.trades', instrumentId: 10 },
      {
        topic: 'perps.candles',
        instrumentId: 10,
        interval: PerpsKlineInterval.OneMinute,
      },
    ]);
    try {
      const received = [];
      for await (const event of stream) {
        received.push(event);
        if (received.length === 3) break;
      }
      expect(received).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            type: 'book',
            payload: expect.objectContaining({
              bids: [{ price: '123.45', quantity: '0.0007' }],
            }),
          }),
          expect.objectContaining({
            type: 'trade',
            payload: [
              expect.objectContaining({
                price: '123.45',
                quantity: '0.0007',
                tradeId: '9007199254740993',
              }),
            ],
          }),
          expect.objectContaining({
            type: 'candle',
            payload: expect.objectContaining({
              candles: [
                expect.objectContaining({
                  open: '123.45',
                  close: '123.49',
                  volume: '0.0007',
                }),
              ],
            }),
          }),
        ]),
      );
      expect(reads).toEqual(['?instrument_id=10']);
    } finally {
      await stream.close();
    }
  });

  it('refreshes instrument decimals on resync before decoding the replacement snapshot', async () => {
    let decimals = 2;
    server.use(
      http.get(`${production.perps.rest}/v1/info/instruments`, () =>
        HttpResponse.json([
          { instrument_id: 10, price_decimals: decimals, quantity_decimals: 4 },
        ]),
      ),
    );
    server.use(
      perpsSubscriptions.addEventListener('connection', ({ client }) => {
        client.addEventListener('message', (event) => {
          const command = JSON.parse(String(event.data));
          if (command.op === 'unsubscribe') return;
          client.send(
            JSON.stringify({
              schema: 0,
              market: 10,
              wal_identity: '91',
              seq: '42',
              type: 'book_snapshot',
              depth: 20,
              bids: [['12345', '7']],
              asks: [],
            }),
          );
          if (command.op === 'subscribe') {
            decimals = 3;
            client.send(
              JSON.stringify({ schema: 0, type: 'gap', action: 'resubscribe' }),
            );
          }
        });
      }),
    );
    const book = await manager.subscribe({
      topic: 'perps.book',
      instrumentId: 10,
    });
    const prices = [];
    for await (const event of book) {
      if (event.topic === 'perps.book')
        prices.push(event.payload.bids[0]?.price);
      if (prices.length === 2) break;
    }
    expect(prices).toEqual(['123.45', '12.345']);
  });

  it('reports a missing instrument to the affected iterator', async () => {
    server.use(
      http.get(`${production.perps.rest}/v1/info/instruments`, () =>
        HttpResponse.json([]),
      ),
    );
    const book = await manager.subscribe({
      topic: 'perps.book',
      instrumentId: 10,
    });
    await expect(waitForNextEvent(book)).rejects.toThrow(
      'Missing precision for Perps instrument 10',
    );
  });

  it('reconnects and resubscribes active channels after an unexpected close', {
    timeout: 5_000,
  }, async () => {
    const connectionFrames: unknown[][] = [];
    let firstClient: { close: () => void } | undefined;

    server.use(
      perpsSubscriptions.addEventListener('connection', ({ client }) => {
        const frames: unknown[] = [];
        connectionFrames.push(frames);
        if (connectionFrames.length === 1) firstClient = client;
        client.addEventListener('message', (event) => {
          frames.push(JSON.parse(String(event.data)));
        });
      }),
    );

    vi.useFakeTimers();

    await manager.subscribe({ instrumentId: 1, topic: 'perps.bbo' });

    await vi.waitFor(() => {
      expect(connectionFrames[0] ?? []).toEqual([
        {
          request_id: expect.any(Number),
          op: 'subscribe',
          channel: 'bbo',
          market: 1,
        },
      ]);
    });

    firstClient?.close();
    await vi.advanceTimersToNextTimer();

    await vi.waitFor(() => {
      expect(connectionFrames[1] ?? []).toEqual([
        {
          request_id: expect.any(Number),
          op: 'subscribe',
          channel: 'bbo',
          market: 1,
        },
      ]);
    });
  });
});
