import { describe, expect, it } from 'vitest';
import { OrderBookSchema } from './order-book';

const orderBook = {
  market: `0x${'ab'.repeat(32)}`,
  asset_id: '111',
  bids: [],
  asks: [],
  min_order_size: '5',
  tick_size: '0.01',
  neg_risk: false,
  hash: 'a'.repeat(40),
};

describe('OrderBookSchema', () => {
  it('normalizes tick size to a supported numeric value', () => {
    const parsed = OrderBookSchema.parse(orderBook);

    expect(parsed.assetId).toBe(orderBook.asset_id);
    expect(parsed.tokenId).toBe(parsed.assetId);
    expect(parsed.tickSize).toBe(0.01);
  });

  it('keeps a 40-character lowercase hex hash', () => {
    expect(OrderBookSchema.parse(orderBook).hash).toBe('a'.repeat(40));
  });

  it.each([
    ['omitted', undefined],
    ['empty', ''],
    ['null', null],
  ])('omits the hash when the venue sends it %s', (_label, hash) => {
    const parsed = OrderBookSchema.parse({ ...orderBook, hash });

    expect(parsed).not.toHaveProperty('hash');
  });

  it.each([
    ['uppercase', 'A'.repeat(40)],
    ['short', 'a'.repeat(39)],
    ['non-hex', 'hash-1'],
  ])('rejects a %s hash', (_label, hash) => {
    expect(() => OrderBookSchema.parse({ ...orderBook, hash })).toThrow();
  });

  it('rejects unsupported tick sizes', () => {
    expect(() =>
      OrderBookSchema.parse({ ...orderBook, tick_size: '0.02' }),
    ).toThrow();
  });
});
