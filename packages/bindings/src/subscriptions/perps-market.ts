import { z } from 'zod';
import {
  PerpsInstrumentIdSchema,
  PerpsKlineIntervalSchema,
  PerpsSide,
  PerpsTradeIdSchema,
  PerpsUint64Schema,
} from '../perps/common';
import { PerpsBboUpdateSchema } from '../perps/market';
import {
  type BigIntString,
  DecimalStringSchema,
  EpochMillisecondsSchema,
  toDecimalString,
  toEpochMilliseconds,
} from '../shared';

/** @experimental This API may change in a breaking way in any release, including patch releases. */
export const PerpsMarketControlFrameSchema = z.object({
  type: z.enum(['gap', 'resync_required', 'selector', 'error', 'redirect']),
  schema: z.literal(0),
  action: z.string().optional(),
  code: z.string().optional(),
  retryable: z.boolean().optional().catch(undefined),
  // Larger delays overflow the WebSocket client's JavaScript timer.
  retry_after_ms: z.int().min(0).max(2_147_483_647).optional().catch(undefined),
  request_id: z.number().int().optional(),
  coverage: z
    .array(z.object({ coverage: z.enum(['local', 'unassigned', 'redirect']) }))
    .optional(),
});

const native = z.object({
  schema: z.literal(0),
  wal_identity: PerpsUint64Schema,
});
const timestamp = EpochMillisecondsSchema.refine((value) => value >= 0);
const compact = native.extend({
  ts: timestamp,
  ets: timestamp.nullable(),
  sq: PerpsUint64Schema,
});
const publication = z.object({ unix_ns: PerpsUint64Schema }).optional();
const marketFrame = native.extend({
  market: PerpsInstrumentIdSchema,
  seq: PerpsUint64Schema,
  publication_tick: publication,
});
const unsigned128 = z
  .string()
  .regex(/^(0|[1-9][0-9]{0,38})$/)
  .refine((value) => BigInt(value) < 1n << 128n)
  .transform((value) => value as BigIntString);
const signed128 = z
  .string()
  .regex(/^(0|-?[1-9][0-9]{0,38})$/)
  .refine(
    (value) => BigInt(value) >= -(1n << 127n) && BigInt(value) < 1n << 127n,
  )
  .transform((value) => value as BigIntString);
const signed64 = signed128.refine(
  (value) => BigInt(value) >= -(1n << 63n) && BigInt(value) < 1n << 63n,
);
function milliseconds(ns: BigIntString) {
  return toEpochMilliseconds(Number(BigInt(ns) / 1_000_000n));
}
function compactTimes(frame: z.infer<typeof compact>) {
  return { timestamp: frame.ts, eventTimestamp: frame.ets, sequence: frame.sq };
}

// The native frames are expressed in the grid effective at their WAL cut.
const scale = z.object({
  priceDecimals: z.int().min(0).max(255),
  quantityDecimals: z.int().min(0).max(255),
});
/** @experimental This API may change in a breaking way in any release, including patch releases. */
export type PerpsMarketScale = z.infer<typeof scale>;

/** @experimental This API may change in a breaking way in any release, including patch releases. */
export const PerpsInstrumentScalesSchema = z.array(
  z
    .object({
      instrument_id: PerpsInstrumentIdSchema,
      price_decimals: scale.shape.priceDecimals,
      quantity_decimals: scale.shape.quantityDecimals,
    })
    .transform((row) => ({
      instrumentId: row.instrument_id,
      priceDecimals: row.price_decimals,
      quantityDecimals: row.quantity_decimals,
    })),
);

function decimal(units: BigIntString, places: number) {
  const value = BigInt(units);
  const digits = (value < 0n ? -value : value)
    .toString()
    .padStart(places + 1, '0');
  const whole = places ? digits.slice(0, -places) : digits;
  const fraction = places ? digits.slice(-places).replace(/0+$/, '') : '';
  return toDecimalString(
    `${value < 0n ? '-' : ''}${whole}${fraction ? `.${fraction}` : ''}`,
  );
}

const level = z.tuple([signed64, PerpsUint64Schema]);
const leg = z.tuple([
  PerpsTradeIdSchema,
  PerpsUint64Schema.refine((value) => value !== '0'),
  signed128,
]);
const print = z.tuple([
  PerpsUint64Schema,
  z.boolean(),
  PerpsUint64Schema,
  PerpsUint64Schema,
  signed128,
  z.array(leg),
]);
const candle = z.tuple([
  PerpsUint64Schema,
  signed64,
  signed64,
  signed64,
  signed64,
  unsigned128,
  unsigned128,
  z.boolean(),
]);
const statisticBar = z
  .tuple([
    timestamp,
    DecimalStringSchema,
    DecimalStringSchema,
    DecimalStringSchema,
    DecimalStringSchema,
    DecimalStringSchema,
    unsigned128,
  ])
  .transform(([timestamp, open, high, low, close, volume, trades]) => ({
    timestamp,
    open,
    high,
    low,
    close,
    volume,
    trades,
  }));

/** @experimental This API may change in a breaking way in any release, including patch releases. */
export const PerpsBboEventSchema = compact
  .extend({
    type: z.literal('bbo'),
    ch: z.string(),
    data: PerpsBboUpdateSchema,
  })
  .refine((frame) => frame.ch === `bbo::${frame.data.instrumentId}`)
  .transform((frame) => ({
    topic: 'perps.bbo' as const,
    type: 'bbo' as const,
    channel: frame.ch,
    ...compactTimes(frame),
    payload: frame.data,
  }));

/** @experimental This API may change in a breaking way in any release, including patch releases. */
export const PerpsBookEventSchema = z
  .object({
    scale,
    frame: marketFrame.extend({
      type: z.literal('book_snapshot'),
      depth: z.literal(20),
      bids: z.array(level),
      asks: z.array(level),
    }),
  })
  .transform(({ frame, scale }) => {
    const levels = (rows: z.infer<typeof level>[]) =>
      rows.map(([price, quantity]) => ({
        price: decimal(price, scale.priceDecimals),
        quantity: decimal(quantity, scale.quantityDecimals),
      }));
    return {
      topic: 'perps.book' as const,
      type: 'book' as const,
      channel: `book::${frame.market}`,
      sequence: frame.seq,
      timestamp: frame.publication_tick
        ? milliseconds(frame.publication_tick.unix_ns)
        : null,
      eventTimestamp: null,
      payload: {
        instrumentId: frame.market,
        bids: levels(frame.bids),
        asks: levels(frame.asks),
      },
    };
  });

/** @experimental This API may change in a breaking way in any release, including patch releases. */
export const PerpsTradeEventSchema = z
  .object({
    scale,
    frame: marketFrame.extend({
      type: z.literal('trades'),
      omitted: PerpsUint64Schema,
      trades: z.array(print),
    }),
  })
  .transform(({ frame, scale }, ctx) => {
    const payload = [];
    for (const [, isBuy, ns, , , legs] of frame.trades) {
      for (const [tradeId, lots, numerator] of legs) {
        // Each maker execution has one integral tick price; a whole print may span prices.
        if (BigInt(numerator) % BigInt(lots) !== 0n) {
          ctx.addIssue({
            code: 'custom',
            message: 'Invalid execution leg price in ticks.',
          });
          return z.NEVER;
        }
        const ticks = (
          BigInt(numerator) / BigInt(lots)
        ).toString() as BigIntString;
        payload.push({
          tradeId,
          instrumentId: frame.market,
          side: isBuy ? PerpsSide.Long : PerpsSide.Short,
          timestamp: milliseconds(ns),
          quantity: decimal(lots, scale.quantityDecimals),
          price: decimal(ticks, scale.priceDecimals),
          settlement: false,
          hash: undefined,
        });
      }
    }
    return {
      topic: 'perps.trades' as const,
      type: 'trade' as const,
      channel: `trades::${frame.market}`,
      sequence: frame.seq,
      timestamp: frame.publication_tick
        ? milliseconds(frame.publication_tick.unix_ns)
        : null,
      eventTimestamp: null,
      omitted: frame.omitted,
      payload,
    };
  });

/** @experimental This API may change in a breaking way in any release, including patch releases. */
export const PerpsCandleEventSchema = z
  .object({
    scale,
    frame: marketFrame.extend({
      type: z.literal('candle'),
      ts: timestamp,
      ets: timestamp.nullable(),
      status: z.enum(['ready', 'pending']),
      interval: PerpsKlineIntervalSchema,
      candles: z.array(candle),
    }),
  })
  .transform(({ frame, scale }) => ({
    topic: 'perps.candles' as const,
    type: 'candle' as const,
    channel: `klines::${frame.market}::${frame.interval}`,
    sequence: frame.seq,
    timestamp: frame.ts,
    eventTimestamp: frame.ets,
    status: frame.status,
    payload: {
      instrumentId: frame.market,
      interval: frame.interval,
      candles: frame.candles.map(([ns, o, h, l, c, v, trades, closed]) => ({
        timestamp: milliseconds(ns),
        open: decimal(o, scale.priceDecimals),
        high: decimal(h, scale.priceDecimals),
        low: decimal(l, scale.priceDecimals),
        close: decimal(c, scale.priceDecimals),
        volume: decimal(v, scale.quantityDecimals),
        trades,
        closed,
      })),
    },
  }));

/** @experimental This API may change in a breaking way in any release, including patch releases. */
export const PerpsTickerEventSchema = compact
  .extend({
    type: z.literal('tickers'),
    ch: z.string(),
    market: PerpsInstrumentIdSchema,
    data: z.object({
      iid: PerpsInstrumentIdSchema,
      idx: DecimalStringSchema,
      mark: DecimalStringSchema,
      last: DecimalStringSchema.nullable(),
      mid: DecimalStringSchema.nullable(),
      oi: DecimalStringSchema,
      fr: DecimalStringSchema,
      nxf: timestamp.nullable(),
    }),
  })
  .refine(
    (frame) =>
      frame.ch === `tickers::${frame.market}` &&
      frame.market === frame.data.iid,
  )
  .transform(({ ch, data, ...frame }) => ({
    topic: 'perps.tickers' as const,
    type: 'ticker' as const,
    channel: ch,
    ...compactTimes(frame),
    payload: {
      instrumentId: data.iid,
      indexPrice: data.idx,
      markPrice: data.mark,
      lastPrice: data.last,
      midPrice: data.mid,
      openInterest: data.oi,
      fundingRate: data.fr,
      nextFunding: data.nxf,
    },
  }));

/** @experimental This API may change in a breaking way in any release, including patch releases. */
export const PerpsStatisticEventSchema = compact
  .extend({
    type: z.literal('statistics'),
    ch: z.string(),
    market: PerpsInstrumentIdSchema,
    data: z.object({
      iid: PerpsInstrumentIdSchema,
      vol: DecimalStringSchema,
      open: DecimalStringSchema,
      klines: z.array(statisticBar),
    }),
  })
  .refine(
    (frame) =>
      frame.ch === `statistics::${frame.market}` &&
      frame.market === frame.data.iid,
  )
  .transform(({ ch, data, ...frame }) => ({
    topic: 'perps.statistics' as const,
    type: 'statistic' as const,
    channel: ch,
    ...compactTimes(frame),
    payload: {
      instrumentId: data.iid,
      volume: data.vol,
      openPrice: data.open,
      klines: data.klines,
    },
  }));

/** @experimental This API may change in a breaking way in any release, including patch releases. */
export const PerpsMarketDataEventSchema = z.union([
  PerpsTradeEventSchema,
  PerpsBboEventSchema,
  PerpsBookEventSchema,
  PerpsTickerEventSchema,
  PerpsStatisticEventSchema,
  PerpsCandleEventSchema,
]);

/** @experimental This API may change in a breaking way in any release, including patch releases. */
export type PerpsTradeEvent = z.infer<typeof PerpsTradeEventSchema>;

/** @experimental This API may change in a breaking way in any release, including patch releases. */
export type PerpsBboEvent = z.infer<typeof PerpsBboEventSchema>;

/** @experimental This API may change in a breaking way in any release, including patch releases. */
export type PerpsBookEvent = z.infer<typeof PerpsBookEventSchema>;

/** @experimental This API may change in a breaking way in any release, including patch releases. */
export type PerpsTickerEvent = z.infer<typeof PerpsTickerEventSchema>;

/** @experimental This API may change in a breaking way in any release, including patch releases. */
export type PerpsStatisticEvent = z.infer<typeof PerpsStatisticEventSchema>;

/** @experimental This API may change in a breaking way in any release, including patch releases. */
export type PerpsCandleEvent = z.infer<typeof PerpsCandleEventSchema>;

/** @experimental This API may change in a breaking way in any release, including patch releases. */
export type PerpsMarketDataEvent = z.infer<typeof PerpsMarketDataEventSchema>;
