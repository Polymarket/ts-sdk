import { expectHexString, type HexString } from '@polymarket/types';
import { z } from 'zod';
import {
  DirectionalConditionIdSchema,
  type DirectionalEventId,
  DirectionalEventIdSchema,
} from '../protocol/ids';
import type {
  ComboConditionId,
  ConditionId,
  DecimalString,
  EventId,
  EvmAddress,
  PositionId,
} from '../shared';
import {
  ComboConditionIdSchema,
  DecimalStringSchema,
  E6BigIntStringToDecimalStringSchema,
  EventIdSchema,
  EvmAddressSchema,
  PositionIdSchema,
} from '../shared';

const HexStringSchema = z.string().transform((value) => expectHexString(value));

/**
 * Known collateral-return plan operation kinds.
 *
 * The service evolves this set independently of released clients, so plan
 * parsing accepts unknown kinds as plain strings; see
 * {@link CollateralReturnOperationKind}.
 */
export enum CollateralReturnKnownOperationKind {
  Split = 'split',
  Merge = 'merge',
  Redeem = 'redeem',
  SplitOnCondition = 'split_on_condition',
  MergeOnCondition = 'merge_on_condition',
  SplitOnEvent = 'split_on_event',
  MergeOnEvent = 'merge_on_event',
  ConvertOnEvent = 'convert_on_event',
  Extract = 'extract',
  Inject = 'inject',
  ConvertToYesBasket = 'convert_to_yes_basket',
  MergeFromYesBasket = 'merge_from_yes_basket',
  Compress = 'compress',
  MergeDirectional = 'merge_directional',
  HorizontalMerge = 'horizontal_merge',
  SplitDirectional = 'split_directional',
}

/**
 * A collateral-return operation kind. Known kinds are enumerated in
 * {@link CollateralReturnKnownOperationKind}; newly introduced kinds flow
 * through as plain strings so plans keep parsing before a client release that
 * enumerates them.
 */
export type CollateralReturnOperationKind =
  | CollateralReturnKnownOperationKind
  | (string & {});

const CollateralReturnOperationKindSchema = z
  .string()
  .transform((value): CollateralReturnOperationKind => value);

export type CollateralReturnOperation = {
  kind: CollateralReturnOperationKind;
  conditionId?: ComboConditionId;
  eventId?: EventId;
  positionId?: PositionId;
  conditionIndex: number;
  amount: DecimalString;
};

const CollateralReturnOperationSchema = z
  .object({
    kind: CollateralReturnOperationKindSchema,
    condition_id: ComboConditionIdSchema.optional(),
    event_id: EventIdSchema.optional(),
    position_id: PositionIdSchema.optional(),
    // The wire format omits zero values, so an absent index means 0.
    condition_index: z.number().int().nonnegative().optional().default(0),
    amount: E6BigIntStringToDecimalStringSchema,
  })
  .transform(
    (operation): CollateralReturnOperation => ({
      amount: operation.amount,
      conditionId: operation.condition_id,
      conditionIndex: operation.condition_index,
      eventId: operation.event_id,
      kind: operation.kind,
      positionId: operation.position_id,
    }),
  );

export type CollateralReturnPositionAmount = {
  positionId: PositionId;
  amount: DecimalString;
};

const CollateralReturnPositionAmountSchema = z
  .object({
    position_id: PositionIdSchema,
    amount: E6BigIntStringToDecimalStringSchema,
  })
  .transform(
    (position): CollateralReturnPositionAmount => ({
      amount: position.amount,
      positionId: position.position_id,
    }),
  );

export type CollateralReturnPositionSummary = {
  consumed: CollateralReturnPositionAmount[];
  created: CollateralReturnPositionAmount[];
};

const CollateralReturnPositionSummarySchema = z
  .object({
    consumed: z.array(CollateralReturnPositionAmountSchema),
    created: z.array(CollateralReturnPositionAmountSchema),
  })
  .transform(
    (summary): CollateralReturnPositionSummary => ({
      consumed: summary.consumed,
      created: summary.created,
    }),
  );

export type CollateralReturnRouterCall = {
  to: EvmAddress;
  data: HexString;
};

const CollateralReturnRouterCallSchema = z
  .object({
    to: EvmAddressSchema,
    data: HexStringSchema,
  })
  .transform(
    (call): CollateralReturnRouterCall => ({
      data: call.data,
      to: call.to,
    }),
  );

/**
 * The plan fields execution consumes: the plan identifier round-tripped to
 * the service, the chain and wallet the plan was computed for, and the exact
 * Router call the execution signs and submits.
 */
export const CollateralReturnPlanSchema = z.looseObject({
  planHash: HexStringSchema,
  chainId: z.number().int(),
  wallet: EvmAddressSchema,
  scope: z.literal('combos').optional(),
  routerCall: CollateralReturnRouterCallSchema,
});

type CollateralReturnPlanFields = {
  planHash: HexString;
  chainId: number;
  wallet: EvmAddress;
  blockNumber: bigint;
  startingPusd: DecimalString;
  netPusdOut: DecimalString;
  finalPusd: DecimalString;
  operationCount: number;
  truncated: boolean;
  estimatedCost: number;
  requiredPusdInput: DecimalString;
  requiredPositions: CollateralReturnPositionAmount[];
  positionSummary: CollateralReturnPositionSummary;
  candidatePositionIds: PositionId[];
};

export type CollateralReturnPlanResponse = CollateralReturnPlanFields & {
  scope?: 'combos';
  operations: CollateralReturnOperation[];
  routerCall: CollateralReturnRouterCall;
};

const CollateralReturnPlanFieldsSchema = z.object({
  plan_hash: HexStringSchema,
  chain_id: z.number().int(),
  wallet: EvmAddressSchema,
  block_number: z.string().regex(/^\d+$/).transform(BigInt),
  starting_pusd: DecimalStringSchema,
  net_pusd_out: DecimalStringSchema,
  final_pusd: DecimalStringSchema,
  operation_count: z.number().int(),
  truncated: z.boolean(),
  estimated_cost: z.number(),
  required_pusd_input: DecimalStringSchema,
  required_positions: z.array(CollateralReturnPositionAmountSchema),
  // Tolerate older service builds that predate the summary field.
  position_summary: CollateralReturnPositionSummarySchema.optional(),
  candidate_position_ids: z.array(PositionIdSchema),
});

function normalizePlanFields(
  response: z.output<typeof CollateralReturnPlanFieldsSchema>,
): CollateralReturnPlanFields {
  return {
    blockNumber: response.block_number,
    candidatePositionIds: response.candidate_position_ids,
    chainId: response.chain_id,
    estimatedCost: response.estimated_cost,
    finalPusd: response.final_pusd,
    netPusdOut: response.net_pusd_out,
    operationCount: response.operation_count,
    planHash: response.plan_hash,
    positionSummary: response.position_summary ?? { consumed: [], created: [] },
    requiredPositions: response.required_positions,
    requiredPusdInput: response.required_pusd_input,
    startingPusd: response.starting_pusd,
    truncated: response.truncated,
    wallet: response.wallet,
  };
}

export const CollateralReturnPlanResponseSchema =
  CollateralReturnPlanFieldsSchema.extend({
    scope: z.literal('combos').optional(),
    operations: z.array(CollateralReturnOperationSchema),
    router_call: CollateralReturnRouterCallSchema,
  }).transform(
    (response): CollateralReturnPlanResponse => ({
      ...normalizePlanFields(response),
      ...(response.scope === undefined ? {} : { scope: response.scope }),
      operations: response.operations,
      routerCall: response.router_call,
    }),
  );

const DirectionalCollateralReturnScopeSchema = z.enum([
  'directional',
  'directional_split',
]);

export type DirectionalCollateralReturnScope = z.infer<
  typeof DirectionalCollateralReturnScopeSchema
>;

export type DirectionalCollateralReturnOperation = {
  kind: CollateralReturnOperationKind;
  eventId: DirectionalEventId;
  conditionId?: ConditionId;
  lowLine?: number;
  highLine?: number;
  outcome?: 0 | 1;
  amount: DecimalString;
  pusdOut: DecimalString;
  pusdIn?: DecimalString;
};

const DirectionalCollateralReturnOperationSchema = z
  .object({
    kind: CollateralReturnOperationKindSchema,
    event_id: DirectionalEventIdSchema,
    condition_id: DirectionalConditionIdSchema.optional(),
    low_line: z.number().int().positive().optional(),
    high_line: z.number().int().positive().optional(),
    outcome: z.union([z.literal(0), z.literal(1)]).optional(),
    amount: E6BigIntStringToDecimalStringSchema,
    pusd_out: E6BigIntStringToDecimalStringSchema,
    pusd_in: E6BigIntStringToDecimalStringSchema.optional(),
  })
  .transform(
    (operation): DirectionalCollateralReturnOperation => ({
      kind: operation.kind,
      eventId: operation.event_id,
      conditionId: operation.condition_id,
      lowLine: operation.low_line,
      highLine: operation.high_line,
      outcome: operation.outcome,
      amount: operation.amount,
      pusdOut: operation.pusd_out,
      pusdIn: operation.pusd_in,
    }),
  );

export type DirectionalCollateralReturnPlanResponse =
  CollateralReturnPlanFields & {
    scope: DirectionalCollateralReturnScope;
    operations: DirectionalCollateralReturnOperation[];
    routerCalls: CollateralReturnRouterCall[];
  };

export const DirectionalCollateralReturnPlanResponseSchema =
  CollateralReturnPlanFieldsSchema.extend({
    scope: DirectionalCollateralReturnScopeSchema,
    operations: z.array(DirectionalCollateralReturnOperationSchema),
    router_calls: z.array(CollateralReturnRouterCallSchema),
  }).transform(
    (response): DirectionalCollateralReturnPlanResponse => ({
      ...normalizePlanFields(response),
      scope: response.scope,
      operations: response.operations,
      routerCalls: response.router_calls,
    }),
  );

/** The fields needed to sign and submit a directional plan. */
export const DirectionalCollateralReturnPlanSchema = z.looseObject({
  planHash: HexStringSchema,
  chainId: z.number().int(),
  wallet: EvmAddressSchema,
  scope: DirectionalCollateralReturnScopeSchema,
  routerCalls: z.array(CollateralReturnRouterCallSchema),
});
