import { type PositionId, toPositionId } from '@polymarket/bindings';
import { WalletType } from '@polymarket/bindings/gamma';
import type { EvmAddress, EvmSignature } from '@polymarket/types';
import { z } from 'zod';
import {
  decodeErc20BalanceOfResult,
  decodeErc1155BalanceOfBatchResult,
  erc20BalanceOfCall,
  erc1155BalanceOfBatchCall,
  routerMergeDirectionalCall,
  routerSplitDirectionalCall,
} from '../abis';
import type { BaseSecureClient } from '../clients';
import {
  CancelledSigningError,
  makeErrorGuard,
  RateLimitError,
  RequestRejectedError,
  SigningError,
  TransportError,
  UnexpectedResponseError,
  UserInputError,
} from '../errors';
import { parseUserInput } from '../input';
import {
  type DecodedDirectionalPositionId,
  decodeDirectionalPositionId,
  deriveBucketYesPositionId,
  isDirectionalPositionId,
} from '../protocol';
import {
  expectTransactionHandle,
  type SignerTransactionRequest,
  type TransactionHandle,
} from '../types';
import { SignerType } from '../wallet';
import {
  completeWith,
  type SendMergePositionsTransactionRequest,
  type SendSplitPositionTransactionRequest,
  signerTransactionRequest,
} from '../workflow';
import {
  GaslessTransactionMetadataSchema,
  type GaslessWorkflowRequest,
  prepareGaslessTransaction,
} from './gasless';

const UINT256_MAX = (1n << 256n) - 1n;

const DirectionalPositionIdSchema = z
  .string()
  .regex(/^(?:0|[1-9][0-9]{0,77})$/)
  .refine(isDirectionalPositionId, 'Expected a directional position ID')
  .transform(toPositionId);

const PairAmountSchema = z.bigint().positive().max(UINT256_MAX);

const SplitDirectionalRequestSchema = z
  .object({
    abovePositionId: DirectionalPositionIdSchema,
    belowPositionId: DirectionalPositionIdSchema,
    amount: PairAmountSchema,
    metadata: GaslessTransactionMetadataSchema.optional(),
  })
  .transform(resolveThresholdPair);

const MergeDirectionalRequestSchema = z
  .object({
    abovePositionId: DirectionalPositionIdSchema,
    belowPositionId: DirectionalPositionIdSchema,
    amount: z.union([PairAmountSchema, z.literal('max')]).default('max'),
    metadata: GaslessTransactionMetadataSchema.optional(),
  })
  .transform(resolveThresholdPair);

type ThresholdPairIds = {
  abovePositionId: PositionId;
  belowPositionId: PositionId;
};

function resolveThresholdPair<TParams extends ThresholdPairIds>(
  params: TParams,
  ctx: z.RefinementCtx,
) {
  const above = expectThreshold(params.abovePositionId, 0);
  const below = expectThreshold(params.belowPositionId, 1);
  if (above === undefined) {
    ctx.addIssue({
      code: 'custom',
      path: ['abovePositionId'],
      message: 'Expected an ABOVE threshold position',
    });
  }
  if (below === undefined) {
    ctx.addIssue({
      code: 'custom',
      path: ['belowPositionId'],
      message: 'Expected a BELOW threshold position',
    });
  }
  if (above === undefined || below === undefined) return z.NEVER;
  if (above.eventId !== below.eventId || above.line >= below.line) {
    ctx.addIssue({
      code: 'custom',
      path: ['belowPositionId'],
      message:
        'Expected BELOW on a higher line than ABOVE in the same directional event',
    });
    return z.NEVER;
  }

  return {
    ...params,
    eventId: above.eventId,
    lowLine: above.line,
    highLine: below.line,
  };
}

type ThresholdPosition = DecodedDirectionalPositionId & { line: number };

function expectThreshold(
  positionId: PositionId,
  outcomeIndex: 0 | 1,
): ThresholdPosition | undefined {
  const position = decodeDirectionalPositionId(positionId);
  return position.line !== undefined && position.outcomeIndex === outcomeIndex
    ? { ...position, line: position.line }
    : undefined;
}

type SplitDirectionalWorkflowRequest =
  | GaslessWorkflowRequest
  | SendSplitPositionTransactionRequest;

type SplitDirectionalWorkflow = AsyncGenerator<
  SplitDirectionalWorkflowRequest,
  TransactionHandle,
  EvmAddress | EvmSignature | TransactionHandle
>;

/** Parameters for splitting into a directional threshold pair. */
export type SplitDirectionalRequest = {
  /** ABOVE position at the lower threshold line. */
  abovePositionId: string;
  /** BELOW position at a higher threshold line of the same event. */
  belowPositionId: string;
  /**
   * Pairs to split, in six-decimal base units. Each pair spends one pUSD
   * base unit and one YES base unit of every bucket between the two lines.
   */
  amount: bigint;
  /** Optional transaction metadata. */
  metadata?: string;
};

async function prepareSplitDirectional(
  client: BaseSecureClient,
  request: SplitDirectionalRequest,
): Promise<SplitDirectionalWorkflow> {
  const params = parseUserInput(request, SplitDirectionalRequestSchema);
  assertSplitSigner(client);
  const bucketIds: PositionId[] = [];
  for (let index = params.lowLine; index < params.highLine; index += 1) {
    bucketIds.push(deriveBucketYesPositionId(params.eventId, index));
  }
  const [collateral, bucketBalances] = await Promise.all([
    client.rpc
      .ethCall(
        erc20BalanceOfCall(
          client.environment.contracts.collateralToken,
          client.account.wallet,
        ),
      )
      .then(decodeErc20BalanceOfResult),
    readPositionBalances(client, bucketIds),
  ]);
  const amount = resolveDirectionalAmount(
    [
      { asset: 'pUSD', balance: collateral },
      ...bucketBalances.map((balance, offset) => ({
        asset: `bucket ${params.lowLine + offset} YES`,
        balance,
      })),
    ],
    params.amount,
  );
  const call = routerSplitDirectionalCall(
    client.environment.contracts.protocolV2Router,
    params.eventId,
    params.lowLine,
    params.highLine,
    amount,
  );

  return async function* (): SplitDirectionalWorkflow {
    if (client.account.walletType === WalletType.EOA) {
      return expectTransactionHandle(
        yield sendSplitDirectionalTransaction(
          signerTransactionRequest(client.environment.chainId, call),
        ),
      );
    }
    return yield* await prepareGaslessTransaction(client, {
      calls: [call],
      metadata:
        params.metadata ??
        `Split ${amount} directional pairs between lines ${params.lowLine} and ${params.highLine} of event ${params.eventId}`,
    });
  }.call(null);
}

export type SplitDirectionalError =
  | CancelledSigningError
  | RateLimitError
  | RequestRejectedError
  | SigningError
  | TransportError
  | UnexpectedResponseError
  | UserInputError;
export const SplitDirectionalError = makeErrorGuard(
  CancelledSigningError,
  RateLimitError,
  RequestRejectedError,
  SigningError,
  TransportError,
  UnexpectedResponseError,
  UserInputError,
);

/**
 * Splits pUSD and the YES positions of every bucket between two threshold
 * lines into ABOVE at the lower line and BELOW at the higher line.
 *
 * @remarks
 * This is a low-level function. Most SDK consumers should prefer the client instance API.
 *
 * @throws {@link SplitDirectionalError}
 * Thrown on failure.
 */
export function splitDirectional(
  client: BaseSecureClient,
  request: SplitDirectionalRequest,
): Promise<TransactionHandle> {
  return prepareSplitDirectional(client, request).then(
    completeWith(client.signer),
  );
}

type MergeDirectionalWorkflowRequest =
  | GaslessWorkflowRequest
  | SendMergePositionsTransactionRequest;

type MergeDirectionalWorkflow = AsyncGenerator<
  MergeDirectionalWorkflowRequest,
  TransactionHandle,
  EvmAddress | EvmSignature | TransactionHandle
>;

/** Parameters for merging a directional threshold pair. */
export type MergeDirectionalRequest = {
  /** ABOVE position at the lower threshold line. */
  abovePositionId: string;
  /** BELOW position at a higher threshold line of the same event. */
  belowPositionId: string;
  /**
   * Pairs to merge, in six-decimal base units. Defaults to `'max'`: the
   * smaller of the two threshold balances.
   */
  amount?: bigint | 'max';
  /** Optional transaction metadata. */
  metadata?: string;
};

async function prepareMergeDirectional(
  client: BaseSecureClient,
  request: MergeDirectionalRequest,
): Promise<MergeDirectionalWorkflow> {
  const params = parseUserInput(request, MergeDirectionalRequestSchema);
  const [aboveBalance = 0n, belowBalance = 0n] = await readPositionBalances(
    client,
    [params.abovePositionId, params.belowPositionId],
  );
  const amount = resolveDirectionalAmount(
    [
      { asset: 'ABOVE position', balance: aboveBalance },
      { asset: 'BELOW position', balance: belowBalance },
    ],
    params.amount,
  );
  const call = routerMergeDirectionalCall(
    client.environment.contracts.protocolV2Router,
    params.eventId,
    params.lowLine,
    params.highLine,
    amount,
  );

  return async function* (): MergeDirectionalWorkflow {
    if (client.account.walletType === WalletType.EOA) {
      return expectTransactionHandle(
        yield sendMergeDirectionalTransaction(
          signerTransactionRequest(client.environment.chainId, call),
        ),
      );
    }
    return yield* await prepareGaslessTransaction(client, {
      calls: [call],
      metadata:
        params.metadata ??
        `Merge ${amount} directional pairs between lines ${params.lowLine} and ${params.highLine} of event ${params.eventId}`,
    });
  }.call(null);
}

export type MergeDirectionalError =
  | CancelledSigningError
  | RateLimitError
  | RequestRejectedError
  | SigningError
  | TransportError
  | UnexpectedResponseError
  | UserInputError;
export const MergeDirectionalError = makeErrorGuard(
  CancelledSigningError,
  RateLimitError,
  RequestRejectedError,
  SigningError,
  TransportError,
  UnexpectedResponseError,
  UserInputError,
);

/**
 * Merges ABOVE at the lower line and BELOW at the higher line into pUSD and
 * the YES positions of every bucket between them.
 *
 * @remarks
 * This is a low-level function. Most SDK consumers should prefer the client instance API.
 *
 * @throws {@link MergeDirectionalError}
 * Thrown on failure.
 */
export function mergeDirectional(
  client: BaseSecureClient,
  request: MergeDirectionalRequest,
): Promise<TransactionHandle> {
  return prepareMergeDirectional(client, request).then(
    completeWith(client.signer),
  );
}

/**
 * Rejects session keys, which cannot spend the pUSD every split consumes.
 * @internal
 */
export function assertSplitSigner(client: BaseSecureClient): void {
  if (client.account.signerType === SignerType.SESSION_KEY) {
    throw new UserInputError('Directional splits require an owner signer.');
  }
}

// Bounds each eth_call for events with many buckets.
const BALANCE_BATCH_SIZE = 200;

async function readPositionBalances(
  client: BaseSecureClient,
  positionIds: readonly PositionId[],
): Promise<bigint[]> {
  const balances: bigint[] = [];
  for (let start = 0; start < positionIds.length; start += BALANCE_BATCH_SIZE) {
    const chunk = positionIds.slice(start, start + BALANCE_BATCH_SIZE);
    const chunkBalances = decodeErc1155BalanceOfBatchResult(
      await client.rpc.ethCall(
        erc1155BalanceOfBatchCall(
          client.environment.contracts.positionManager,
          client.account.wallet,
          chunk,
        ),
      ),
    );
    if (chunkBalances.length !== chunk.length) {
      throw new UnexpectedResponseError('Expected one balance per position');
    }
    balances.push(...chunkBalances);
  }
  return balances;
}

type AssetBalance = { asset: string; balance: bigint };

function resolveDirectionalAmount(
  assets: readonly AssetBalance[],
  requestedAmount: bigint | 'max',
): bigint {
  const limiting = assets.reduce((min, asset) =>
    asset.balance < min.balance ? asset : min,
  );

  if (limiting.balance === 0n) {
    throw new UserInputError(`You have no ${limiting.asset} balance`);
  }

  if (requestedAmount === 'max') {
    return limiting.balance;
  }

  if (requestedAmount > limiting.balance) {
    throw new UserInputError(
      `Requested amount ${requestedAmount} exceeds the available ${limiting.asset} balance ${limiting.balance}`,
    );
  }

  return requestedAmount;
}

function sendSplitDirectionalTransaction(
  request: SignerTransactionRequest,
): SendSplitPositionTransactionRequest {
  return { kind: 'sendSplitPositionTransaction', request };
}

function sendMergeDirectionalTransaction(
  request: SignerTransactionRequest,
): SendMergePositionsTransactionRequest {
  return { kind: 'sendMergePositionsTransaction', request };
}
