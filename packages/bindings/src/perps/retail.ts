import { z } from 'zod';
import { EpochMillisecondsSchema } from '../shared';
import { PerpsChaseIdSchema } from './chases';
import { PerpsOrderIdSchema, PerpsUint64Schema } from './common';
import { PerpsTwapIdSchema } from './twaps';

const rejected = z.object({ ok: z.literal(false), code: z.string() });
const committed = z.object({
  ok: z.literal(true),
  wal_sequence: PerpsUint64Schema,
});
/** @experimental This API may change in a breaking way in any release, including patch releases. */
export const PerpsRetailReceiptSchema = z.discriminatedUnion('ok', [
  rejected,
  committed,
]);
/** @experimental This API may change in a breaking way in any release, including patch releases. */
export const PerpsRetailChaseReceiptSchema = z.discriminatedUnion('ok', [
  rejected,
  committed.extend({
    parent_id: PerpsChaseIdSchema,
    ts: EpochMillisecondsSchema.optional(),
  }),
]);
/** @experimental This API may change in a breaking way in any release, including patch releases. */
export const PerpsRetailTwapReceiptSchema = z.discriminatedUnion('ok', [
  rejected,
  committed.extend({
    order_id: PerpsTwapIdSchema,
    ts: EpochMillisecondsSchema.optional(),
  }),
]);
const triggerResult = z.object({
  index: z.number().int().nonnegative(),
  error: z.string().optional(),
  terminal: z
    .object({
      status: z.string(),
      order_id: PerpsOrderIdSchema.optional(),
      reject_label: z.string().optional(),
    })
    .optional(),
  status: z.string().optional(),
  order_id: PerpsOrderIdSchema.optional(),
});
/** @experimental This API may change in a breaking way in any release, including patch releases. */
export const PerpsRetailTriggerBatchSchema = z.object({
  results: z.array(triggerResult),
});

/** @experimental This API may change in a breaking way in any release, including patch releases. */
export const PerpsRetailParentSchema = z.object({
  kind: z.string(),
  market: z.uint32(),
  parent_id: PerpsUint64Schema,
  side: z.enum(['buy', 'sell']),
  status: z.string(),
  client_order_id: z.array(z.uint32().max(255)).length(16).nullish(),
});

/** @experimental This API may change in a breaking way in any release, including patch releases. */
export const PerpsRetailTwapParentSchema = PerpsRetailParentSchema.extend({
  kind: z.literal('twap'),
  total: PerpsUint64Schema,
  filled: PerpsUint64Schema,
  created_at_ns: PerpsUint64Schema.nullish(),
  execution: z
    .object({
      slip_bps: z.uint32(),
      reduce_only: z.boolean(),
      twap: z.object({ interval_ns: PerpsUint64Schema }),
    })
    .nullish(),
  twap: z
    .object({
      duration_ns: PerpsUint64Schema,
      start_at_ns: PerpsUint64Schema,
      paused: z.boolean(),
      randomized: z.boolean(),
      min_price_ticks: PerpsUint64Schema,
      max_price_ticks: PerpsUint64Schema,
      slices_sent: z.uint32(),
      slice_count: z.uint32(),
      bound_child_id: PerpsUint64Schema.nullish(),
      source_client_order_id: z.string().nullish(),
    })
    .nullish(),
});
