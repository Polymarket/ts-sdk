import {
  type EvmAddress,
  PositiveDecimalNumberSchema,
} from '@polymarket/bindings';
import {
  type CollateralReturnPlanResponse,
  CollateralReturnPlanResponseSchema,
  CollateralReturnPlanSchema,
  type CollateralReturnRouterCall,
  CollateralReturnScope,
  type DirectionalCollateralReturnPlanRequest,
  type DirectionalCollateralReturnPlanResponse,
  DirectionalCollateralReturnPlanResponseSchema,
  DirectionalCollateralReturnPlanSchema,
  toDirectionalCollateralReturnPlanRequestBody,
} from '@polymarket/bindings/combos';
import { WalletType } from '@polymarket/bindings/gamma';
import { DirectionalConditionIdSchema } from '@polymarket/bindings/protocol';
import {
  type RelayerDepositWalletExecuteRequest,
  RelayerExecuteResponseSchema,
  type RelayerLegacyExecuteRequest,
  RelayerTransactionType,
} from '@polymarket/bindings/relayer';
import {
  delay,
  type EvmSignature,
  type HexString,
  invariant,
  isSameEvmAddress,
  type NonEmptyArray,
} from '@polymarket/types';
import { z } from 'zod';
import type { BaseSecureClient } from '../clients';
import {
  CancelledSigningError,
  makeErrorGuard,
  RateLimitError,
  RequestAbortedError,
  RequestRejectedError,
  SigningError,
  TransportError,
  UnexpectedResponseError,
  UserInputError,
} from '../errors';
import { parseUserInput } from '../input';
import { directionalEventIdOf } from '../protocol';
import type { RequestOptions } from '../request-options';
import type { TransactionCall, TransactionHandle } from '../types';
import { completeWith } from '../workflow';
import {
  buildDepositWalletExecuteRequest,
  buildProxyWalletExecuteRequest,
  buildSafeWalletExecuteRequest,
  extractOnChainNonceFromSubmitError,
  GaslessTransactionHandle,
  type GaslessWorkflowRequest,
  isRetryableGaslessSubmitError,
  resignDepositWalletExecuteRequest,
} from './gasless';
import { assertSplitSigner } from './positions';

export {
  CollateralReturnKnownOperationKind,
  type CollateralReturnOperation,
  type CollateralReturnOperationKind,
  type CollateralReturnPlanResponse,
  type CollateralReturnPositionAmount,
  type CollateralReturnPositionSummary,
  type CollateralReturnRouterCall,
  CollateralReturnScope,
  type DirectionalCollateralReturnOperation,
  type DirectionalCollateralReturnPlanResponse,
  type DirectionalMergeSource,
} from '@polymarket/bindings/combos';

// Planning and submit re-validation both recompute wallet state server-side
// and can take well beyond the transport's standard timeout.
const COLLATERAL_RETURN_REQUEST_TIMEOUT_MS = 2 * 60_000;

/** Positions a collateral return plan draws from. */
export type PlanCollateralReturnScope = 'combo' | 'directional';

/** Parameters for planning a collateral return from Combo positions. */
export type PlanComboCollateralReturnRequest = {
  /** Plans from Combo positions. This is the default. */
  scope?: 'combo';
};

/** Parameters for planning a collateral return from directional positions. */
export type PlanDirectionalCollateralReturnRequest = {
  /** Plans from the positions held in directional events. */
  scope: 'directional';
};

/** Parameters for planning a collateral return. */
export type PlanCollateralReturnRequest =
  | PlanComboCollateralReturnRequest
  | PlanDirectionalCollateralReturnRequest;

const PlanCollateralReturnRequestSchema = z.strictObject({
  scope: z.enum(['combo', 'directional']).default('combo'),
});

export type PlanCollateralReturnError =
  | RateLimitError
  | RequestAbortedError
  | RequestRejectedError
  | TransportError
  | UnexpectedResponseError
  | UserInputError;
export const PlanCollateralReturnError = makeErrorGuard(
  RateLimitError,
  RequestAbortedError,
  RequestRejectedError,
  TransportError,
  UnexpectedResponseError,
  UserInputError,
);

/**
 * Plans a collateral return for the authenticated account.
 *
 * Plans from Combo positions by default. Pass `{ scope: 'directional' }` to
 * plan from the positions held in directional events.
 *
 * @remarks
 * This is a low-level function. Most SDK consumers should prefer the client instance API.
 *
 * @throws {@link PlanCollateralReturnError}
 * Thrown on failure.
 */
export function planCollateralReturn(
  client: BaseSecureClient,
  request: PlanDirectionalCollateralReturnRequest,
  options?: RequestOptions,
): Promise<DirectionalCollateralReturnPlanResponse>;
export function planCollateralReturn(
  client: BaseSecureClient,
  request?: PlanComboCollateralReturnRequest,
  options?: RequestOptions,
): Promise<CollateralReturnPlanResponse>;
export function planCollateralReturn(
  client: BaseSecureClient,
  request?: PlanCollateralReturnRequest,
  options?: RequestOptions,
): Promise<
  CollateralReturnPlanResponse | DirectionalCollateralReturnPlanResponse
>;
export async function planCollateralReturn(
  client: BaseSecureClient,
  request: PlanCollateralReturnRequest = {},
  options?: RequestOptions,
): Promise<
  CollateralReturnPlanResponse | DirectionalCollateralReturnPlanResponse
> {
  const { scope } = parseUserInput(request, PlanCollateralReturnRequestSchema);
  assertCollateralReturnAccount(client);

  if (scope === 'directional') {
    return requestDirectionalPlan(
      client,
      {
        wallet: client.account.wallet,
        scope: CollateralReturnScope.Directional,
      },
      options,
    );
  }

  return client.combos.postRead('/v1/collateral-return/plan', {
    ...options,
    timeout: options?.timeout ?? COLLATERAL_RETURN_REQUEST_TIMEOUT_MS,
    json: { wallet: client.account.wallet },
    schema: CollateralReturnPlanResponseSchema,
  });
}

/** Parameters for planning directional splits. */
export type PlanDirectionalSplitRequest = {
  /** Maximum pUSD to spend, in decimal units with at most six decimal places. */
  maxSpend: number;
  /**
   * Condition ID of any market in a directional event (`bytes31`, or `bytes32`
   * with a zero final byte). Limits the plan to the event containing that
   * condition.
   */
  conditionId?: string;
};

// Above this, a JavaScript number no longer holds six-decimal precision.
const MAX_SPEND_LIMIT = 1_000_000_000;

const PlanDirectionalSplitRequestSchema = z.strictObject({
  maxSpend: PositiveDecimalNumberSchema.refine(
    (value) => value >= 0.000001,
    'Expected at least 0.000001 pUSD',
  )
    .refine(
      (value) => value <= MAX_SPEND_LIMIT,
      `Expected at most ${MAX_SPEND_LIMIT} pUSD`,
    )
    .refine(
      (value) => Number(value.toFixed(6)) === value,
      'Expected at most six decimal places',
    ),
  conditionId: DirectionalConditionIdSchema.optional(),
});

export type PlanDirectionalSplitError =
  | RateLimitError
  | RequestAbortedError
  | RequestRejectedError
  | TransportError
  | UnexpectedResponseError
  | UserInputError;
export const PlanDirectionalSplitError = makeErrorGuard(
  RateLimitError,
  RequestAbortedError,
  RequestRejectedError,
  TransportError,
  UnexpectedResponseError,
  UserInputError,
);

/**
 * Plans directional splits that spend pUSD and bucket YES positions to rebuild
 * threshold positions for the authenticated account.
 *
 * @remarks
 * This is a low-level function. Most SDK consumers should prefer the client instance API.
 *
 * @throws {@link PlanDirectionalSplitError}
 * Thrown on failure.
 */
export async function planDirectionalSplit(
  client: BaseSecureClient,
  request: PlanDirectionalSplitRequest,
  options?: RequestOptions,
): Promise<DirectionalCollateralReturnPlanResponse> {
  const params = parseUserInput(request, PlanDirectionalSplitRequestSchema);
  assertCollateralReturnAccount(client);
  assertSplitSigner(client);

  return requestDirectionalPlan(
    client,
    {
      wallet: client.account.wallet,
      scope: CollateralReturnScope.DirectionalSplit,
      maxSpend: params.maxSpend,
      eventId:
        params.conditionId === undefined
          ? undefined
          : directionalEventIdOf(params.conditionId),
    },
    options,
  );
}

function requestDirectionalPlan(
  client: BaseSecureClient,
  body: DirectionalCollateralReturnPlanRequest,
  options?: RequestOptions,
): Promise<DirectionalCollateralReturnPlanResponse> {
  return client.combos.postRead('/v1/positions/plan', {
    ...options,
    timeout: options?.timeout ?? COLLATERAL_RETURN_REQUEST_TIMEOUT_MS,
    json: toDirectionalCollateralReturnPlanRequestBody(body),
    schema: DirectionalCollateralReturnPlanResponseSchema.refine(
      (plan) => plan.scope === body.scope,
      'Expected a plan matching the requested scope',
    ),
  });
}

/** Parameters for executing a collateral return or directional plan. */
export type ExecutePlanRequest = {
  plan:
    | {
        planHash: string;
        chainId: number;
        wallet: string;
        routerCall: CollateralReturnRouterCall;
      }
    | {
        planHash: string;
        chainId: number;
        wallet: string;
        scope: CollateralReturnScope;
        routerCalls: CollateralReturnRouterCall[];
      };
};

type ExecutablePlan = {
  planHash: HexString;
  chainId: number;
  wallet: EvmAddress;
  scope?: CollateralReturnScope;
  routerCalls: CollateralReturnRouterCall[];
};

/** @deprecated Use {@link ExecutePlanRequest}. */
export type ExecuteCollateralReturnPlanRequest = ExecutePlanRequest;

const ExecutePlanRequestSchema = z.object({
  plan: z
    .union([
      DirectionalCollateralReturnPlanSchema.transform(
        (plan): ExecutablePlan => ({
          planHash: plan.planHash,
          chainId: plan.chainId,
          wallet: plan.wallet,
          scope: plan.scope,
          routerCalls: plan.routerCalls,
        }),
      ),
      CollateralReturnPlanSchema.transform(
        (plan): ExecutablePlan => ({
          planHash: plan.planHash,
          chainId: plan.chainId,
          wallet: plan.wallet,
          routerCalls: [plan.routerCall],
        }),
      ),
    ])
    .refine((plan) => plan.routerCalls.length > 0, {
      path: ['routerCalls'],
      message: 'Expected at least one call to execute',
    }),
});

export type CollateralReturnExecutionWorkflow = AsyncGenerator<
  GaslessWorkflowRequest,
  TransactionHandle,
  EvmAddress | EvmSignature | TransactionHandle
>;

const COLLATERAL_RETURN_SUBMIT_RETRY_ATTEMPTS = 10;
const COLLATERAL_RETURN_METADATA = 'Collateral return';

export type PrepareCollateralReturnExecutionError =
  | RateLimitError
  | RequestRejectedError
  | TransportError
  | UnexpectedResponseError
  | UserInputError;
export const PrepareCollateralReturnExecutionError = makeErrorGuard(
  RateLimitError,
  RequestRejectedError,
  TransportError,
  UnexpectedResponseError,
  UserInputError,
);

/**
 * Starts a collateral return execution workflow for a previously requested
 * plan.
 *
 * The workflow signs the plan's ordered calls as one wallet transaction and
 * submits them.
 *
 * @remarks
 * This is a low-level function. Most SDK consumers should prefer the client instance API.
 *
 * @throws {@link PrepareCollateralReturnExecutionError}
 * Thrown on failure.
 */
export async function prepareCollateralReturnExecution(
  client: BaseSecureClient,
  request: ExecutePlanRequest,
): Promise<CollateralReturnExecutionWorkflow> {
  const { plan } = parseUserInput(request, ExecutePlanRequestSchema);

  invariant(
    client.supportsGasless,
    'Collateral return execution requires a Relayer API Key or Builder API Key in the client configuration.',
  );
  assertCollateralReturnAccount(client);

  if (!isSameEvmAddress(plan.wallet, client.account.wallet)) {
    throw new UserInputError(
      'The collateral return plan was created for a different wallet than the authenticated account.',
    );
  }

  if (plan.chainId !== client.environment.chainId) {
    throw new UserInputError(
      `The collateral return plan was created for chain ${plan.chainId}, but the client is configured for chain ${client.environment.chainId}.`,
    );
  }

  const { scope } = plan;
  const [first, ...rest] = plan.routerCalls;
  invariant(first !== undefined, 'Expected a plan with at least one call');
  const calls: NonEmptyArray<TransactionCall> = [
    { ...first, value: 0n },
    ...rest.map((call) => ({ ...call, value: 0n })),
  ];

  if (scope !== undefined) {
    if (
      calls.some(
        (call) =>
          !isSameEvmAddress(
            call.to,
            client.environment.contracts.protocolV2Router,
          ),
      )
    ) {
      throw new UnexpectedResponseError(
        'Every directional plan call must target the configured Router.',
      );
    }
    if (scope === CollateralReturnScope.DirectionalSplit) {
      assertSplitSigner(client);
    }
  }

  return async function* (): CollateralReturnExecutionWorkflow {
    for (
      let attempt = 0;
      attempt <= COLLATERAL_RETURN_SUBMIT_RETRY_ATTEMPTS;
      attempt += 1
    ) {
      try {
        const envelope = yield* buildCollateralReturnEnvelope(
          client,
          calls,
          scope !== undefined,
        );

        try {
          return await submitCollateralReturnPlan(
            client,
            plan.planHash,
            scope,
            envelope,
          );
        } catch (error) {
          const nonce = extractOnChainNonceFromSubmitError(error);
          if (
            nonce === undefined ||
            envelope.type !== RelayerTransactionType.WALLET
          ) {
            throw error;
          }

          const resignedEnvelope = yield* resignDepositWalletExecuteRequest(
            client,
            envelope,
            calls,
            nonce,
          );

          return await submitCollateralReturnPlan(
            client,
            plan.planHash,
            scope,
            resignedEnvelope,
          );
        }
      } catch (error) {
        if (
          !isRetryableGaslessSubmitError(error) ||
          attempt === COLLATERAL_RETURN_SUBMIT_RETRY_ATTEMPTS
        ) {
          throw error;
        }

        await delay(client.environment.relayerPollFrequencyMs);
      }
    }

    invariant(false, 'Expected collateral return submit retry loop to return');
  }.call(null);
}

export type ExecutePlanError =
  | RateLimitError
  | RequestRejectedError
  | TransportError
  | UnexpectedResponseError
  | UserInputError
  | CancelledSigningError
  | SigningError;
export const ExecutePlanError = makeErrorGuard(
  CancelledSigningError,
  RateLimitError,
  RequestRejectedError,
  SigningError,
  TransportError,
  UnexpectedResponseError,
  UserInputError,
);
/** @deprecated Use {@link ExecutePlanError}. */
export type ExecuteCollateralReturnPlanError = ExecutePlanError;
/** @deprecated Use {@link ExecutePlanError}. */
export const ExecuteCollateralReturnPlanError = ExecutePlanError;

/**
 * Executes a collateral return, directional collateral return or directional
 * split plan for the authenticated account.
 *
 * @remarks
 * This is a low-level function. Most SDK consumers should prefer the client instance API.
 *
 * @throws {@link ExecutePlanError}
 * Thrown on failure.
 */
export function executePlan(
  client: BaseSecureClient,
  request: ExecutePlanRequest,
): Promise<TransactionHandle> {
  return prepareCollateralReturnExecution(client, request).then(
    completeWith(client.signer),
  );
}

/**
 * Executes a collateral return plan for the authenticated account.
 *
 * @deprecated Use {@link executePlan}, which accepts the same request.
 *
 * @throws {@link ExecutePlanError}
 * Thrown on failure.
 */
export function executeCollateralReturnPlan(
  client: BaseSecureClient,
  request: ExecutePlanRequest,
): Promise<TransactionHandle> {
  return executePlan(client, request);
}

function assertCollateralReturnAccount(client: BaseSecureClient): void {
  invariant(
    client.account.walletType === WalletType.DEPOSIT_WALLET ||
      client.account.walletType === WalletType.GNOSIS_SAFE ||
      client.account.walletType === WalletType.POLY_PROXY,
    'Collateral return supports Deposit Wallet, Safe Wallet, and Proxy Wallet accounts',
  );
}

type CollateralReturnEnvelope =
  | RelayerDepositWalletExecuteRequest
  | RelayerLegacyExecuteRequest;

function buildCollateralReturnEnvelope(
  client: BaseSecureClient,
  calls: NonEmptyArray<TransactionCall>,
  directional: boolean,
): AsyncGenerator<
  GaslessWorkflowRequest,
  CollateralReturnEnvelope,
  EvmAddress | EvmSignature | TransactionHandle
> {
  switch (client.account.walletType) {
    case WalletType.GNOSIS_SAFE: {
      if (!directional) {
        return buildSafeWalletExecuteRequest(
          client,
          calls,
          COLLATERAL_RETURN_METADATA,
        );
      }
      const multisend = client.environment.contracts.safeMultisendCallOnly;
      invariant(
        multisend !== undefined,
        'Directional plans for Safe Wallet accounts require a Safe MultiSendCallOnly address in the environment configuration.',
      );
      return buildSafeWalletExecuteRequest(
        client,
        calls,
        COLLATERAL_RETURN_METADATA,
        multisend,
      );
    }
    case WalletType.POLY_PROXY:
      return buildProxyWalletExecuteRequest(
        client,
        calls,
        COLLATERAL_RETURN_METADATA,
      );
    default:
      return buildDepositWalletExecuteRequest(
        client,
        calls,
        COLLATERAL_RETURN_METADATA,
      );
  }
}

async function submitCollateralReturnPlan(
  client: BaseSecureClient,
  planHash: HexString,
  scope: CollateralReturnScope | undefined,
  envelope: CollateralReturnEnvelope,
): Promise<TransactionHandle> {
  // Combo plans stay on the collateral return route.
  const path =
    scope === undefined
      ? '/v1/collateral-return/submit'
      : '/v1/positions/plan/submit';
  const response = await client.combos.post(path, {
    json: {
      envelope,
      plan_hash: planHash,
      ...(scope === undefined ? {} : { scope }),
    },
    // A replayed submit could relay the same envelope twice.
    retry: false,
    timeout: COLLATERAL_RETURN_REQUEST_TIMEOUT_MS,
    schema: RelayerExecuteResponseSchema,
  });

  return new GaslessTransactionHandle(client, response);
}
