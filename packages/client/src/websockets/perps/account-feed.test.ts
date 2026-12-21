import { PerpsAccountIdSchema } from '@polymarket/bindings/perps';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PerpsAccountFeed } from './account-feed';

class TestSocket extends EventTarget {
  static readonly OPEN = 1;
  static readonly CLOSED = 3;
  static readonly CLOSING = 2;
  static latest: TestSocket;
  static echo = 'matchbox-push-v0-account';
  readyState = 0;
  protocol = TestSocket.echo;
  readonly send = vi.fn();
  constructor(
    readonly url: string,
    readonly offered: string,
  ) {
    super();
    TestSocket.latest = this;
    queueMicrotask(() => {
      this.readyState = 1;
      this.dispatchEvent(new Event('open'));
    });
  }
  receive(frame: unknown): void {
    this.dispatchEvent(
      new MessageEvent('message', { data: JSON.stringify(frame) }),
    );
  }
  close(): void {
    this.readyState = 3;
    this.dispatchEvent(new Event('close'));
  }
}
const challenge = {
  type: 'challenge',
  schema: 0,
  plane: '0000000000000001',
  wal_identity: '91',
  seq: '43',
  nonce: '00'.repeat(32),
};
const request = {
  type: 'subscribed',
  schema: 0,
  request_id: 1,
  subscription_id: 'account::7',
  op: 'subscribe',
  generation_id: 'generation',
  cut: { wal_identity: '91', seq: '43' },
  delivery: 'snapshot',
};
function setup(includeBuilderFills = false) {
  vi.stubGlobal('WebSocket', TestSocket);
  const options = {
    url: 'wss://perps.example/account',
    accountId: PerpsAccountIdSchema.parse(7),
    accountProof: vi.fn(() => 'test-proof'),
    includeBuilderFills,
    onBuilderFills: vi.fn(),
    onResync: vi.fn(),
    onPublication: vi.fn(),
    onNotification: vi.fn(),
    onDisconnect: vi.fn(),
    onTerminal: vi.fn(),
  };
  const feed = new PerpsAccountFeed(options);
  return { feed, options };
}

function builderReport(earningId: string) {
  return {
    type: 'builder_fills',
    schema: 0,
    family: 'builder_fills',
    account: 7,
    subscription_id: 'account::7',
    generation_id: 'generation',
    wal_identity: '91',
    seq: '44',
    record_cut: { wal_identity: '91', seq: '44' },
    timestamp: 1767225600000,
    fills: [
      {
        earning_id: earningId,
        trade_id: '18446744073709551615',
        order_id: '7',
        instrument_id: 10,
        trader: '0x1111111111111111111111111111111111111111',
        buy: true,
        price: '100',
        quantity: '0.0002',
        client_order_id: null,
        side: 'taker',
        timestamp: 1767225600000,
        sequence: '44',
        notional: '0.02',
        fee_asset: 'pUSD',
        fee: '0',
        builder_fee: '0.000008',
        total_fee: '0.000008',
        fee_rate: '0.0004',
      },
    ],
  };
}

describe('Perps account feed', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    TestSocket.echo = 'matchbox-push-v0-account';
  });
  it('offers the account protocol, authenticates the challenge, and confirms the installation before opening', async () => {
    const { feed, options } = setup();
    const opening = feed.connect();
    await vi.waitFor(() => expect(TestSocket.latest.readyState).toBe(1));
    const socket = TestSocket.latest;
    expect(socket.offered).toBe('matchbox-push-v0-account');
    socket.receive(challenge);
    expect(JSON.parse(socket.send.mock.calls[0]?.[0])).toEqual({
      op: 'subscribe',
      request_id: 1,
      channel: 'account',
      authorization: 'test-proof',
    });
    socket.receive(request);
    await opening;
    const update = {
      type: 'order_lifecycle',
      schema: 0,
      account: 7,
      generation_id: 'generation',
      wal_identity: '91',
      seq: '18446744073709551615',
      delivery: 'changes',
      changes: [
        {
          family: 'fill',
          facts: { trade_id: '18446744073709551615', hash: null },
        },
        { family: 'deposit', facts: { hash: 'deposit-hash' } },
      ],
    };
    socket.receive(update);
    expect(options.onPublication).toHaveBeenCalledWith({
      ...update,
      changes: [
        {
          family: 'fill',
          facts: { trade_id: '18446744073709551615', hash: undefined },
        },
        update.changes[1],
      ],
    });
    socket.receive({
      type: 'gap',
      schema: 0,
      wal_identity: '91',
      action: 'resubscribe',
    });
    expect(options.onResync).toHaveBeenCalledOnce();
    await feed.close();
  });
  it('keeps the account usable without a builder echo and reinstalls the selection after a gap', async () => {
    const { feed, options } = setup(true);
    try {
      const opening = feed.connect();
      await vi.waitFor(() => expect(TestSocket.latest.readyState).toBe(1));
      const first = TestSocket.latest;
      first.receive(challenge);
      expect(JSON.parse(first.send.mock.calls[0]?.[0])).toMatchObject({
        include: ['builder_fills'],
      });
      first.receive(request);
      await opening;
      first.receive(builderReport('first'));
      expect(options.onBuilderFills).not.toHaveBeenCalled();
      first.receive({
        type: 'order_lifecycle',
        schema: 0,
        account: 7,
        generation_id: 'generation',
        wal_identity: '91',
        seq: '44',
      });
      expect(options.onPublication).toHaveBeenCalledOnce();

      first.receive({ type: 'gap', schema: 0 });
      await vi.waitFor(() => expect(TestSocket.latest).not.toBe(first), {
        timeout: 2_000,
      });
      const next = TestSocket.latest;
      next.receive(challenge);
      expect(JSON.parse(next.send.mock.calls[0]?.[0])).toMatchObject({
        request_id: 2,
        include: ['builder_fills'],
      });
      next.receive({ ...request, request_id: 2, include: ['builder_fills'] });
      await feed.connect();
      for (const earningId of ['first', 'second'])
        next.receive(builderReport(earningId));
      expect(
        options.onBuilderFills.mock.calls.map(
          ([event]) => event.payload[0].earningId,
        ),
      ).toEqual(['first', 'second']);
      expect(options.onBuilderFills.mock.calls[0]?.[0]).toMatchObject({
        type: 'builderFill',
        channel: 'builderFills',
        sequence: '44',
        timestamp: 1767225600000,
        eventTimestamp: 1767225600000,
        payload: [{ tradeId: '18446744073709551615', builderFee: '0.000008' }],
      });
      expect(options.onPublication).toHaveBeenCalledOnce();
      next.receive({
        ...builderReport('other'),
        subscription_id: 'account::8',
      });
      expect(options.onBuilderFills).toHaveBeenCalledTimes(2);
      expect(options.onDisconnect).toHaveBeenLastCalledWith(
        expect.objectContaining({ message: 'Invalid Perps builder fills.' }),
      );
    } finally {
      await feed.close();
    }
  });
  it('merges mark updates into the full position image and recovers if the base is missing', async () => {
    const { feed, options } = setup();
    try {
      const opening = feed.connect();
      await vi.waitFor(() => expect(TestSocket.latest.readyState).toBe(1));
      const socket = TestSocket.latest;
      socket.receive(challenge);
      socket.receive(request);
      await opening;
      const envelope = {
        type: 'order_lifecycle',
        schema: 0,
        account: 7,
        generation_id: 'generation',
        wal_identity: '91',
      };
      socket.receive({
        ...envelope,
        seq: '44',
        delivery: 'snapshot',
        portfolio: {
          positions: [
            {
              market: 7,
              entry_price: '120',
              liquidation_price: '50',
              adl_index: '2',
            },
          ],
        },
      });
      const delta = {
        ...envelope,
        seq: '45',
        delivery: 'mark_delta',
        base_seq: '44',
        portfolio: {
          sequence: '45',
          equity: '100',
          available_order_margin: '90',
          initial_margin: '10',
          maintenance_margin: '5',
          total_position_value: '110',
          withdrawable: '85',
          in_liquidation: false,
          positions: [
            [
              7,
              '10',
              '5',
              '110',
              null,
              '2',
              '0.1',
              '1',
              '2',
              '1',
              { tier: null },
            ],
          ],
        },
      };
      socket.receive(delta);
      expect(
        options.onPublication.mock.lastCall?.[0].changes[0].facts,
      ).toMatchObject({
        equity: '100',
        positions: [
          {
            market: 7,
            entry_price: '120',
            liquidation_price: null,
            adl_index: null,
          },
        ],
      });
      expect(options.onResync).not.toHaveBeenCalled();
      expect(options.onDisconnect).not.toHaveBeenCalled();
      socket.receive({ ...delta, base_seq: '46' });
      expect(options.onDisconnect).toHaveBeenCalledWith(
        expect.objectContaining({
          message: expect.stringContaining('fresh snapshot'),
        }),
      );
      expect(options.onPublication).toHaveBeenCalledTimes(2);
    } finally {
      await feed.close();
    }
  });
  it('refuses a public-only echo before sending a proof', async () => {
    TestSocket.echo = 'matchbox-push-v0';
    const { feed, options } = setup();
    await expect(feed.connect()).rejects.toThrow('negotiate');
    expect(options.accountProof).not.toHaveBeenCalled();
    expect(TestSocket.latest.readyState).toBe(3);
    await feed.close();
  });
});
