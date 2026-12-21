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
  .transform(
    ({
      market,
      asset_id,
      min_order_size,
      tick_size,
      neg_risk,
      last_trade_price,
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
    }),
  ) satisfies z.ZodType<OrderBook>;

export const FetchOrderBookResponseSchema = OrderBookSchema;
export const OrderBooksSchema = z.array(OrderBookSchema);

export type OrderBooks = OrderBook[];
export type FetchOrderBookResponse = OrderBook;
