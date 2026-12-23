import type { ConditionId } from '@polymarket/bindings';
import {
  type CollateralReturnRouterCall,
  type CollateralReturnScope,
  toDirectionalCollateralReturnPlanRequestBody,
} from '@polymarket/bindings/combos';
import type {
  RelayerDepositWalletExecuteRequest,
  RelayerLegacyExecuteRequest,
} from '@polymarket/bindings/relayer';
import {
  type EvmAddress,
  type HexString,
  invariant,
  isSameEvmAddress,
  type NonEmptyArray,
} from '@polymarket/types';
import { UnexpectedResponseError } from '../errors';
import { directionalEventIdOf } from '../protocol';
import type { TransactionCall } from '../types';

export type DirectionalPlanInput = {
  wallet: EvmAddress;
  scope: CollateralReturnScope;
  maxSpend?: number;
  conditionId?: ConditionId | undefined;
};

export function planRequest(
  input: DirectionalPlanInput | { wallet: EvmAddress },
) {
  if (!('scope' in input))
    return {
      path: '/v1/collateral-return/plan',
      json: { wallet: input.wallet },
    };
  const { conditionId, ...body } = input;
  return {
    path: '/v1/positions/plan',
    json: toDirectionalCollateralReturnPlanRequestBody({
      ...body,
      eventId:
        conditionId === undefined
          ? undefined
          : directionalEventIdOf(conditionId),
    }),
  };
}

export function planCalls(
  routerCalls: CollateralReturnRouterCall[],
  scope: CollateralReturnScope | undefined,
  router: EvmAddress,
): NonEmptyArray<TransactionCall> {
  const [first, ...rest] = routerCalls;
  invariant(first !== undefined, 'Expected a plan with at least one call');
  const calls: NonEmptyArray<TransactionCall> = [
    { ...first, value: 0n },
    ...rest.map((call) => ({ ...call, value: 0n })),
  ];

  if (scope !== undefined) {
    if (calls.some((call) => !isSameEvmAddress(call.to, router))) {
      throw new UnexpectedResponseError(
        'Every directional plan call must target the configured Router.',
      );
    }
  }
  return calls;
}

export function planSubmission(
  planHash: HexString,
  scope: CollateralReturnScope | undefined,
  envelope: RelayerDepositWalletExecuteRequest | RelayerLegacyExecuteRequest,
) {
  return {
    path:
      scope === undefined
        ? '/v1/collateral-return/submit'
        : '/v1/positions/plan/submit',
    json: {
      envelope,
      plan_hash: planHash,
      ...(scope === undefined ? {} : { scope }),
    },
  };
}
