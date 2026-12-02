import type { EvmAddress } from '@polymarket/bindings';
import {
  type CollateralReturnPlanResponse,
  CollateralReturnPlanResponseSchema,
  CollateralReturnPlanSchema,
  type DirectionalCollateralReturnPlanResponse,
  DirectionalCollateralReturnPlanResponseSchema,
  DirectionalCollateralReturnPlanSchema,
  type DirectionalCollateralReturnScope,
} from '@polymarket/bindings/combos';
import { WalletType } from '@polymarket/bindings/gamma';
import { DirectionalEventIdSchema } from '@polymarket/bindings/protocol';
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
import type { RequestOptions } from '../request-options';
import type { TransactionCall, TransactionHandle } from '../types';
import { SignerType } from '../wallet';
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

export {
  CollateralReturnKnownOperationKind,
  type CollateralReturnOperation,
  type CollateralReturnOperationKind,
  type CollateralReturnPlanResponse,
  type CollateralReturnPositionAmount,
  type CollateralReturnPositionSummary,
  type CollateralReturnRouterCall,
  type DirectionalCollateralReturnOperation,
  type DirectionalCollateralReturnPlanResponse,
  type DirectionalCollateralReturnScope,
} from '@polymarket/bindings/combos';

// Planning and submit re-validation both recompute wallet state server-side
// and can take well beyond the transport's standard timeout.
const COLLATERAL_RETURN_REQUEST_TIMEOUT_MS = 2 * 60_000;

const PlanCombosCollateralReturnRequestSchema = z.strictObject({
  scope: z.literal('combos').optional(),
});

const PlanSplitScopeSchema = z.literal('directional_split');

const PlanSplitRequestSchema = z.strictObject({
  scope: PlanSplitScopeSchema.default('directional_split'),
  maxPusdInput: z
    .string()
    .max(85)
    .regex(/^[0-9]+(?:\.[0-9]{1,6})?$/, { abort: true })
    .refine((value) => {
      const [whole = '', fraction = ''] = value.split('.');
      const baseUnits = BigInt(whole + fraction.padEnd(6, '0'));
      return baseUnits > 0n && baseUnits < 2n ** 256n;
    }, 'Expected a positive pUSD amount within the uint256 range'),
  eventId: DirectionalEventIdSchema.optional(),
});

const PlanDirectionalCollateralReturnRequestSchema = z.discriminatedUnion(
  'scope',
  [
    z.strictObject({ scope: z.literal('directional') }),
    PlanSplitRequestSchema.extend({ scope: PlanSplitScopeSchema }),
  ],
);

const PlanCollateralReturnRequestSchema = z.union([
  PlanCombosCollateralReturnRequestSchema,
  PlanDirectionalCollateralReturnRequestSchema,
]);

export type PlanCombosCollateralReturnRequest = z.input<
  typeof PlanCombosCollateralReturnRequestSchema
>;
export type PlanDirectionalCollateralReturnRequest = z.input<
  typeof PlanDirectionalCollateralReturnRequestSchema
>;
export type PlanCollateralReturnRequest =
  | PlanCombosCollateralReturnRequest
  | PlanDirectionalCollateralReturnRequest;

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
 * Plans collateral return or directional splits for the authenticated wallet.
 *
 * @remarks
 * This is a low-level function. Most SDK consumers should prefer the client instance API.
 * @throws {@link PlanCollateralReturnError} Thrown on failure.
 */
export function planCollateralReturn(
  client: BaseSecureClient,
  request?: PlanCombosCollateralReturnRequest,
  options?: RequestOptions,
): Promise<CollateralReturnPlanResponse>;
export function planCollateralReturn(
  client: BaseSecureClient,
  request: PlanDirectionalCollateralReturnRequest,
  options?: RequestOptions,
): Promise<DirectionalCollateralReturnPlanResponse>;
export function planCollateralReturn(
  client: BaseSecureClient,
  request: PlanCollateralReturnRequest | undefined,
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
  const params = parseUserInput(request, PlanCollateralReturnRequestSchema);
  assertCollateralReturnAccount(client);
  const wallet = client.account.wallet;
  const controls = {
    ...options,
    timeout: options?.timeout ?? COLLATERAL_RETURN_REQUEST_TIMEOUT_MS,
  };

  if (params.scope === undefined || params.scope === 'combos') {
    return client.combos.postRead('/v1/collateral-return/plan', {
      ...controls,
      json: {
        wallet,
        ...(params.scope === undefined ? {} : { scope: params.scope }),
      },
      schema: CollateralReturnPlanResponseSchema,
    });
  }

  return client.combos.postRead('/v1/collateral-return/plan', {
    ...controls,
    json: {
      wallet,
      scope: params.scope,
      ...(params.scope === 'directional_split'
        ? {
            max_pusd_input: params.maxPusdInput,
            ...(params.eventId === undefined
              ? {}
              : { event_id: `${params.eventId}000000` }),
          }
        : {}),
    },
    schema: DirectionalCollateralReturnPlanResponseSchema.refine(
      (plan) => plan.scope === params.scope,
      'Expected a plan matching the requested scope',
    ),
  });
}

export type PlanSplitRequest = z.input<typeof PlanSplitRequestSchema>;

export type DirectionalSplitPlanResponse =
  DirectionalCollateralReturnPlanResponse & {
    scope: z.output<typeof PlanSplitScopeSchema>;
  };

export type PlanSplitError =
  | RateLimitError
  | RequestAbortedError
  | RequestRejectedError
  | TransportError
  | UnexpectedResponseError
  | UserInputError;
export const PlanSplitError = PlanCollateralReturnError;

/**
 * Plans directional splits for the authenticated wallet up to a pUSD budget.
 *
 * @remarks
 * This is a low-level function. Most SDK consumers should prefer the client instance API.
 * @throws {@link PlanSplitError} Thrown on failure.
 */
export async function planSplit(
  client: BaseSecureClient,
  request: PlanSplitRequest,
  options?: RequestOptions,
): Promise<DirectionalSplitPlanResponse> {
  const { scope } = parseUserInput(
    { scope: request?.scope },
    PlanSplitRequestSchema.pick({ scope: true }),
  );
  const plan = await planCollateralReturn(
    client,
    { ...request, scope },
    options,
  );
  return { ...plan, scope };
}

const ExecuteCollateralReturnPlanRequestSchema = z.object({
  plan: z.union([
    DirectionalCollateralReturnPlanSchema,
    CollateralReturnPlanSchema.transform(({ routerCall, ...plan }) => ({
      ...plan,
      routerCalls: [routerCall],
    })),
  ]),
});

export type ExecuteCollateralReturnPlanRequest = {
  plan:
    | z.output<typeof CollateralReturnPlanSchema>
    | z.output<typeof DirectionalCollateralReturnPlanSchema>;
};

export type CollateralReturnExecutionWorkflow = AsyncGenerator<
  GaslessWorkflowRequest,
  TransactionHandle,
  EvmAddress | EvmSignature | TransactionHandle
>;

const COLLATERAL_RETURN_SUBMIT_RETRY_ATTEMPTS = 10;
const COLLATERAL_RETURN_METADATA = 'Collateral return';
// Leave headroom for RelayHub overhead within the simulation gas ceiling.
const DIRECTIONAL_PROXY_MAX_GAS_LIMIT = 9_600_000n;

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
 * The workflow signs and submits the exact ordered calls carried by the plan.
 *
 * @remarks
 * This is a low-level function. Most SDK consumers should prefer the client instance API.
 *
 * @throws {@link PrepareCollateralReturnExecutionError}
 * Thrown on failure.
 */
export async function prepareCollateralReturnExecution(
  client: BaseSecureClient,
  request: ExecuteCollateralReturnPlanRequest,
): Promise<CollateralReturnExecutionWorkflow> {
  const { plan } = parseUserInput(
    request,
    ExecuteCollateralReturnPlanRequestSchema,
  );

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

  const { scope, routerCalls } = plan;
  const directional = scope === 'directional' || scope === 'directional_split';
  const [first, ...rest] = routerCalls;
  if (first === undefined) {
    throw new UserInputError(
      'The collateral return plan has no calls to execute.',
    );
  }

  if (
    directional &&
    routerCalls.some(
      (call) =>
        !isSameEvmAddress(
          call.to,
          client.environment.contracts.protocolV2Router,
        ),
    )
  ) {
    throw new UserInputError(
      'Every directional plan call must target the configured Router.',
    );
  }
  if (
    scope === 'directional_split' &&
    client.account.signerType === SignerType.SESSION_KEY
  ) {
    throw new UserInputError(
      'Directional split plans require an owner signer.',
    );
  }

  const calls: NonEmptyArray<TransactionCall> = [
    { ...first, value: 0n },
    ...rest.map((call) => ({ ...call, value: 0n })),
  ];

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
          directional,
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

export type ExecuteCollateralReturnPlanError =
  | RateLimitError
  | RequestRejectedError
  | TransportError
  | UnexpectedResponseError
  | UserInputError
  | CancelledSigningError
  | SigningError;
export const ExecuteCollateralReturnPlanError = makeErrorGuard(
  CancelledSigningError,
  RateLimitError,
  RequestRejectedError,
  SigningError,
  TransportError,
  UnexpectedResponseError,
  UserInputError,
);

/**
 * Executes a collateral return plan for the authenticated account.
 *
 * @remarks
 * This is a low-level function. Most SDK consumers should prefer the client instance API.
 *
 * @throws {@link ExecuteCollateralReturnPlanError}
 * Thrown on failure.
 */
export function executeCollateralReturnPlan(
  client: BaseSecureClient,
  request: ExecuteCollateralReturnPlanRequest,
): Promise<TransactionHandle> {
  return prepareCollateralReturnExecution(client, request).then(
    completeWith(client.signer),
  );
}

const ExecuteSplitPlanRequestSchema = z.object({
  plan: DirectionalCollateralReturnPlanSchema.extend({
    scope: PlanSplitScopeSchema,
  }),
});

export type ExecuteSplitPlanRequest = z.output<
  typeof ExecuteSplitPlanRequestSchema
>;

export type ExecuteSplitPlanError =
  | RateLimitError
  | RequestRejectedError
  | TransportError
  | UnexpectedResponseError
  | UserInputError
  | CancelledSigningError
  | SigningError;
export const ExecuteSplitPlanError = ExecuteCollateralReturnPlanError;

/**
 * Executes a directional split plan for the authenticated wallet.
 *
 * @remarks
 * This is a low-level function. Most SDK consumers should prefer the client instance API.
 * @throws {@link ExecuteSplitPlanError} Thrown on failure.
 */
export async function executeSplitPlan(
  client: BaseSecureClient,
  request: ExecuteSplitPlanRequest,
): Promise<TransactionHandle> {
  return executeCollateralReturnPlan(
    client,
    parseUserInput(request, ExecuteSplitPlanRequestSchema),
  );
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
      const multisend = client.environment.contracts.safeMultisendCallOnly;
      if (directional && calls.length > 1 && multisend === undefined) {
        throw new UserInputError(
          'This environment has no Safe MultiSendCallOnly address configured.',
        );
      }
      return buildSafeWalletExecuteRequest(
        client,
        calls,
        COLLATERAL_RETURN_METADATA,
        directional ? multisend : undefined,
      );
    }
    case WalletType.POLY_PROXY:
      return buildProxyWalletExecuteRequest(
        client,
        calls,
        COLLATERAL_RETURN_METADATA,
        directional ? DIRECTIONAL_PROXY_MAX_GAS_LIMIT : undefined,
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
  scope: DirectionalCollateralReturnScope | 'combos' | undefined,
  envelope: CollateralReturnEnvelope,
): Promise<TransactionHandle> {
  const response = await client.combos.post('/v1/collateral-return/submit', {
    json: {
      envelope,
      plan_hash: planHash,
      ...(scope === undefined ? {} : { scope }),
    },
    retry: false,
    timeout: COLLATERAL_RETURN_REQUEST_TIMEOUT_MS,
    schema: RelayerExecuteResponseSchema,
  });

  return new GaslessTransactionHandle(client, response);
}
