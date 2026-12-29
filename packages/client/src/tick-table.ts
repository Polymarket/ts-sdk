import {
  type DecimalString,
  OrderSide,
  type TickRange,
  type TickTable,
  TickTableSchema,
  toDecimalString,
} from '@polymarket/bindings';
import { invariant } from '@polymarket/types';
import { z } from 'zod';
import {
  FIXED_SCALE,
  fromScaledPrice,
  MAX_PRICE_DRIFT,
  type ScaledPrice,
  toScaledPrice,
} from './actions/orders/fixed';
import { parseUserInput } from './input';

const PriceSchema = z
  .union([z.number(), z.string().trim().min(1).transform(Number)])
  .pipe(z.number());

const GetTickTableRequestSchema = z.object({
  tickSize: PriceSchema.transform(String),
  tickTable: TickTableSchema.nullish(),
});

export type GetTickTableRequest = {
  /** Minimum tick size of the market. */
  tickSize: number | string;
  /** Tick table of the market, if it has one. */
  tickTable?: {
    ranges: { start: string; end: string; increment: string }[];
  } | null;
};

/**
 * Returns the price steps of a market. A market without a tick table gets one
 * range with its tick size.
 *
 * @example
 * ```ts
 * const { minimumTickSize, tickTable } = market.trading;
 *
 * if (minimumTickSize) {
 *   const table = getTickTable({ tickSize: minimumTickSize, tickTable });
 * }
 * ```
 *
 * @throws {@link UserInputError}
 * Thrown when the tick size or tick table is invalid.
 */
export function getTickTable(request: GetTickTableRequest): TickTable {
  const { tickSize, tickTable } = parseUserInput(
    request,
    GetTickTableRequestSchema,
  );

  return (
    tickTable ??
    parseUserInput(
      { ranges: [{ start: '0', end: '1', increment: tickSize }] },
      TickTableSchema,
    )
  );
}

/**
 * Whether a limit order can use this price: above 0, below 1, and a multiple of
 * the increment of its range.
 */
export function isValidPrice(
  price: number | string,
  table: TickTable,
): boolean {
  const parsed = PriceSchema.safeParse(price);

  if (!parsed.success) {
    return false;
  }

  const { floor, ceil } = toPriceBounds(parsed.data);
  return floor === ceil && highestAtOrBelow(floor, table) === floor;
}

/**
 * Rounds a price to a valid one that is never worse for the trader: down for a
 * buy, up for a sell. Returns `null` when there is no valid price on that side.
 *
 * @example
 * ```ts
 * roundToValidPrice(0.523, table, OrderSide.BUY); // '0.52'
 * roundToValidPrice(0.523, table, OrderSide.SELL); // '0.53'
 * ```
 *
 * @throws {@link UserInputError}
 * Thrown when the price is not a number.
 */
export function roundToValidPrice(
  price: number | string,
  table: TickTable,
  side: OrderSide,
): DecimalString | null {
  const { floor, ceil } = toPriceBounds(parseUserInput(price, PriceSchema));

  return toPrice(
    side === OrderSide.BUY
      ? highestAtOrBelow(floor, table)
      : lowestAtOrAbove(ceil, table),
  );
}

/**
 * Returns the lowest valid price above this one, or `null` when there is none.
 *
 * @throws {@link UserInputError}
 * Thrown when the price is not a number.
 */
export function nextTick(
  price: number | string,
  table: TickTable,
): DecimalString | null {
  const { floor } = toPriceBounds(parseUserInput(price, PriceSchema));

  return toPrice(lowestAtOrAbove(floor + 1n, table));
}

/**
 * Returns the highest valid price below this one, or `null` when there is none.
 *
 * @throws {@link UserInputError}
 * Thrown when the price is not a number.
 */
export function prevTick(
  price: number | string,
  table: TickTable,
): DecimalString | null {
  const { ceil } = toPriceBounds(parseUserInput(price, PriceSchema));

  return toPrice(highestAtOrBelow(ceil - 1n, table));
}

/** @internal */
export function resolveTickRange(price: bigint, table: TickTable): TickRange {
  const range = table.ranges.find(({ end }) => price < toScaled(end));
  invariant(range !== undefined, 'Price is above the tick table.');

  return range;
}

function highestAtOrBelow(price: bigint, table: TickTable): bigint | null {
  if (price <= 0n) {
    return null;
  }

  const capped = price < FIXED_SCALE ? price : FIXED_SCALE - 1n;
  const increment = toScaled(resolveTickRange(capped, table).increment);
  const rounded = capped - (capped % increment);

  return rounded > 0n ? rounded : null;
}

function lowestAtOrAbove(price: bigint, table: TickTable): bigint | null {
  if (price >= FIXED_SCALE) {
    return null;
  }

  const raised = price > 0n ? price : 1n;
  const increment = toScaled(resolveTickRange(raised, table).increment);
  const rounded = ((raised + increment - 1n) / increment) * increment;

  return rounded < FIXED_SCALE ? rounded : null;
}

// Prices with more than six decimals sit between two scaled values.
function toPriceBounds(price: number): { floor: bigint; ceil: bigint } {
  const scaled = price * Number(FIXED_SCALE);
  const nearest = Math.round(scaled);

  if (Math.abs(price - nearest / Number(FIXED_SCALE)) <= MAX_PRICE_DRIFT) {
    return { floor: BigInt(nearest), ceil: BigInt(nearest) };
  }

  return { floor: BigInt(Math.floor(scaled)), ceil: BigInt(Math.ceil(scaled)) };
}

function toScaled(value: DecimalString): ScaledPrice {
  return toScaledPrice(Number(value));
}

function toPrice(scaled: bigint | null): DecimalString | null {
  return scaled === null
    ? null
    : toDecimalString(String(fromScaledPrice(scaled as ScaledPrice)));
}
