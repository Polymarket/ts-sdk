import { z } from 'zod';
import { EpochMillisecondsSchema } from '../shared';
import { PerpsBuilderEarningSchema } from './builders';
import { PerpsTxHashSchema, PerpsUint64Schema } from './common';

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
  include: z.array(z.string()).optional(),
  op: z.enum(['subscribe', 'resync']),
  cut: PerpsAccountCutSchema,
  delivery: z.enum(['snapshot', 'continuation', 'resync', 'reconcile']),
});
// Each family owns its facts. Only fill hashes use this absence convention.
const accountChangeSchema = z.union([
  z.looseObject({
    family: z.literal('fill'),
    facts: z.looseObject({
      hash: z.preprocess(
        (hash) => (hash === null ? undefined : hash),
        PerpsTxHashSchema,
      ),
    }),
  }),
  z.looseObject({ family: z.string().refine((family) => family !== 'fill') }),
]);

/** @experimental This API may change in a breaking way in any release, including patch releases. */
export const PerpsAccountPublicationSchema = z
  .object({
    account: z.number().int(),
    wal_identity: PerpsUint64Schema,
    seq: PerpsUint64Schema,
    generation_id: z.string(),
    delivery: z.string().optional(),
    changes: z.array(accountChangeSchema).optional(),
  })
  .passthrough();
/** @experimental This API may change in a breaking way in any release, including patch releases. */
export type PerpsAccountPublication = z.output<
  typeof PerpsAccountPublicationSchema
>;

/** @experimental This API may change in a breaking way in any release, including patch releases. */
export const PerpsAccountBuilderFillsSchema = z.object({
  type: z.literal('builder_fills'),
  schema: z.literal(0),
  family: z.literal('builder_fills'),
  account: z.uint32(),
  wal_identity: PerpsUint64Schema,
  seq: PerpsUint64Schema,
  timestamp: EpochMillisecondsSchema,
  fills: z.array(PerpsBuilderEarningSchema),
  generation_id: z.string(),
  subscription_id: z.string(),
  record_cut: PerpsAccountCutSchema,
});

/** @experimental This API may change in a breaking way in any release, including patch releases. */
export const PerpsPushNotificationEnvelopeSchema = z.object({
  account: z.number(),
  subscription_id: z.string(),
  facts: z.record(z.string(), z.unknown()),
});
