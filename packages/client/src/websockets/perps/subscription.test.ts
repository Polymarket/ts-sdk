import { PerpsKlineInterval } from '@polymarket/bindings/perps';
import { ws } from 'msw';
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
import { production } from '../../environments';
import { captureConnection, collectFrames, waitForNextEvent } from '../testing';
import { PerpsSubscriptionManager } from './subscription';

const perpsSubscriptions = ws.link(production.perps.accountWs);
const server = setupServer();
const manager = new PerpsSubscriptionManager({
  url: production.perps.accountWs,
});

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

  it('keeps the three native-unit topics pending a retail scale witness', async () => {
    for (const subscription of [
      { topic: 'perps.book', instrumentId: 1 },
      { topic: 'perps.trades', instrumentId: 1 },
      {
        topic: 'perps.candles',
        instrumentId: 1,
        interval: PerpsKlineInterval.OneMinute,
      },
    ] as const)
      await expect(manager.subscribe(subscription)).rejects.toThrow(
        'precision',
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
