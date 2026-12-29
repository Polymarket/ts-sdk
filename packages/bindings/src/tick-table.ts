import { z } from 'zod';
import { type DecimalString, DecimalStringSchema } from './shared';

export type TickRange = {
  /** Lowest price in the range, inclusive. */
  start: DecimalString;
  /** Upper bound of the range, exclusive. */
  end: DecimalString;
  /** Price step within the range. */
  increment: DecimalString;
};

/**
 * Fixed price steps of a market. The ranges are in ascending order and cover
 * every price from 0 to 1.
 */
export type TickTable = {
  ranges: TickRange[];
};

const PRICE_PATTERN = /^\d+(\.\d{1,6})?$/;
const ONE = 1_000_000n;

const TickPriceSchema = z
  .string()
  .regex(PRICE_PATTERN, { abort: true })
  .pipe(DecimalStringSchema);

const TickRangeSchema = z.object({
  start: TickPriceSchema,
  end: TickPriceSchema,
  increment: TickPriceSchema,
}) satisfies z.ZodType<TickRange>;

export const TickTableSchema = z
  .object({ ranges: z.array(TickRangeSchema).min(1).max(8) })
  .superRefine(({ ranges }, context) => {
    const message = findTickTableProblem(ranges);

    if (message !== undefined) {
      context.addIssue({ code: 'custom', message, path: ['ranges'] });
    }
  }) satisfies z.ZodType<TickTable>;

/** A missing table and `null` both mean one step at every price. */
export const OptionalTickTableSchema = TickTableSchema.nullish();

function findTickTableProblem(ranges: TickRange[]): string | undefined {
  const parsed = ranges.map(({ start, end, increment }) => ({
    start: toAtoms(start),
    end: toAtoms(end),
    increment: toAtoms(increment),
  }));

  if (parsed[0]?.start !== 0n || parsed.at(-1)?.end !== ONE) {
    return 'Tick ranges must cover 0 to 1.';
  }

  for (const [index, range] of parsed.entries()) {
    const { start, end, increment } = range;
    const next = parsed[index + 1];
    const mirror = parsed[parsed.length - 1 - index];

    if (start >= end || (next !== undefined && next.start !== end)) {
      return 'Tick ranges must be in order without gaps or overlaps.';
    }

    if (increment === 0n || ONE % increment !== 0n) {
      return 'Every tick increment must divide 1.';
    }

    if (start % increment !== 0n || end % increment !== 0n) {
      return 'Tick range edges must be multiples of the increments beside them.';
    }

    if (next?.increment === increment) {
      return 'Neighbouring tick ranges must have different increments.';
    }

    if (
      mirror?.start !== ONE - end ||
      mirror.end !== ONE - start ||
      mirror.increment !== increment
    ) {
      return 'Tick ranges must be symmetric around 0.5.';
    }
  }

  const increments = parsed
    .map(({ increment }) => increment)
    .sort((a, b) => Number(a - b));
  const nested = increments.every(
    (increment, index) =>
      index === 0 || increment % (increments[index - 1] ?? increment) === 0n,
  );

  return nested ? undefined : 'Tick increments must divide one another.';
}

function toAtoms(value: string): bigint {
  const [whole = '', fraction = ''] = value.split('.');
  return BigInt(whole + fraction.padEnd(6, '0'));
}
