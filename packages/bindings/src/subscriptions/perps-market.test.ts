import { describe, expect, it } from 'vitest';
import {
  PerpsBookEventSchema,
  PerpsCandleEventSchema,
  PerpsMarketDataEventSchema,
  PerpsTradeEventSchema,
} from './perps-market';

const native = {
  schema: 0,
  wal_identity: '91',
  market: 10,
  seq: '9007199254740993',
};
const compact = { ...native, ts: 1234, ets: null, sq: native.seq };
const scale = { priceDecimals: 2, quantityDecimals: 4 };
const max64 = '18446744073709551615';
const max128 = '340282366920938463463374607431768211455';

describe('public Perps v2 market frames', () => {
  it('uses the grid of the frame to decode a 20-level book and leaves missing clocks null', () => {
    const frame = {
      ...native,
      type: 'book_snapshot',
      depth: 20,
      bids: [['12345', '7']],
      asks: [],
    };
    expect(PerpsBookEventSchema.parse({ frame, scale })).toMatchObject({
      sequence: native.seq,
      timestamp: null,
      eventTimestamp: null,
      payload: { bids: [{ price: '123.45', quantity: '0.0007' }] },
    });
    expect(
      PerpsBookEventSchema.parse({
        frame,
        scale: { ...scale, priceDecimals: 3 },
      }).payload.bids[0]?.price,
    ).toBe('12.345');
    expect(PerpsBookEventSchema.safeParse(frame).success).toBe(false);
  });

  it('preserves signed leg prices, IDs, the publication clock and omitted-print count', () => {
    const frame = {
      ...native,
      type: 'trades',
      omitted: '3',
      publication_tick: { unix_ns: '2000000' },
      trades: [
        [
          '40',
          true,
          '1000000',
          '4',
          '-49380',
          [
            [max64, '1', '-12345'],
            ['1', '2', '-6'],
          ],
        ],
      ],
    };
    expect(PerpsTradeEventSchema.parse({ frame, scale })).toMatchObject({
      timestamp: 2,
      omitted: '3',
      payload: [
        {
          tradeId: max64,
          price: '-123.45',
          quantity: '0.0001',
          side: 'long',
          timestamp: 1,
          hash: undefined,
        },
        { tradeId: '1', price: '-0.03', quantity: '0.0002' },
      ],
    });
  });

  it('keeps the closed flag and wide candle counts and distinguishes a pending image', () => {
    const frame = {
      ...compact,
      type: 'candle',
      interval: '1m',
      status: 'ready',
      candles: [['0', '100', '110', '90', '105', '7', max128, true]],
    };
    expect(PerpsCandleEventSchema.parse({ frame, scale })).toMatchObject({
      status: 'ready',
      timestamp: 1234,
      eventTimestamp: null,
      payload: {
        candles: [
          {
            timestamp: 0,
            open: '1',
            high: '1.1',
            low: '0.9',
            close: '1.05',
            volume: '0.0007',
            trades: max128,
            closed: true,
          },
        ],
      },
    });
    expect(
      PerpsCandleEventSchema.parse({
        frame: { ...frame, status: 'pending', candles: [] },
        scale,
      }),
    ).toMatchObject({ status: 'pending', payload: { candles: [] } });
  });

  it('delivers decimal BBO, nullable ticker fields, and exact statistics counts', () => {
    const bbo = {
      ...compact,
      type: 'bbo',
      ch: 'bbo::10',
      data: { iid: 10, bp: '100.1', bq: '7', ap: '101', aq: '3' },
    };
    expect(PerpsMarketDataEventSchema.parse(bbo)).toMatchObject({
      topic: 'perps.bbo',
      timestamp: 1234,
      eventTimestamp: null,
      sequence: native.seq,
      payload: { bidPrice: '100.1' },
    });
    expect(
      PerpsMarketDataEventSchema.parse({
        ...compact,
        type: 'tickers',
        ch: 'tickers::10',
        data: {
          iid: 10,
          idx: '1',
          mark: '1',
          last: null,
          mid: null,
          fr: '-0.1',
          oi: '0',
          nxf: null,
        },
      }),
    ).toMatchObject({
      payload: { lastPrice: null, midPrice: null, nextFunding: null },
    });
    expect(
      PerpsMarketDataEventSchema.parse({
        ...compact,
        type: 'statistics',
        ch: 'statistics::10',
        data: {
          iid: 10,
          vol: '5',
          open: '1',
          klines: [[0, '1', '2', '1', '2', '5', max128]],
        },
      }),
    ).toMatchObject({ payload: { klines: [{ trades: max128 }] } });
    for (const invalid of [
      { ...bbo, schema: 1 },
      { ...bbo, sq: 42 },
      { ...bbo, ch: 'bbo::20' },
      { ...bbo, type: undefined },
    ]) {
      expect(PerpsMarketDataEventSchema.safeParse(invalid).success).toBe(false);
    }
  });
});
