import { z } from 'zod';
import {
  type BigIntString,
  toDecimalString,
  toEpochMilliseconds,
} from '../shared';

export const signed128 = z
  .string()
  .regex(/^(0|-?[1-9][0-9]{0,38})$/, { abort: true })
  .refine(
    (value) => BigInt(value) >= -(1n << 127n) && BigInt(value) < 1n << 127n,
  )
  .transform((value) => value as BigIntString);

export function milliseconds(ns: BigIntString) {
  return toEpochMilliseconds(Number(BigInt(ns) / 1_000_000n));
}

export function decimal(units: BigIntString, places: number) {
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
