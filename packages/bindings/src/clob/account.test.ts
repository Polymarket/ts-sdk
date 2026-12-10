import { describe, expect, it } from 'vitest';
import {
  ClobTradeSchema,
  type OpenOrder,
  OpenOrderSchema,
  TotalUserEarningsResponseSchema,
  WalletOpenOrdersPageSchema,
} from './account';

const baseTrade = {
  asset_id: '1',
  bucket_index: 7,
  fee_rate_bps: '0',
  id: 'trade-1',
  maker_address: `0x${'aa'.repeat(20)}`,
  maker_orders: [
    {
      asset_id: '1',
      fee_rate_bps: '0',
      maker_address: `0x${'bb'.repeat(20)}`,
      matched_amount: '1.5',
      order_id: 'order-1',
      outcome: 'Yes',
      owner: 'owner-1',
      price: '0.5',
      side: 'BUY',
    },
  ],
  market: `0x${'cc'.repeat(32)}`,
  outcome: 'Yes',
  owner: 'owner-1',
  price: '0.5',
  side: 'BUY',
  size: '1.5',
  status: 'CONFIRMED',
  taker_order_id: 'order-2',
  trader_side: 'TAKER',
  transaction_hash: `0x${'dd'.repeat(32)}`,
};

describe('WalletOpenOrdersPageSchema', () => {
  it('normalizes a withheld owner to null', () => {
    const order = {
      id: 'order-1',
      asset_id: '1',
      market: `0x${'cc'.repeat(32)}`,
      maker_address: `0x${'aa'.repeat(20)}`,
      signer_address: `0x${'bb'.repeat(20)}`,
      side: 'BUY',
      price: '0.05',
      original_size: '10',
      size_matched: '5',
      outcome: 'Yes',
      order_type: 'GTC',
      status: 'LIVE',
      created_at: 1735689600,
      expiration: '0',
    };
    const page = WalletOpenOrdersPageSchema.parse({
      data: [order, { ...order, owner: '' }, { ...order, owner: 'key' }],
      next_cursor: '',
    });

    expect(page.data.map((item) => item.owner)).toEqual([null, null, 'key']);
  });
});

describe('ClobTradeSchema', () => {
  it.each([
    'FAILED',
    'MATCHED_NOT_BROADCASTED',
  ])('accepts a %s trade without a transaction hash', (status) => {
    const { transaction_hash: _, ...tradeWithoutHash } = baseTrade;
    const trade = ClobTradeSchema.parse({
      ...tradeWithoutHash,
      status,
      match_time: '1777996829',
      last_update: '1777996840',
    });

    expect(trade.transactionHash).toBeUndefined();
  });

  it('normalizes an empty transaction hash to undefined', () => {
    const trade = ClobTradeSchema.parse({
      ...baseTrade,
      status: 'FAILED',
      transaction_hash: '',
      match_time: '1777996829',
      last_update: '1777996840',
    });

    expect(trade.transactionHash).toBeUndefined();
  });

  it.each([
    'CONFIRMED',
    'FAILED',
  ])('preserves a populated transaction hash on a %s trade', (status) => {
    const trade = ClobTradeSchema.parse({
      ...baseTrade,
      status,
      match_time: '1777996829',
      last_update: '1777996840',
    });

    expect(trade.transactionHash).toBe(baseTrade.transaction_hash);
  });

  it('normalizes legacy epoch seconds timestamp strings', () => {
    const trade = ClobTradeSchema.parse({
      ...baseTrade,
      match_time: '1777996829',
      last_update: '1777996840',
    });

    expect(trade.assetId).toBe('1');
    expect(trade.tokenId).toBe(trade.assetId);
    expect(trade.makerOrders[0]?.assetId).toBe('1');
    expect(trade.makerOrders[0]?.tokenId).toBe(trade.makerOrders[0]?.assetId);
    expect(trade.conditionId).toBe(baseTrade.market);
    expect(trade).not.toHaveProperty('market');
    expect(trade.matchedAt).toBe('2026-05-05T16:00:29.000Z');
    expect(trade.updatedAt).toBe('2026-05-05T16:00:40.000Z');
    expect(trade.matchedAtMicros).toBeUndefined();
  });

  it('preserves the exact match_time_micro digits as matchedAtMicros', () => {
    const trade = ClobTradeSchema.parse({
      ...baseTrade,
      match_time: '1777996829',
      match_time_micro: '9223372036854775',
      last_update: '1777996840',
    });

    expect(trade.matchedAtMicros).toBe('9223372036854775');
    expect(trade.matchedAt).toBe('2026-05-05T16:00:29.000Z');
    expect(trade.updatedAt).toBe('2026-05-05T16:00:40.000Z');
  });

  it('normalizes empty maker fee_rate_bps to null', () => {
    const trade = ClobTradeSchema.parse({
      ...baseTrade,
      maker_orders: [
        { ...baseTrade.maker_orders[0], fee_rate_bps: '' },
        { ...baseTrade.maker_orders[0], fee_rate_bps: '25' },
      ],
      match_time: '1777996829',
      last_update: '1777996840',
    });

    expect(trade.makerOrders[0]?.feeRateBps).toBeNull();
    expect(trade.makerOrders[1]?.feeRateBps).toBe('25');
  });
});

const baseOpenOrder = {
  asset_id: '8501497',
  associate_trades: [],
  created_at: 1700000000,
  expiration: '0',
  id: 'order-1',
  maker_address: `0x${'1'.repeat(40)}`,
  market: `0x${'1'.repeat(64)}`,
  order_type: 'GTC',
  original_size: '100',
  outcome: 'Yes',
  owner: `0x${'1'.repeat(40)}`,
  price: '0.5',
  side: 'BUY',
  size_matched: '0',
  status: 'LIVE',
};

describe('OpenOrderSchema', () => {
  it('accepts orders without deprecated associated trades', () => {
    const { associate_trades: _, ...payload } = baseOpenOrder;
    const order = OpenOrderSchema.parse(payload);

    expect(order.associateTrades).toEqual([]);
    expect(order.sizeMatched).toBe(baseOpenOrder.size_matched);
  });

  it('preserves associated trades on legacy responses', () => {
    const order = OpenOrderSchema.parse({
      ...baseOpenOrder,
      associate_trades: ['trade-1'],
    });

    expect(order.associateTrades).toEqual(['trade-1']);
  });

  it('normalizes epoch seconds timestamps', () => {
    const order: OpenOrder = OpenOrderSchema.parse({
      ...baseOpenOrder,
      expiration: '1735689600',
    });

    expect(order.createdAt).toBe('2023-11-14T22:13:20.000Z');
    expect(order.assetId).toBe(baseOpenOrder.asset_id);
    expect(order.tokenId).toBe(order.assetId);
    expect(order.expiresAt).toBe('2025-01-01T00:00:00.000Z');
  });

  it('omits expiresAt for zero expiration', () => {
    const order: OpenOrder = OpenOrderSchema.parse(baseOpenOrder);

    expect(order.expiresAt).toBeUndefined();
    expect(order).not.toHaveProperty('expiresAt');
  });

  it('normalizes epoch milliseconds timestamps', () => {
    const order: OpenOrder = OpenOrderSchema.parse({
      ...baseOpenOrder,
      created_at: 1735689600000,
      expiration: '1735689600000',
    });

    expect(order.createdAt).toBe('2025-01-01T00:00:00.000Z');
    expect(order.expiresAt).toBe('2025-01-01T00:00:00.000Z');
  });
});

describe('TotalUserEarningsResponseSchema', () => {
  it('preserves sponsored breakdowns and legacy entries without inventing amounts', () => {
    // Contract: rewards/pkg/model/user_earning.go, native/sponsored JSON numbers.
    const base = {
      asset_address: '0xUSDC',
      asset_rate: 0.0001,
      date: 1700000000000,
      earnings: 12.5,
      maker_address: '0xMAKER',
    };
    const [sponsored, legacy, zero] = TotalUserEarningsResponseSchema.parse([
      { ...base, native_earnings: 10.25, sponsored_earnings: 2.25 },
      base,
      { ...base, native_earnings: 0, sponsored_earnings: 0 },
    ]);
    expect(sponsored?.earnings).toBe('12.5');
    expect(sponsored?.nativeEarnings).toBe('10.25');
    expect(sponsored?.sponsoredEarnings).toBe('2.25');
    expect(legacy?.nativeEarnings).toBeUndefined();
    expect(legacy?.sponsoredEarnings).toBeUndefined();
    expect(zero?.nativeEarnings).toBe('0');
    expect(zero?.sponsoredEarnings).toBe('0');
  });
});
