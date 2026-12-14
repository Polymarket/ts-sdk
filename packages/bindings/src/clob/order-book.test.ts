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
    ['unrecognized', 'hash-1'],
  ])('parses the book without a hash when the venue sends it %s', (_label, hash) => {
    expect(OrderBookSchema.parse({ ...orderBook, hash }).hash).toBeUndefined();
  });

  it('parses epoch and seq into sequence including seq 0', () => {
    const epoch = '01950f4b-8b1e-7a00-8000-000000000001';
    expect(
      OrderBookSchema.parse({ ...orderBook, epoch, seq: 0 }).sequence,
    ).toEqual({
      epoch,
      value: 0,
    });
    expect(
      OrderBookSchema.parse({ ...orderBook, epoch, seq: '42' }).sequence,
    ).toEqual({
      epoch,
      value: 42,
    });
    expect(OrderBookSchema.parse(orderBook).sequence).toBeUndefined();
    expect(
      OrderBookSchema.parse({ ...orderBook, epoch: '', seq: 1 }).sequence,
    ).toBeUndefined();
  });

  it('rejects unsupported tick sizes', () => {
    expect(() =>
      OrderBookSchema.parse({ ...orderBook, tick_size: '0.02' }),
    ).toThrow();
  });
});
