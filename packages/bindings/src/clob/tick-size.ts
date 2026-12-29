import { z } from 'zod';
import { TickSizeValueSchema } from '../shared';
import { OptionalTickTableSchema } from '../tick-table';

export const TickSizeSchema = z
  .object({
    minimum_tick_size: TickSizeValueSchema,
    tick_table: OptionalTickTableSchema,
  })
  .transform(({ minimum_tick_size, tick_table, ...rest }) => ({
    ...rest,
    minimumTickSize: minimum_tick_size,
    tickTable: tick_table,
  }));

export const FetchTickSizeResponseSchema = TickSizeSchema;

export type TickSize = z.infer<typeof TickSizeSchema>;
export type FetchTickSizeResponse = z.infer<typeof FetchTickSizeResponseSchema>;
