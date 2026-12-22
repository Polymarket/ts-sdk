import { describe, expect, it } from 'vitest';
import { PerpsChaseSchema } from './chases';
import { PerpsOrderSchema } from './orders';
import { PerpsRetailChaseReceiptSchema } from './retail';

const chase = {
  chid: '18446744073709551615',
  iid: 1,
  buy: true,
  qty: '1.000000000000000001',
  fill: '0',
  lim: '100.000000000000000001',
  max_dist: '0',
  max_dist_bps: 50,
  po: true,
  ro: false,
  reference_price: '99.000000000000000001',
  reprices: 3,
  post_only_rejections: 0,
  cts: 1767225600000,
  oid: '42',
  coid: 'a'.repeat(32),
};

describe('chase response boundary', () => {
  it('preserves decimal precision, identities and active progress', () => {
    expect(PerpsChaseSchema.parse(chase)).toMatchObject({
      chaseId: chase.chid,
      orderId: '42',
      clientOrderId: chase.coid,
      quantity: chase.qty,
      limitPrice: chase.lim,
      referencePrice: chase.reference_price,
      maxDistanceBps: 50,
      reprices: 3,
      side: 'BUY',
      createdAt: chase.cts,
    });
    const { oid: _, coid: __, ...withoutChild } = chase;
    expect(PerpsChaseSchema.parse(withoutChild)).not.toHaveProperty('orderId');
    expect(
      PerpsRetailChaseReceiptSchema.parse({
        ok: true,
        wal_sequence: '1',
        parent_id: chase.chid,
        ts: chase.cts,
      }),
    ).toMatchObject({ parent_id: chase.chid, ts: chase.cts });
  });
  it.each([
    0, -1, 1.5, 9007199254740992,
  ])('rejects invalid chase identities %s', (chid) => {
    expect(PerpsChaseSchema.safeParse({ ...chase, chid }).success).toBe(false);
  });
  it('retains chase identity on normalized child orders', () => {
    const order = {
      order_id: '42',
      instrument_id: 1,
      buy: true,
      price: '100',
      quantity: '1',
      tif: 'gtc',
      post_only: true,
      ro: false,
      status: 'open',
      resting_quantity: '1',
      filled_quantity: '0',
      created_timestamp: chase.cts,
      updated_timestamp: chase.cts,
      chid: chase.chid,
    };
    expect(PerpsOrderSchema.parse(order).chaseId).toBe(chase.chid);
    const { chid: _, ...ordinary } = order;
    expect(PerpsOrderSchema.parse(ordinary)).not.toHaveProperty('chaseId');
  });
});
