import type { BigIntString } from '@polymarket/types';
import { z } from 'zod';
/** @experimental This API may change in a breaking way in any release, including patch releases. */
export const PerpsUint64Schema = z
  .string()
  .regex(/^(0|[1-9][0-9]{0,19})$/)
  .refine((value) => value.length < 20 || value <= '18446744073709551615')
  .transform((value) => value as BigIntString);
/** @experimental This API may change in a breaking way in any release, including patch releases. */
export const PerpsAccountCutSchema = z.object({
  wal_identity: PerpsUint64Schema,
  seq: PerpsUint64Schema,
});
/** @experimental This API may change in a breaking way in any release, including patch releases. */
export const PerpsPushEnvelopeSchema = z.object({
  type: z.string(),
  schema: z.literal(0),
});
/** @experimental This API may change in a breaking way in any release, including patch releases. */
export const PerpsPushChallengeSchema = z.object({
  plane: z.string().regex(/^[0-9a-f]{16}$/),
  wal_identity: PerpsUint64Schema,
  nonce: z.string().regex(/^[0-9a-f]{64}$/),
});
/** @experimental This API may change in a breaking way in any release, including patch releases. */
export const PerpsAccountSubscribedSchema = z.object({
  request_id: z.number().int(),
  subscription_id: z.string(),
  generation_id: z.string(),
  op: z.enum(['subscribe', 'resync']),
  cut: PerpsAccountCutSchema,
  delivery: z.enum(['snapshot', 'continuation', 'resync', 'reconcile']),
});
/** @experimental This API may change in a breaking way in any release, including patch releases. */
export const PerpsAccountPublicationSchema = z
  .object({
    account: z.number().int(),
    wal_identity: PerpsUint64Schema,
    seq: PerpsUint64Schema,
    generation_id: z.string(),
    delivery: z.string(),
  })
  .passthrough();
/** @experimental This API may change in a breaking way in any release, including patch releases. */
export type PerpsAccountPublication = z.output<
  typeof PerpsAccountPublicationSchema
>;

/** @experimental This API may change in a breaking way in any release, including patch releases. */
export const PerpsPushNotificationEnvelopeSchema = z.object({
  account: z.number(),
  subscription_id: z.string(),
  facts: z.record(z.string(), z.unknown()),
});
