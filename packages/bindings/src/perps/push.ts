import { z } from 'zod';
import { EpochMillisecondsSchema } from '../shared';
import { PerpsBuilderEarningSchema } from './builders';
import {
  PerpsDepositStatusSchema,
  PerpsTxHashSchema,
  PerpsUint64Schema,
} from './common';
import { PerpsDepositUpdateSchema } from './funds';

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
    subscription_id: z.string().optional(),
    record_cut: PerpsAccountCutSchema.optional(),
    delivery: z.string().optional(),
    timestamp: EpochMillisecondsSchema.optional(),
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

/** Deposit changes are flat members of the v2 account publication.
 * @experimental This API may change in a breaking way in any release, including patch releases.
 */
export const PerpsAccountDepositChangeSchema = z
  .object({
    family: z.literal('deposit'),
    hash: z.string(),
    status: PerpsDepositStatusSchema,
    asset: z.string().nullable(),
    token: z.string(),
    amount: z.string().nullable(),
    amount_atoms: z.string().regex(/^\d+$/),
  })
  .transform(
    (change): z.input<typeof PerpsDepositUpdateSchema> => ({
      hash: change.hash,
      status: change.status,
      asset:
        change.amount === null ? change.token : (change.asset ?? change.token),
      amount: change.amount ?? change.amount_atoms,
    }),
  )
  .pipe(PerpsDepositUpdateSchema);

/** @experimental This API may change in a breaking way in any release, including patch releases. */
export const PerpsAccountPortfolioImageSchema = z.looseObject({
  positions: z.array(z.looseObject({ market: z.uint32() })),
});
const markPosition = z
  .tuple([
    z.uint32(),
    z.string(),
    z.string(),
    z.string(),
    z.string().nullable(),
    z.string(),
    z.string(),
    z.string(),
    z.string().nullable(),
    PerpsUint64Schema.nullable(),
    z.object({ tier: PerpsUint64Schema.nullable() }),
  ])
  .transform(
    ([
      market,
      initial_margin,
      maintenance_margin,
      position_value,
      liquidation_price,
      unrealized_pnl,
      return_on_equity,
      outstanding_funding,
      accumulated_funding,
      share_unit_version,
      adl,
    ]) => ({
      market,
      initial_margin,
      maintenance_margin,
      position_value,
      liquidation_price,
      unrealized_pnl,
      return_on_equity,
      outstanding_funding,
      accumulated_funding,
      share_unit_version,
      adl_index: adl.tier,
    }),
  );
/** @experimental This API may change in a breaking way in any release, including patch releases. */
export const PerpsPortfolioMarkDeltaSchema = z.object({
  base_seq: PerpsUint64Schema,
  portfolio: z.object({
    sequence: PerpsUint64Schema,
    equity: z.string(),
    initial_margin: z.string(),
    maintenance_margin: z.string(),
    available_order_margin: z.string(),
    total_position_value: z.string(),
    withdrawable: z.string(),
    in_liquidation: z.boolean(),
    positions: z.array(markPosition),
  }),
});
