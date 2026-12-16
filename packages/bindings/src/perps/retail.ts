import { z } from 'zod';
import { PerpsOrderIdSchema } from './common';
import { PerpsUint64Schema } from './push';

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
  committed.extend({ parent_id: PerpsUint64Schema }),
]);
/** @experimental This API may change in a breaking way in any release, including patch releases. */
export const PerpsRetailTwapReceiptSchema = z.discriminatedUnion('ok', [
  rejected,
  committed.extend({ order_id: PerpsUint64Schema }),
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
