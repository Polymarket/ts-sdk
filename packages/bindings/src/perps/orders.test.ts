import { describe, expect, it } from 'vitest';
import { accountPublicationEvents } from './account-publication';
import {
  FetchPerpsOrdersResponseSchema,
  PerpsAccountFillSchema,
  PerpsCancelOrderResultSchema,
  PerpsKnownCancelOrderErrorCode,
  PerpsOrderSchema,
  PerpsPostOrderAckSchema,
  PerpsTpSlOrderFieldsSchema,
} from './orders';
import { PerpsAccountPublicationSchema } from './push';

const baseFill = {
  trade_id: '1',
  order_id: '2',
  instrument_id: 6,
  side: 'long',
  price: '1',
  quantity: '2',
  taker: true,
  fee: '0.01',
  fee_asset: 'USDC',
  previous_size: '0',
  previous_entry_price: '0',
  pnl: '0',
  liquidation: false,
  adl: false,
  timestamp: 1_700_000_000_000,
};

describe('PerpsAccountFillSchema', () => {
  it('derives signed total fees without losing decimal precision', () => {
    const fill = PerpsAccountFillSchema.parse({
      ...baseFill,
      hash: '0x',
      fee: '-9007199254740993.00000000000000000001',
      builder_fee: '0.00000000000000000002',
    });
    expect(fill.totalFee).toBe('-9007199254740992.99999999999999999999');
  });

  it('adds legacy fee defaults without inventing builder identity', () => {
    const fill = PerpsAccountFillSchema.parse({ ...baseFill, hash: '0x' });
    expect(fill).toMatchObject({
      builderFee: '0',
      totalFee: '0.01',
    });
    expect(fill).not.toHaveProperty('builder');
  });

  it('normalizes placeholder hashes to undefined', () => {
    const fill = PerpsAccountFillSchema.parse({
      ...baseFill,
      hash: '0x',
    });

    expect(fill.hash).toBeUndefined();
  });
});

describe('PerpsPostOrderAckSchema', () => {
  it('normalizes mixed post order acknowledgements', () => {
    const acks = [
      PerpsPostOrderAckSchema.parse({
        coid: '0123456789abcdef0123456789abcdef',
        oid: '123',
        status: 'ok',
      }),
      PerpsPostOrderAckSchema.parse({
        coid: 'fedcba9876543210fedcba9876543210',
        error: 'insufficient_margin',
        status: 'err',
      }),
    ];

    expect(acks).toEqual([
      {
        clientOrderId: '0123456789abcdef0123456789abcdef',
        orderId: '123',
        status: 'ok',
      },
      {
        clientOrderId: 'fedcba9876543210fedcba9876543210',
        error: 'insufficient_margin',
        status: 'err',
      },
    ]);
  });

  it('requires order id for accepted post order acknowledgements', () => {
    expect(() => PerpsPostOrderAckSchema.parse({ status: 'ok' })).toThrow();
  });
});

describe('PerpsOrderSchema', () => {
  it('accepts GTD on an expired order', () => {
    const fields = {
      buy: true,
      tif: 'gtd',
      ro: false,
      status: 'order_expired',
    };
    const rest = PerpsOrderSchema.parse({
      ...fields,
      order_id: '1',
      instrument_id: 1,
      price: '100.50',
      quantity: '10',
      post_only: true,
      resting_quantity: '9',
      filled_quantity: '1',
      created_timestamp: 1700000000000,
      updated_timestamp: 1700000060000,
    });
    expect(rest.timeInForce).toBe('gtd');
  });
  it.each([
    'order_already_terminal',
    'sweep_cap_exceeded',
    'resting_order_limit_exceeded',
    'below_min_notional',
    'instrument_disabled',
    'instrument_close_only',
    'instrument_settled',
    'insufficient_margin_at_fill',
    'mark_price_unavailable',
  ])('preserves %s in order history', (status) => {
    const history = {
      order_id: '123',
      instrument_id: 1,
      buy: true,
      price: '100.000000000000000001',
      quantity: '2',
      tif: 'gtc',
      post_only: false,
      ro: false,
      status,
      resting_quantity: '0',
      filled_quantity: '0.000000000000000001',
      created_timestamp: 1_700_000_000_000,
      updated_timestamp: 1_700_000_000_001,
      client_order_id: '0123456789abcdef0123456789abcdef',
    };
    const orders = FetchPerpsOrdersResponseSchema.parse([
      { ...history, order_id: '122', status: 'filled' },
      history,
    ]);
    expect(orders.map((order) => order.status)).toEqual(['filled', status]);
    expect(orders[1]).toMatchObject({
      clientOrderId: history.client_order_id,
      price: history.price,
      filledQuantity: history.filled_quantity,
    });
    expect(
      FetchPerpsOrdersResponseSchema.safeParse([
        { ...history, status: 'unsupported_status' },
      ]).success,
    ).toBe(false);
  });

  it('normalizes order status and side', () => {
    const order = PerpsOrderSchema.parse({
      buy: true,
      created_timestamp: 1_700_000_000_000,
      filled_quantity: '1',
      instrument_id: 1,
      order_id: '123',
      post_only: false,
      price: '100',
      quantity: '2',
      resting_quantity: '1',
      ro: true,
      status: 'partial',
      tif: 'gtc',
      updated_timestamp: 1_700_000_000_000,
    });

    expect(order).toMatchInlineSnapshot(`
      {
        "clientOrderId": undefined,
        "createdTimestamp": 1700000000000,
        "filledQuantity": "1",
        "id": "123",
        "instrumentId": 1,
        "postOnly": false,
        "price": "100",
        "quantity": "2",
        "reduceOnly": true,
        "restingQuantity": "1",
        "side": "BUY",
        "status": "partial",
        "timeInForce": "gtc",
        "tpSl": undefined,
        "updatedTimestamp": 1700000000000,
      }
    `);
  });
});

describe('PerpsCancelOrderResultSchema', () => {
  it('normalizes cancel order result identifiers', () => {
    const result = PerpsCancelOrderResultSchema.parse({
      coid: '0123456789abcdef0123456789abcdef',
      oid: '123',
      status: 'ok',
    });

    expect(result).toEqual({
      clientOrderId: '0123456789abcdef0123456789abcdef',
      orderId: '123',
      status: 'ok',
    });
  });

  it('allows accepted cancel order results without an order id', () => {
    const result = PerpsCancelOrderResultSchema.parse({ status: 'ok' });

    expect(result.status).toBe('ok');
    expect(result.orderId).toBeUndefined();
  });

  it.each(
    Object.values(PerpsKnownCancelOrderErrorCode),
  )('types the %s rejection identifier', (error) => {
    const result = PerpsCancelOrderResultSchema.parse({ error, status: 'err' });

    expect(result).toEqual({
      clientOrderId: undefined,
      error,
      orderId: undefined,
      status: 'err',
    });
  });

  it('preserves cancellation rejection identifiers introduced after release', () => {
    const result = PerpsCancelOrderResultSchema.parse({
      error: 'unknown_error_code_18',
      oid: '123',
      status: 'err',
    });

    expect(result).toEqual({
      clientOrderId: undefined,
      error: 'unknown_error_code_18',
      orderId: '123',
      status: 'err',
    });
  });

  it.each([
    { status: 'err' },
    { error: '', status: 'err' },
  ])('rejects a cancellation rejection without an identifier: %j', (value) => {
    expect(() => PerpsCancelOrderResultSchema.parse(value)).toThrow();
  });

  it('normalizes TP/SL metadata', () => {
    const order = PerpsOrderSchema.parse({
      order_id: '123',
      instrument_id: 1,
      buy: false,
      price: '0',
      quantity: '0',
      tif: 'ioc',
      post_only: false,
      ro: true,
      status: 'armed',
      resting_quantity: '0',
      filled_quantity: '0',
      created_timestamp: 1_700_000_000_000,
      updated_timestamp: 1_700_000_000_001,
      tpsl: {
        kind: 'sl',
        scope: 'position',
        trp: '90.00',
        armed_qty: '0',
        slip_bps: 0,
      },
    });

    expect(order.tpSl).toMatchInlineSnapshot(`
      {
        "activationPrice": undefined,
        "armedQuantity": "0",
        "kind": "sl",
        "parentOrderId": undefined,
        "scope": "position",
        "slippageBps": 0,
        "trailingActive": undefined,
        "trailingAnchor": undefined,
        "trailingBps": undefined,
        "triggerPrice": "90.00",
      }
    `);
  });
});

it.each([
  false,
  true,
])('preserves exact trailing metadata and active=%s', (active) => {
  expect(
    PerpsTpSlOrderFieldsSchema.parse({
      kind: 'sl',
      scope: 'position',
      trp: '0',
      trail_bps: 200,
      act: '105.0000000000000000000000001',
      trail_anchor: '0',
      trail_active: active,
    }),
  ).toMatchObject({
    trailingBps: 200,
    activationPrice: '105.0000000000000000000000001',
    trailingAnchor: '0',
    trailingActive: active,
    triggerPrice: '0',
  });
});

describe('settlement account fills', () => {
  it.each([
    {},
    { settlement: false },
    { settlement: true },
  ])('preserves REST and WS flags: %j', (metadata) => {
    const expanded = PerpsAccountFillSchema.parse({
      ...baseFill,
      hash: '0x',
      ...metadata,
    });
    const update = accountFill({
      ...baseFill,
      market: 6,
      hash: null,
      ...metadata,
    });
    expect(expanded.settlement).toBe(metadata.settlement ?? false);
    expect(update.settlement).toBe(expanded.settlement);
    expect(update.totalFee).toBe(expanded.totalFee);
  });
});

function accountFill(facts: Record<string, unknown>) {
  const frame = PerpsAccountPublicationSchema.parse({
    delivery: 'changes',
    account: 1,
    generation_id: 'test',
    wal_identity: '1',
    seq: '1',
    timestamp: 1700000000000,
    changes: [{ family: 'fill', facts }],
  });
  const [event] = accountPublicationEvents(frame);
  if (event?.type !== 'fill' || !event.payload[0])
    throw new Error('Expected a fill');
  return event.payload[0];
}

describe('Perps fill liquidation and auto-deleveraging', () => {
  it('keeps the liquidation mark distinct from the accounting price on reads and updates', () => {
    const details = {
      liquidated_user: '0x1111111111111111111111111111111111111111',
      mark: '9007199254740993.00000001',
      method: 'backstop',
    };
    const fills = [
      PerpsAccountFillSchema.parse({
        ...baseFill,
        hash: '0x',
        price: '100',
        liquidation: true,
        adl: false,
        liquidation_details: details,
      }),
      accountFill({
        ...baseFill,
        market: 6,
        price: '100',
        liquidation: true,
        adl: false,
        liquidation_details: details,
      }),
    ];
    for (const fill of fills) {
      expect(fill.price).toBe('100');
      expect(fill.adl).toBe(false);
      expect(fill.liquidationDetails).toEqual({
        liquidatedUser: details.liquidated_user,
        mark: details.mark,
        method: 'backstop',
      });
    }
  });

  it('retains ADL fills without fabricating liquidation details or identity', () => {
    const adl = accountFill({ ...baseFill, market: 6, adl: true });
    expect(adl.adl).toBe(true);
    expect(adl.liquidationDetails).toBeUndefined();
    const liquidation = PerpsAccountFillSchema.parse({
      ...baseFill,
      hash: '0x',
      adl: false,
      liquidation_details: { mark: '100.1', method: 'market' },
    });
    expect(liquidation.liquidationDetails?.liquidatedUser).toBeUndefined();
  });

  it('rejects absent ADL and malformed liquidation details on both wire shapes', () => {
    const { adl: _adl, ...missingAdl } = baseFill;
    const readers = [
      (raw: Record<string, unknown>) =>
        PerpsAccountFillSchema.parse({ ...raw, hash: '0x' }),
      (raw: Record<string, unknown>) => accountFill({ ...raw, market: 6 }),
    ];
    for (const read of readers) {
      expect(() => read(missingAdl)).toThrow();
      for (const details of [
        { method: 'backstop' },
        { mark: '100' },
        { mark: '100', method: 'auction' },
        { mark: 'NaN', method: 'backstop' },
      ]) {
        expect(() =>
          read({ ...baseFill, adl: false, liquidation_details: details }),
        ).toThrow();
      }
    }
  });
});
