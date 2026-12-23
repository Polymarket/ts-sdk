import {
  OrderSide,
  toDecimalString,
  toEpochMilliseconds,
} from '@polymarket/bindings';
import {
  PerpsChaseIdSchema,
  PerpsInstrumentIdSchema,
  PerpsTwapIdSchema,
} from '@polymarket/bindings/perps';
import { expect, it, vi } from 'vitest';
import {
  PerpsPartialProtectionError,
  RequestRejectedError,
  TransportError,
  UserInputError,
} from '../../errors';
import { createRetailApi } from './retail-api';
import {
  cancelRetailChase,
  controlRetailTwap,
  fetchRetailTwaps,
  placeRetailTrailingStop,
  startRetailChase,
  startRetailTwap,
} from './retail-strategies';
import { PerpsSessionTradingError } from './session';

it('converts duration, quantity and limit prices exactly and signs the native strategy payloads', async () => {
  const paths: string[] = [];
  const bodies: unknown[] = [];
  const credential = {
    writeProof: vi.fn(() => 'test-proof'),
    readProof: vi.fn(() => 'read-proof'),
  };
  const api = createRetailApi({
    root: 'https://perps.example',
    credential,
    fetch: async (input) => {
      const req = new Request(input);
      paths.push(new URL(req.url).pathname);
      bodies.push(await req.json());
      return Response.json({
        ok: true,
        wal_sequence: '8',
        ...(req.url.endsWith('/twap') ? { ts: 1700000000012 } : {}),
        order_id: '9007199254740993',
        parent_id: '9007199254740994',
      });
    },
  });
  const scales = async () => ({ priceDecimals: 2, quantityDecimals: 6 });
  const clientOrderId = '01'.repeat(16);
  const twap = {
    instrumentId: 2,
    clientOrderId,
    side: OrderSide.BUY,
    quantity: '10000000000.000001',
    durationMs: 300000,
    intervalMs: 30000,
    maxPrice: '140.12',
    slippageBps: 5,
    reduceOnly: true,
  };
  expect(await startRetailTwap(api, twap, scales)).toEqual({
    twapId: '9007199254740993',
    timestamp: 1700000000012,
  });
  expect(
    await startRetailChase(api, {
      instrumentId: 2,
      clientOrderId,
      side: OrderSide.SELL,
      quantity: '3',
      maxDistanceBps: 20,
    }),
  ).toEqual({ chaseId: '9007199254740994' });
  await expect(
    startRetailTwap(api, { ...twap, maxPrice: '140.123' }, scales),
  ).rejects.toThrow(UserInputError);
  expect(paths).toEqual(['/v1/orders/twap', '/v1/trade/chases']);
  expect(bodies).toEqual([
    {
      market_id: 2,
      client_order_id: clientOrderId,
      side: 'buy',
      total_lots: '10000000000000001',
      duration_ns: '300000000000',
      interval_ns: '30000000000',
      max_price_ticks: '14012',
      slip_bps: 5,
      reduce_only: true,
      randomize: false,
    },
    {
      iid: 2,
      buy: false,
      qty: '3',
      max_dist_bps: 20,
      po: true,
      ro: false,
      coid: clientOrderId,
    },
  ]);
});

it.each([
  'neither',
  'takeProfit',
  'stopLoss',
  'both',
  'unknown',
])('handles trailing protection receipts for %s', async (rejected) => {
  const refusal = {
    status: 'business_rejected',
    reject_label: 'invalid_price',
  };
  const zero = toDecimalString('0');
  const id = PerpsInstrumentIdSchema.parse(2);
  const api = createRetailApi({
    root: 'https://perps.example',
    credential: { readProof: () => '', writeProof: () => 'proof' },
    fetch: async (input) => {
      const req = new Request(input);
      expect(new URL(req.url).pathname).toBe('/v1/orders/batch');
      const { items } = await req.json();
      expect(items).toEqual([
        {
          type: 'place_trigger',
          client_trigger_id: '0',
          market_id: 2,
          scope: 'position',
          side: 'sell',
          quantity_lots: '0',
          kind: 'take_profit',
          trigger_price_ticks: '11000',
        },
        {
          type: 'place_trigger',
          client_trigger_id: '0',
          market_id: 2,
          scope: 'position',
          side: 'sell',
          quantity_lots: '250000',
          kind: 'stop_loss',
          trail_bps: 120,
          act: '10101',
        },
      ]);
      const results = [
        {
          index: 0,
          terminal:
            rejected === 'takeProfit' || rejected === 'both'
              ? refusal
              : { status: 'accepted', order_id: '9007199254740993' },
        },
        {
          index: 1,
          terminal:
            rejected === 'stopLoss' || rejected === 'both'
              ? refusal
              : { status: 'accepted', order_id: '9007199254740994' },
        },
      ];
      if (rejected === 'unknown')
        return Response.json({
          results: [results[0], { index: 1, error: 'outcome_unknown' }],
        });
      return Response.json({
        results: rejected === 'takeProfit' ? results.reverse() : results,
      });
    },
  });
  const placement = placeRetailTrailingStop(
    api,
    {
      instrumentId: id,
      takeProfit: { triggerPrice: '110' },
      stopLoss: {
        trailingBps: 120,
        activationPrice: '101.01',
        quantity: '0.25',
      },
    },
    async () => ({
      positions: [
        {
          instrumentId: id,
          symbol: 'TEST',
          size: toDecimalString('1'),
          entryPrice: zero,
          leverage: 1,
          cross: true,
          initialMargin: zero,
          maintenanceMargin: zero,
          positionValue: zero,
          liquidationPrice: zero,
          unrealizedPnl: zero,
          returnOnEquity: zero,
          cumulativeFunding: zero,
          adlIndex: 0,
        },
      ],
      margin: {
        totalAccountValue: zero,
        availableOrderMargin: zero,
        totalInitialMargin: zero,
        totalMaintenanceMargin: zero,
        totalPositionValue: zero,
      },
      withdrawable: zero,
      inLiquidation: false,
      feeTier: 0,
      timestamp: toEpochMilliseconds(1),
    }),
    async () => ({ quantityDecimals: 6, priceDecimals: 2 }),
  );
  if (rejected === 'unknown') {
    await expect(placement).rejects.toBeInstanceOf(TransportError);
    await expect(placement).rejects.toMatchObject({
      cause: [
        { status: 'ok', orderId: '9007199254740993' },
        { status: 'unknown' },
      ],
    });
    return;
  }
  if (rejected === 'both') {
    await expect(placement).rejects.toBeInstanceOf(RequestRejectedError);
    return;
  }
  if (rejected !== 'neither') {
    const error = await placement.catch((cause: unknown) => cause);
    expect(error).toBeInstanceOf(PerpsPartialProtectionError);
    expect(PerpsSessionTradingError.isError(error)).toBe(true);
    expect(error).toMatchObject({
      accepted:
        rejected === 'takeProfit'
          ? { stopLoss: { orderId: '9007199254740994' } }
          : { takeProfit: { orderId: '9007199254740993' } },
      rejectedLeg: rejected,
      reason: 'invalid_price',
    });
    return;
  }
  const result = await placement;
  expect(result.tpSl).toEqual({
    takeProfit: { orderId: '9007199254740993' },
    stopLoss: { orderId: '9007199254740994' },
  });
});

it('uses the exact parent ID for reads and controls and omits an unavailable creation time', async () => {
  const twapId = PerpsTwapIdSchema.parse('9007199254740993');
  const chaseId = PerpsChaseIdSchema.parse('18446744073709551615');
  const parent = {
    market: 7,
    parent_id: twapId,
    kind: 'twap',
    side: 'buy',
    status: 'open',
    total: '200',
    filled: '50',
    updated_at_ns: '61000000000',
    execution: {
      reduce_only: false,
      slip_bps: 2,
      twap: { interval_ns: '30000000000' },
    },
    twap: {
      start_at_ns: '1000000000',
      duration_ns: '60000000000',
      paused: false,
      randomized: false,
      min_price_ticks: '100',
      max_price_ticks: '200',
      slices_sent: 1,
      slice_count: 2,
    },
  };
  const writes: [string, string, unknown][] = [];
  const api = createRetailApi({
    root: 'https://perps.example',
    credential: { readProof: () => 'read', writeProof: () => 'write' },
    fetch: async (input) => {
      const request = new Request(input);
      const url = new URL(request.url);
      if (request.method === 'GET') {
        expect(url.pathname).toBe('/v1/account/parents');
        expect(request.headers.get('authorization')).toBe('read');
        const id = url.searchParams.get('parent_id');
        const kind = url.searchParams.get('kind');
        if (id === null) {
          expect(kind).toBe('twap');
          return Response.json([parent]);
        }
        if (id === chaseId) {
          expect(kind).toBe('chase');
          return Response.json([
            {
              parent_id: chaseId,
              market: 7,
              side: 'buy',
              client_order_id: 'chase',
            },
          ]);
        }
        expect([kind, id]).toEqual(['twap', twapId]);
        return Response.json([parent]);
      }
      writes.push([request.method, url.pathname, await request.json()]);
      return Response.json({ ok: true, wal_sequence: '20' });
    },
  });
  const [run] = await fetchRetailTwaps(api, async () => ({
    priceDecimals: 1,
    quantityDecimals: 2,
  }));
  expect(run).toMatchObject({
    twapId,
    quantity: '2',
    filledQuantity: '0.5',
    startedAt: 1000,
    endsAt: 61000,
  });
  expect(run).not.toHaveProperty('createdAt');
  for (const action of ['pause', 'resume', 'cancel'] as const)
    await controlRetailTwap(api, { twapId }, action);
  await cancelRetailChase(api, { chaseId });
  expect(writes).toEqual([
    [
      'POST',
      '/v1/orders/twap',
      {
        market_id: 7,
        target_parent_id: twapId,
        side: 'buy',
        client_order_id: expect.any(String),
        action: 2,
      },
    ],
    [
      'POST',
      '/v1/orders/twap',
      {
        market_id: 7,
        target_parent_id: twapId,
        side: 'buy',
        client_order_id: expect.any(String),
        action: 3,
      },
    ],
    ['POST', '/v1/orders/cancel-parent', { market_id: 7, parent_id: twapId }],
    ['DELETE', '/v1/trade/chases', { iid: 7, chid: chaseId }],
  ]);
});
