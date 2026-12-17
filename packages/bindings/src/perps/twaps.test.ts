import { describe, expect, it } from 'vitest';
import { PerpsRetailTwapReceiptSchema } from './retail';
import { PerpsTwapSchema } from './twaps';

const run = {
  twid: '9007199254740993',
  iid: 1,
  buy: true,
  qty: '1.000000000000000001',
  fill: '0.1',
  dur: 300000,
  ivl: 30000,
  rnd: false,
  slip_bps: 0,
  min_px: '0',
  max_px: '0',
  ro: false,
  st: 'paused',
  slices: 1,
  slice_count: 10,
  sts: 1767225600000,
  ets: 1767225900000,
  cts: 1767225600000,
  avg_px: '50012.500000000000000001',
};
describe('TWAP responses', () => {
  it('preserves identities, decimal precision and active-run state', () => {
    expect(PerpsTwapSchema.parse(run)).toMatchObject({
      twapId: run.twid,
      side: 'BUY',
      quantity: run.qty,
      averagePrice: run.avg_px,
      status: 'paused',
      slippageBps: 0,
    });
    expect(
      PerpsRetailTwapReceiptSchema.parse({
        ok: true,
        wal_sequence: '1',
        order_id: run.twid,
        ts: run.cts,
      }),
    ).toMatchObject({ order_id: run.twid, ts: run.cts });
  });
  it('rejects unsafe identities and incomplete or invalid active-run responses', () => {
    expect(
      PerpsTwapSchema.safeParse({ ...run, twid: Number.MAX_SAFE_INTEGER + 1 })
        .success,
    ).toBe(false);
    expect(PerpsTwapSchema.safeParse({ ...run, st: 'completed' }).success).toBe(
      false,
    );
    expect(PerpsTwapSchema.safeParse({ ...run, fill: undefined }).success).toBe(
      false,
    );
    expect(
      PerpsRetailTwapReceiptSchema.safeParse({
        ok: true,
        wal_sequence: '1',
        order_id: 1,
      }).success,
    ).toBe(false);
  });
});
