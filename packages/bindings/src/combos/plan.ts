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
  TxHash,
} from '../shared';
import {
  ComboConditionIdSchema,
  DecimalStringSchema,
  E6BigIntStringToDecimalStringSchema,
  EventIdSchema,
  EvmAddressSchema,
  PositionIdSchema,
  TxHashSchema,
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
  routerCall: CollateralReturnRouterCallSchema,
});

export type CollateralReturnPlanResponse = {
  planHash: HexString;
  chainId: number;
  wallet: EvmAddress;
  blockNumber: bigint;
  startingPusd: DecimalString;
  netPusdOut: DecimalString;
  finalPusd: DecimalString;
  operations: CollateralReturnOperation[];
  operationCount: number;
  truncated: boolean;
  estimatedCost: number;
  requiredPusdInput: DecimalString;
  requiredPositions: CollateralReturnPositionAmount[];
  positionSummary: CollateralReturnPositionSummary;
  candidatePositionIds: PositionId[];
  routerCall: CollateralReturnRouterCall;
};

export const CollateralReturnPlanResponseSchema = z
  .object({
    plan_hash: HexStringSchema,
    chain_id: z.number().int(),
    wallet: EvmAddressSchema,
    block_number: z.string().regex(/^\d+$/).transform(BigInt),
    starting_pusd: DecimalStringSchema,
    net_pusd_out: DecimalStringSchema,
    final_pusd: DecimalStringSchema,
    operations: z.array(CollateralReturnOperationSchema),
    operation_count: z.number().int(),
    truncated: z.boolean(),
    estimated_cost: z.number(),
    required_pusd_input: DecimalStringSchema,
    required_positions: z.array(CollateralReturnPositionAmountSchema),
    // Tolerate older service builds that predate the summary field.
    position_summary: CollateralReturnPositionSummarySchema.optional(),
    candidate_position_ids: z.array(PositionIdSchema),
    router_call: CollateralReturnRouterCallSchema,
  })
  .transform(
    (response): CollateralReturnPlanResponse => ({
      blockNumber: response.block_number,
      candidatePositionIds: response.candidate_position_ids,
      chainId: response.chain_id,
      estimatedCost: response.estimated_cost,
      finalPusd: response.final_pusd,
      netPusdOut: response.net_pusd_out,
      operationCount: response.operation_count,
      operations: response.operations,
      planHash: response.plan_hash,
      positionSummary: response.position_summary ?? {
        consumed: [],
        created: [],
      },
      requiredPositions: response.required_positions,
      requiredPusdInput: response.required_pusd_input,
      routerCall: response.router_call,
      startingPusd: response.starting_pusd,
      truncated: response.truncated,
      wallet: response.wallet,
    }),
  );

/** Directional plan scopes. */
export enum CollateralReturnScope {
  /** Return collateral from directional positions. */
  Directional = 'directional',
  /** Spend pUSD and bucket positions to rebuild threshold positions. */
  DirectionalSplit = 'directional_split',
}

const CollateralReturnScopeSchema = z.enum(CollateralReturnScope);

/** Request body for planning a directional collateral return or split. */
export type DirectionalCollateralReturnPlanRequestBody =
  | {
      wallet: EvmAddress;
      operation: 'collateral_return';
      scope: 'directional';
    }
  | {
      wallet: EvmAddress;
      operation: 'split';
      scope: 'directional';
      max_pusd_input?: string;
      event_id?: string;
    };

/** A directional plan request for one wallet. */
export type DirectionalCollateralReturnPlanRequest = {
  wallet: EvmAddress;
  scope: CollateralReturnScope;
  /** Maximum pUSD to spend, for split plans. */
  maxSpend?: number;
  eventId?: DirectionalEventId;
};

// pUSD has six decimals; extra precision is truncated so the cap never grows.
function truncateToSixDecimals(value: number): string {
  const text = /e/i.test(String(value)) ? value.toFixed(20) : String(value);
  const [whole = '0', fraction = ''] = text.split('.');
  const kept = fraction.slice(0, 6).replace(/0+$/, '');
  return kept === '' ? whole : `${whole}.${kept}`;
}

/** Builds the wire body for a directional plan request. */
export function toDirectionalCollateralReturnPlanRequestBody(
  request: DirectionalCollateralReturnPlanRequest,
): DirectionalCollateralReturnPlanRequestBody {
  if (request.scope === CollateralReturnScope.Directional) {
    return {
      wallet: request.wallet,
      operation: 'collateral_return',
      scope: 'directional',
    };
  }

  // A split is an operation on the directional scope. The plan it returns
  // carries the `directional_split` scope.
  return {
    wallet: request.wallet,
    operation: 'split',
    scope: 'directional',
    ...(request.maxSpend === undefined
      ? {}
      : { max_pusd_input: truncateToSixDecimals(request.maxSpend) }),
    // The service keys events by their bytes32 form.
    ...(request.eventId === undefined
      ? {}
      : { event_id: `${request.eventId}000000` }),
  };
}

/**
 * The earlier directional merge that a split operation restores.
 *
 * The planner infers this from the wallet's history: it attributes each split
 * to the newest earlier merges on the same event and pair of lines.
 */
export type DirectionalMergeSource = {
  /** Transaction of the original merge. */
  transactionHash: TxHash;
  /** Log index of the merge in that transaction. */
  logIndex: number;
  /** Size of the original merge. */
  originalAmount: DecimalString;
  /** Part of the merge that was not yet restored when the plan was made. */
  outstandingAmount: DecimalString;
};

const DirectionalMergeSourceSchema = z
  .object({
    transaction_hash: TxHashSchema,
    log_index: z.number().int().nonnegative(),
    original_amount: E6BigIntStringToDecimalStringSchema,
    outstanding_amount: E6BigIntStringToDecimalStringSchema,
  })
  .transform(
    (source): DirectionalMergeSource => ({
      transactionHash: source.transaction_hash,
      logIndex: source.log_index,
      originalAmount: source.original_amount,
      outstandingAmount: source.outstanding_amount,
    }),
  );

export type DirectionalCollateralReturnOperation = {
  kind: CollateralReturnOperationKind;
  eventId: DirectionalEventId;
  conditionId?: ConditionId;
  lowLine?: number;
  highLine?: number;
  /** Outcome index for single-condition operations: 0 is YES or ABOVE. */
  outcome?: 0 | 1;
  amount: DecimalString;
  pusdOut: DecimalString;
  pusdIn?: DecimalString;
  /**
   * The earlier merge this split restores. Absent on splits that do not
   * restore a merge and on every other operation kind.
   */
  sourceMerge?: DirectionalMergeSource;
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
    source_merge: DirectionalMergeSourceSchema.optional(),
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
      sourceMerge: operation.source_merge,
    }),
  );

export type DirectionalCollateralReturnPlanResponse = {
  planHash: HexString;
  chainId: number;
  wallet: EvmAddress;
  scope: CollateralReturnScope;
  blockNumber: bigint;
  startingPusd: DecimalString;
  /** Net pUSD the plan returns. Negative for a split plan, which spends pUSD. */
  netPusdOut: DecimalString;
  finalPusd: DecimalString;
  operations: DirectionalCollateralReturnOperation[];
  operationCount: number;
  truncated: boolean;
  estimatedCost: number;
  requiredPusdInput: DecimalString;
  requiredPositions: CollateralReturnPositionAmount[];
  positionSummary: CollateralReturnPositionSummary;
  candidatePositionIds: PositionId[];
  routerCalls: CollateralReturnRouterCall[];
};

export const DirectionalCollateralReturnPlanResponseSchema = z
  .object({
    plan_hash: HexStringSchema,
    chain_id: z.number().int(),
    wallet: EvmAddressSchema,
    scope: CollateralReturnScopeSchema,
    block_number: z.string().regex(/^\d+$/).transform(BigInt),
    starting_pusd: DecimalStringSchema,
    net_pusd_out: DecimalStringSchema,
    final_pusd: DecimalStringSchema,
    operations: z.array(DirectionalCollateralReturnOperationSchema),
    operation_count: z.number().int(),
    truncated: z.boolean(),
    estimated_cost: z.number(),
    required_pusd_input: DecimalStringSchema,
    required_positions: z.array(CollateralReturnPositionAmountSchema),
    position_summary: CollateralReturnPositionSummarySchema,
    candidate_position_ids: z.array(PositionIdSchema),
    router_calls: z.array(CollateralReturnRouterCallSchema),
  })
  .transform(
    (response): DirectionalCollateralReturnPlanResponse => ({
      blockNumber: response.block_number,
      candidatePositionIds: response.candidate_position_ids,
      chainId: response.chain_id,
      estimatedCost: response.estimated_cost,
      finalPusd: response.final_pusd,
      netPusdOut: response.net_pusd_out,
      operationCount: response.operation_count,
      operations: response.operations,
      planHash: response.plan_hash,
      positionSummary: response.position_summary,
      requiredPositions: response.required_positions,
      requiredPusdInput: response.required_pusd_input,
      routerCalls: response.router_calls,
      scope: response.scope,
      startingPusd: response.starting_pusd,
      truncated: response.truncated,
      wallet: response.wallet,
    }),
  );

/**
 * The directional plan fields execution consumes: the plan identifier, the
 * chain, wallet and scope it was computed for, and the ordered Router calls.
 */
export const DirectionalCollateralReturnPlanSchema = z.looseObject({
  planHash: HexStringSchema,
  chainId: z.number().int(),
  wallet: EvmAddressSchema,
  scope: CollateralReturnScopeSchema,
  routerCalls: z.array(CollateralReturnRouterCallSchema),
});
