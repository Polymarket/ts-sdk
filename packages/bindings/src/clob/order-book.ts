import { z } from 'zod';
import {
  ClobAssetIdSchema,
  type ConditionId,
  ConditionIdSchema,
  type DecimalString,
  DecimalStringSchema,
  type EpochMilliseconds,
  EpochMillisecondsStringSchema,
  type PositionId,
  type TickSizeValue,
  TickSizeValueSchema,
  type TokenId,
} from '../shared';

export type OrderBookLevel = {
  price: DecimalString;
  size: DecimalString;
};

/** SHA-1 hash of the serialized order book summary, encoded as bare lowercase hex. */
export type OrderBookHash = string & { readonly __tag: 'OrderBookHash' };

/**
 * Position of an order book update in its update stream.
 *
 * Each level update advances `value` by one within the same `epoch`. A book
 * snapshot reports the latest `value` it reflects, or `0` before the first
 * level update. A different `epoch` or a skipped `value` means updates were
 * missed; resubscribe to get a fresh snapshot.
 *
 * Both outcome tokens of a market share one counter, so a level update carries
 * the same `value` on each token's book. Track the sequence per asset. The
 * first snapshot after subscribing may not carry a sequence; start checking
 * from the first one that does.
 */
export type OrderBookSequence = {
  /** Identifier of the update stream. A new epoch restarts the counter. */
  epoch: string;
  /** Number of level updates in the stream up to and including this one. */
  value: number;
};

/**
 * Optional wire sequence metadata (`epoch`, `seq`). Malformed or missing
 * fields parse as `undefined` instead of failing the book or event.
 *
 * @internal
 */
export const OrderBookSequenceFieldsSchema = z.object({
  epoch: z.string().nullish().catch(undefined),
  seq: z
    .union([z.number(), z.string().regex(/^\d+$/).transform(Number)])
    .pipe(z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER))
    .nullish()
    .catch(undefined),
});

/** @internal */
export function toOrderBookSequence({
  epoch,
  seq,
}: z.infer<typeof OrderBookSequenceFieldsSchema>):
  | OrderBookSequence
  | undefined {
  if (!epoch || seq == null) {
    return undefined;
  }

  return { epoch, value: seq };
}

export type OrderBook = {
  /** Exchange asset identifier for a CTF token or Polymarket V2 position. */
  assetId: TokenId | PositionId;
  /** @deprecated Use `assetId`. */
  tokenId: TokenId | PositionId;
  /** Condition ID for the market this book belongs to. */
  conditionId: ConditionId;
  timestamp?: EpochMilliseconds | null;

  /** Bid levels in ascending price order, lowest bid first. */
  bids: OrderBookLevel[];

  /** Ask levels in descending price order, highest ask first. */
  asks: OrderBookLevel[];

  minOrderSize: DecimalString;
  tickSize: TickSizeValue;
  negRisk: boolean;
  lastTradePrice?: DecimalString | null;
  /**
   * Legacy book hash, `undefined` when the venue does not provide one. To detect
   * missed updates on the market stream, use the `sequence` of `book` events
   * and price changes.
   */
  hash?: OrderBookHash;
  /** Position of this snapshot in the book's update stream, when provided. */
  sequence?: OrderBookSequence;
};

export const OrderBookLevelSchema = z.object({
  price: DecimalStringSchema,
  size: DecimalStringSchema,
}) satisfies z.ZodType<OrderBookLevel>;

export const OrderBookHashSchema = z
  .string()
  .regex(/^[a-f0-9]{40}$/)
  .transform((value) => value as OrderBookHash);

/**
 * Optional legacy book hash. A missing, empty, `null` or unrecognized hash
 * parses as `undefined`: the hash is legacy, so it must never fail the book
 * or event that carries it.
 *
 * @internal
 */
export const OptionalOrderBookHashSchema =
  OrderBookHashSchema.optional().catch(undefined);

const OrderBookTickSizeSchema =
  DecimalStringSchema.transform(Number).pipe(TickSizeValueSchema);

export const OrderBookSchema = z
  .object({
    market: ConditionIdSchema,
    asset_id: ClobAssetIdSchema,
    timestamp: EpochMillisecondsStringSchema.nullish(),
    bids: z.array(OrderBookLevelSchema),
    asks: z.array(OrderBookLevelSchema),
    min_order_size: DecimalStringSchema,
    tick_size: OrderBookTickSizeSchema,
    neg_risk: z.boolean(),
    last_trade_price: DecimalStringSchema.nullish(),
    hash: OptionalOrderBookHashSchema,
  })
  .extend(OrderBookSequenceFieldsSchema.shape)
  .transform(
    ({
      market,
      asset_id,
      min_order_size,
      tick_size,
      neg_risk,
      last_trade_price,
      epoch,
      seq,
      ...rest
    }) => ({
      ...rest,
      conditionId: market,
      assetId: asset_id,
      tokenId: asset_id,
      minOrderSize: min_order_size,
      tickSize: tick_size,
      negRisk: neg_risk,
      lastTradePrice: last_trade_price,
      sequence: toOrderBookSequence({ epoch, seq }),
    }),
  ) satisfies z.ZodType<OrderBook>;

export const FetchOrderBookResponseSchema = OrderBookSchema;
export const OrderBooksSchema = z.array(OrderBookSchema);

export type OrderBooks = OrderBook[];
export type FetchOrderBookResponse = OrderBook;
