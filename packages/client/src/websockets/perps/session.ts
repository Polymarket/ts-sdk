import { EvmAddressSchema } from '@polymarket/bindings';
import type { PerpsPositionSnapshots } from '@polymarket/bindings/perps';
import {
  accountPublicationEvents,
  type PerpsAccountConfig,
  type PerpsAccountFill,
  type PerpsAccountStats,
  type PerpsAutoCancelStatus,
  type PerpsBalance,
  type PerpsBuilderApproval,
  type PerpsBuilderEarning,
  type PerpsBuilderEarningsSummary,
  PerpsBuilderStatusSchema,
  type PerpsCancelOrderResult,
  type PerpsChase,
  type PerpsChaseAccepted,
  type PerpsCredentials,
  type PerpsDeposit,
  type PerpsEquityPoint,
  type PerpsFundingPeriodPayment,
  type PerpsInternalTransfer,
  type PerpsNotificationEntry,
  type PerpsOrder,
  type PerpsPnlPoint,
  type PerpsPortfolio,
  type PerpsPostOrderAck,
  type PerpsTwap,
  type PerpsTwapAccepted,
  type PerpsUpdateLeverageBatchResult,
  type PerpsUpdateLeverageResult,
  type PerpsWithdrawal,
} from '@polymarket/bindings/perps';
import {
  PerpsInstrumentScalesSchema,
  PerpsNotificationsResyncFrameSchema,
  PerpsNotificationUpdateEventSchema,
  type PerpsSessionEvent,
} from '@polymarket/bindings/subscriptions';
import type { EvmAddress } from '@polymarket/types';
import { type Pushable, pushable } from 'it-pushable';
import {
  type ApprovePerpsBuilderFeeError,
  type ApprovePerpsBuilderFeeRequest,
  ApprovePerpsBuilderFeeRequestSchema,
  type PerpsBuilderFeeApprover,
} from '../../actions/perps/builders';
import {
  fetchOwnPerpsPositionSnapshots,
  type PerpsPositionSnapshotSelection,
} from '../../actions/perps/position-snapshots';
import {
  makeErrorGuard,
  OperationAbortedError,
  PerpsCancelRetryError,
  PerpsPartialProtectionError,
  RateLimitError,
  RequestRejectedError,
  SigningError,
  TimeoutError,
  TransportError,
  UnexpectedResponseError,
  UserInputError,
} from '../../errors';
import { parseUserInput } from '../../input';
import type { Paginated } from '../../pagination';
import type { Fetch } from '../../request-options';
import type { ServiceClient } from '../../ServiceClient';
import type { Signer } from '../../types';
import { PerpsAccountFeed } from './account-feed';
import {
  type FetchPerpsAccountConfigRequest,
  type FetchPerpsOpenOrdersRequest,
  type FetchPerpsOrdersRequest,
  fetchPerpsAccountConfig,
  fetchPerpsBalances,
  fetchPerpsOpenOrders,
  fetchPerpsOrders,
  fetchPerpsPortfolio,
  fetchPerpsStats,
  fetchPerpsUnreadNotificationsCount,
  type ListPerpsDepositsRequest,
  type ListPerpsEquityHistoryRequest,
  type ListPerpsFillsRequest,
  type ListPerpsFundingPaymentsRequest,
  type ListPerpsInternalTransfersRequest,
  type ListPerpsNotificationsRequest,
  type ListPerpsPnlHistoryRequest,
  type ListPerpsWithdrawalsRequest,
  listPerpsDeposits,
  listPerpsEquityHistory,
  listPerpsFills,
  listPerpsFundingPayments,
  listPerpsInternalTransfers,
  listPerpsNotifications,
  listPerpsPnlHistory,
  listPerpsWithdrawals,
  type MarkPerpsNotificationsReadRequest,
  markPerpsNotificationsRead,
} from './actions/account';
import {
  minPerpsBuilderFeeRate,
  type PerpsBuilderTermsInput,
  PerpsBuilderTermsInputSchema,
} from './actions/builder-terms';
import {
  type FetchPerpsBuilderApprovalsRequest,
  type FetchPerpsBuilderEarningsSummaryRequest,
  fetchPerpsBuilderApprovals,
  fetchPerpsBuilderEarningsSummary,
  type ListPerpsBuilderEarningsRequest,
  listPerpsBuilderEarnings,
} from './actions/builders';
import {
  type CancelPerpsChaseRequest,
  type CreatePerpsChaseRequest,
  fetchPerpsChases,
} from './actions/chases';
import {
  type ArmPerpsAutoCancelRequest,
  type CancelAllPerpsOrdersRequest,
  type CancelPerpsOrderRequest,
  type CancelPerpsOrdersRequest,
  cancelPerpsOrder,
  type DisarmPerpsAutoCancelRequest,
  type PlacePerpsOrderRequest,
  type PlacePerpsOrderRequestWithOptions,
  type PlacePerpsOrderResult,
  type PlacePerpsOrderWithTpSlRequest,
  type PlacePerpsOrderWithTpSlResult,
  type PlacePerpsPositionTpSlRequest,
  type PlacePerpsPositionTpSlResult,
  type PostPerpsOrdersRequest,
  type UpdatePerpsLeverageRequest,
  type UpdatePerpsLeveragesRequest,
  type UpdatePerpsMarginRequest,
  updatePerpsLeverage,
  updatePerpsLeverages,
  updatePerpsMargin,
} from './actions/trading';
import type {
  CancelPerpsTwapRequest,
  CreatePerpsTwapRequest,
  PausePerpsTwapRequest,
  ResumePerpsTwapRequest,
} from './actions/twaps';
import { MarketMakerOrderEntry } from './market-maker-order-entry';
import type { OrderEntryOptions, PerpsOrderEntry } from './order-entry';
import {
  armRetailLease,
  createRetailApi,
  disarmRetailLease,
  readRetailLease,
} from './retail-api';
import type { RetailCredential } from './retail-credentials';
import { RetailOrderEntry } from './retail-order-entry';
import { fetchRetailTwaps } from './retail-strategies';

/** @experimental This API may change in a breaking way in any release, including patch releases. */
export type {
  PerpsAutoCancelStatus,
  PerpsCancelOrderResult,
  PerpsPostOrderAck,
  PerpsUpdateLeverageBatchResult,
  PerpsUpdateLeverageRejection,
  PerpsUpdateLeverageResult,
} from '@polymarket/bindings/perps';
/** @experimental This API may change in a breaking way in any release, including patch releases. */
export type {
  PerpsBuilderFillUpdateEvent,
  PerpsSessionEvent,
} from '@polymarket/bindings/subscriptions';
export type {
  FetchPerpsAccountConfigRequest,
  FetchPerpsOpenOrdersRequest,
  FetchPerpsOrdersRequest,
  ListPerpsDepositsRequest,
  ListPerpsEquityHistoryRequest,
  ListPerpsFillsRequest,
  ListPerpsFundingPaymentsRequest,
  ListPerpsInternalTransfersRequest,
  ListPerpsNotificationsRequest,
  ListPerpsPnlHistoryRequest,
  ListPerpsWithdrawalsRequest,
  MarkPerpsNotificationsReadRequest,
} from './actions/account';
/** @experimental This API may change in a breaking way in any release, including patch releases. */
export type { PerpsBuilderTermsInput } from './actions/builder-terms';
/** @experimental This API may change in a breaking way in any release, including patch releases. */
export type {
  FetchPerpsBuilderApprovalsRequest,
  FetchPerpsBuilderEarningsSummaryRequest,
  ListPerpsBuilderEarningsRequest,
} from './actions/builders';
/** @experimental This API may change in a breaking way in any release, including patch releases. */
export {
  FetchPerpsBuilderApprovalsError,
  FetchPerpsBuilderEarningsSummaryError,
  ListPerpsBuilderEarningsError,
} from './actions/builders';
/** @experimental This API may change in a breaking way in any release, including patch releases. */
export type {
  ArmPerpsAutoCancelRequest,
  CancelAllPerpsOrdersRequest,
  CancelPerpsOrderRequest,
  CancelPerpsOrdersRequest,
  DisarmPerpsAutoCancelRequest,
  PerpsCancelOptions,
  PerpsCancelRetryOptions,
  PerpsOrderRequest,
  PerpsPlacedTpSlOrder,
  PerpsPlacedTpSlOrders,
  PerpsPlaceFokOrderRequest,
  PerpsPlaceGtcOrderRequest,
  PerpsPlaceGtdOrderRequest,
  PerpsPlaceIocOrderRequest,
  PerpsPositionTpSlTrigger,
  PerpsPositionTrailingStop,
  PerpsTpSlTrigger,
  PerpsTrailingStop,
  PlacePerpsOrderRequest,
  PlacePerpsOrderResult,
  PlacePerpsOrderWithTpSlRequest,
  PlacePerpsOrderWithTpSlResult,
  PlacePerpsPositionTpSlRequest,
  PlacePerpsPositionTpSlResult,
  PostPerpsOrdersRequest,
  UpdatePerpsLeverageRequest,
  UpdatePerpsLeveragesRequest,
  UpdatePerpsMarginRequest,
} from './actions/trading';
/** @experimental This API may change in a breaking way in any release, including patch releases. */
export {
  ArmPerpsAutoCancelError,
  UpdatePerpsLeverageError,
  UpdatePerpsLeveragesError,
  UpdatePerpsMarginError,
} from './actions/trading';
/** @experimental This API may change in a breaking way in any release, including patch releases. */
export type { ApprovePerpsBuilderFeeError };

/**
 * @experimental This API may change in a breaking way in any release, including patch releases.
 */
export type PerpsSessionOptions = {
  /** @internal Gateway authorization supplied by the parent client. */
  marketMaker?: MarketMakerOptions;
  /** @internal Owner approval operation supplied by the parent client. */
  approveBuilderFee?: PerpsBuilderFeeApprover;
  /** Builder selector whose saved approval is restored, or previously resolved terms. */
  builderAttribution?: string | PerpsBuilderTermsInput;
  credential: RetailCredential;
  owner: EvmAddress;
  /** Fetch implementation for session HTTP requests. */
  fetch?: Fetch;
  headers?: Record<string, string>;
  /**
   * Include this authenticated account's builder receipts in the session iterator.
   * Subscription is best effort and retried on reconnect; failure does not block the session.
   */
  includeBuilderFills?: boolean;
  onClose: (session: PerpsSession) => void;
  restUrl: string;
  accountWs: string;
  orderWs: string;
};

/**
 * @experimental This API may change in a breaking way in any release, including patch releases.
 */
export type PerpsSessionLifecycleError =
  | SigningError
  | RateLimitError
  | RequestRejectedError
  | TransportError
  | UnexpectedResponseError
  | UserInputError;

/** @experimental This API may change in a breaking way in any release, including patch releases. */
export type RevokePerpsBuilderFeeError =
  | RateLimitError
  | RequestRejectedError
  | SigningError
  | TransportError
  | UnexpectedResponseError
  | UserInputError;

/** @experimental This API may change in a breaking way in any release, including patch releases. */
export const RevokePerpsBuilderFeeError = makeErrorGuard(
  RateLimitError,
  RequestRejectedError,
  SigningError,
  TransportError,
  UnexpectedResponseError,
  UserInputError,
);

/**
 * @experimental This API may change in a breaking way in any release, including patch releases.
 */
export type PerpsSessionAccountError =
  | RateLimitError
  | RequestRejectedError
  | TransportError
  | UnexpectedResponseError
  | UserInputError;

/**
 * @experimental This API may change in a breaking way in any release, including patch releases.
 */
export type PerpsSessionTradingError =
  | OperationAbortedError
  | PerpsCancelRetryError
  | PerpsPartialProtectionError
  | RateLimitError
  | RequestRejectedError
  | SigningError
  | TimeoutError
  | TransportError
  | UnexpectedResponseError
  | UserInputError;

/** @experimental This API may change in a breaking way in any release, including patch releases. */
export const PerpsSessionTradingError = makeErrorGuard(
  OperationAbortedError,
  PerpsCancelRetryError,
  PerpsPartialProtectionError,
  RateLimitError,
  RequestRejectedError,
  SigningError,
  TimeoutError,
  TransportError,
  UnexpectedResponseError,
  UserInputError,
);

/** @experimental This API may change in a breaking way in any release, including patch releases. */
export type MarketMakerOptions = {
  signer: Signer;
  cancelOnDisconnect: boolean;
};

/** @experimental This API may change in a breaking way in any release, including patch releases. */
export class PerpsSession implements AsyncIterable<PerpsSessionEvent> {
  /** @experimental This API may change in a breaking way in any release, including patch releases. */
  get credentials(): PerpsCredentials {
    return this.#credential.credentials;
  }
  readonly #credential: RetailCredential;
  readonly #provisioned: boolean;
  readonly #approveBuilderFee: PerpsBuilderFeeApprover | undefined;
  readonly #api: ServiceClient;
  readonly #owner: EvmAddress;
  readonly #onClose: (session: PerpsSession) => void;
  readonly #account: PerpsAccountFeed;
  readonly #entry: PerpsOrderEntry;
  readonly #queue: Pushable<PerpsSessionEvent> = pushable({ objectMode: true });
  #builderAddress: string | undefined;
  #builderAttribution: PerpsBuilderTermsInput | undefined;
  #builderConsentChange: Promise<unknown> = Promise.resolve();
  #closing: Promise<void> | undefined;

  /**
   * @experimental This API may change in a breaking way in any release, including patch releases.
   */
  constructor(options: PerpsSessionOptions) {
    this.#approveBuilderFee = options.approveBuilderFee;
    this.#builderAttribution =
      options.builderAttribution === undefined ||
      typeof options.builderAttribution === 'string'
        ? undefined
        : Object.freeze(
            parseUserInput(
              options.builderAttribution,
              PerpsBuilderTermsInputSchema,
            ),
          );
    this.#builderAddress =
      typeof options.builderAttribution === 'string'
        ? parseUserInput(options.builderAttribution, EvmAddressSchema)
        : this.#builderAttribution?.builderAddress;
    this.#api = createRetailApi({
      root: options.restUrl,
      fetch: options.fetch,
      headers: options.headers,
      credential: options.credential,
    });
    this.#credential = options.credential;
    this.#provisioned = !!options.marketMaker;
    this.#owner = options.owner;
    this.#onClose = options.onClose;
    const entryOptions: OrderEntryOptions = {
      url: options.orderWs,
      headers: options.headers,
      api: this.#api,
      fetchPortfolio: () => this.fetchPortfolio(),
      resolveInstrument: (id) => this.#resolveInstrument(id),
      getBuilderAttribution: () => this.#builderAttribution,
    };
    this.#entry = options.marketMaker
      ? new MarketMakerOrderEntry(entryOptions, {
          ...options.marketMaker,
          credential: options.credential,
          onTerminal: (error) => {
            this.#closing ??= this.#shutdown(error);
          },
        })
      : new RetailOrderEntry({
          ...entryOptions,
          writeProof: options.credential.writeProof.bind(options.credential),
        });
    const publish = (event: PerpsSessionEvent) => {
      if (this.closed) return;
      this.#entry.publish(event);
      this.#queue.push(event);
    };
    this.#account = new PerpsAccountFeed({
      url: options.accountWs,
      headers: options.headers,
      accountId: this.credentials.accountId,
      accountProof: options.credential.accountProof.bind(options.credential),
      includeBuilderFills: options.includeBuilderFills,
      onBuilderFills: publish,
      onPublication: (frame) => {
        for (const event of accountPublicationEvents(frame)) publish(event);
      },
      onNotification: (facts) => {
        const result = PerpsNotificationUpdateEventSchema.safeParse(facts);
        if (result.success) publish(result.data);
        else {
          const resync = PerpsNotificationsResyncFrameSchema.safeParse(facts);
          if (resync.success) publish(resync.data);
        }
      },
      onResync: () => publish({ type: 'resync', reason: 'sequence_gap' }),
      onDisconnect: () => publish({ type: 'resync', reason: 'reconnect' }),
      onTerminal: (error) => {
        this.#closing ??= this.#shutdown(error);
      },
    });
  }

  /**
   * Most recently resolved builder terms. Resolved when opening the session or granting approval.
   * Undefined when the effective fee is zero or no builder is selected.
   * @experimental This API may change in a breaking way in any release, including patch releases.
   */
  get builderAttribution(): PerpsBuilderTermsInput | undefined {
    return this.#builderAttribution;
  }

  /**
   * @experimental This API may change in a breaking way in any release, including patch releases.
   */
  get closed(): boolean {
    return this.#closing !== undefined;
  }

  /**
   * Connects and authenticates the session WebSocket.
   *
   * @throws {@link PerpsSessionLifecycleError}
   * Thrown on failure.
   *
   * @experimental This API may change in a breaking way in any release, including patch releases.
   */
  async connect(): Promise<void> {
    if (
      this.#builderAddress !== undefined &&
      this.#builderAttribution === undefined
    ) {
      const status = await this.#api.getWorkflow('/v1/info/builder', {
        schema: PerpsBuilderStatusSchema,
        params: new URLSearchParams({ address: this.#builderAddress }),
      });
      if (!status.registered || !status.enabled || !status.admissionEnabled) {
        throw new UserInputError(
          'Builder attribution is not active for this builder address.',
        );
      }
      const approvals = await this.fetchBuilderApprovals({
        builder: this.#builderAddress,
      });
      const approval = approvals.find(
        (entry) =>
          entry.builder.toLowerCase() === this.#builderAddress?.toLowerCase(),
      );
      const feeRate = minPerpsBuilderFeeRate(
        status.maxFeeRate,
        approval?.maxFeeRate ?? '0',
      );
      this.#builderAttribution = /[1-9]/.test(feeRate)
        ? Object.freeze({ builderAddress: this.#builderAddress, feeRate })
        : undefined;
    }
    try {
      await Promise.all([this.#account.connect(), this.#entry.connect()]);
    } catch (error) {
      await this.close();
      throw error;
    }
  }

  /**
   * Closes the session and releases pending requests.
   *
   * @throws {@link PerpsSessionLifecycleError}
   * Thrown on failure.
   *
   * @experimental This API may change in a breaking way in any release, including patch releases.
   */
  async close(): Promise<void> {
    if (this.#closing === undefined) {
      this.#closing = this.#shutdown();
    }
    await this.#closing;
  }

  /**
   * Iterates authenticated Perps account events emitted by this session.
   * With `includeBuilderFills`, also emits receipts earned by this authenticated
   * account as a builder. A terminal account disconnect closes the session
   * and ends iteration with the connection error. After resync, reconcile receipts with
   * `listBuilderEarnings` and deduplicate by `earningId`.
   *
   * @example
   * ```ts
   * for await (const event of session) {
   *   if (event.type === 'order') {
   *     console.log(event.payload.id);
   *   }
   * }
   * ```
   *
   * @experimental This API may change in a breaking way in any release, including patch releases.
   */
  [Symbol.asyncIterator](): AsyncIterator<PerpsSessionEvent> {
    return this.#queue[Symbol.asyncIterator]();
  }

  /**
   * Approves and adopts builder fees with the parent client's owner signer.
   * Requires an explicit maximum fee. The builder address defaults to the selected builder.
   * Approval is needed once and remains valid until revoked or replaced.
   * The SDK increments the saved approval version automatically. Only a
   * confirmed approval refreshes the builder cap and stores the lower of that
   * cap and the approved maximum for future orders. If the cap read fails,
   * consent may already be committed; local terms stay unchanged and the error propagates.
   * A zero effective fee disables attribution while retaining the selected builder.
   *
   * @example
   * ```ts
   * await session.approveBuilderFee({ maxFeeRate: '0.0005' });
   * ```
   * @throws {@link ApprovePerpsBuilderFeeError} Thrown on failure.
   * @experimental This API may change in a breaking way in any release, including patch releases.
   */
  async approveBuilderFee(
    request: ApprovePerpsBuilderFeeRequest,
  ): Promise<PerpsBuilderApproval> {
    const approvalRequest = parseUserInput(
      request,
      ApprovePerpsBuilderFeeRequestSchema,
    );
    return this.#changeBuilderConsent(() => ({
      ...approvalRequest,
      builderAddress:
        approvalRequest.builderAddress === undefined
          ? this.#builderAddress
          : approvalRequest.builderAddress,
    }));
  }

  /**
   * Revokes builder consent with the parent client's owner signer.
   * The address defaults to the session's active builder. Confirmation clears
   * that builder from future orders; accepted orders retain their saved terms.
   * Revocation remains available when the builder is inactive.
   *
   * @example
   * ```ts
   * await session.revokeBuilderFee();
   * ```
   * @throws {@link RevokePerpsBuilderFeeError} Thrown on failure.
   * @experimental This API may change in a breaking way in any release, including patch releases.
   */
  async revokeBuilderFee(
    builderAddress?: string,
  ): Promise<PerpsBuilderApproval> {
    return this.#changeBuilderConsent(() => {
      const builder = builderAddress ?? this.#builderAddress;
      if (builder === undefined) {
        throw new UserInputError(
          'A builder address is required when the session has no active builder attribution.',
        );
      }
      return { builderAddress: builder, maxFeeRate: '0' };
    });
  }

  #changeBuilderConsent(
    request: () => ApprovePerpsBuilderFeeRequest,
  ): Promise<PerpsBuilderApproval> {
    const change = this.#builderConsentChange
      .catch(() => undefined)
      .then(async () => {
        if (this.closed) throw new TransportError('Perps session closed.');
        if (this.#approveBuilderFee === undefined) {
          throw new UserInputError(
            'Builder approval requires a session opened with a secure client.',
          );
        }
        const approval = await this.#approveBuilderFee(this, request());
        if (/^0+(?:\.0+)?$/.test(approval.maxFeeRate)) {
          if (
            this.#builderAddress?.toLowerCase() ===
            approval.builder.toLowerCase()
          ) {
            this.#builderAttribution = undefined;
            this.#builderAddress = undefined;
          }
        } else {
          const status = await this.#api.getWorkflow('/v1/info/builder', {
            schema: PerpsBuilderStatusSchema,
            params: new URLSearchParams({ address: approval.builder }),
          });
          this.#builderAddress = approval.builder;
          const feeRate = minPerpsBuilderFeeRate(
            status.maxFeeRate,
            approval.maxFeeRate,
          );
          this.#builderAttribution = /[1-9]/.test(feeRate)
            ? Object.freeze({ builderAddress: approval.builder, feeRate })
            : undefined;
        }
        return approval;
      });
    this.#builderConsentChange = change;
    return change;
  }

  /**
   * Fetches this trader's builder grants, including revoked grants.
   * @throws {@link FetchPerpsBuilderApprovalsError} Thrown on failure.
   * @experimental This API may change in a breaking way in any release, including patch releases.
   */
  async fetchBuilderApprovals(
    request?: FetchPerpsBuilderApprovalsRequest,
  ): Promise<PerpsBuilderApproval[]> {
    return await fetchPerpsBuilderApprovals(this.#api, request);
  }

  /**
   * Lists fee receipts earned by this authenticated account as a builder.
   * To reconcile with totals, call `fetchBuilderEarningsSummary` first and pass
   * its `snapshot` here; the snapshot pins the window and indexed sequence cutoff.
   * Continuations keep the original window and cutoff.
   * The configured order builder does not change whose earnings are read.
   * @throws {@link ListPerpsBuilderEarningsError} Thrown on failure.
   * @experimental This API may change in a breaking way in any release, including patch releases.
   */
  listBuilderEarnings(
    request?: ListPerpsBuilderEarningsRequest,
  ): Paginated<PerpsBuilderEarning[]> {
    return listPerpsBuilderEarnings(this.#api, request);
  }

  /**
   * Fetches this builder account's earnings totals at a reporting cutoff.
   * Pass the returned `snapshot` to `listBuilderEarnings` to page the matching history.
   * Active approval count reflects current grants, independently of the cutoff.
   * @throws {@link FetchPerpsBuilderEarningsSummaryError} Thrown on failure.
   * @experimental This API may change in a breaking way in any release, including patch releases.
   */
  async fetchBuilderEarningsSummary(
    request?: FetchPerpsBuilderEarningsSummaryRequest,
  ): Promise<PerpsBuilderEarningsSummary> {
    return await fetchPerpsBuilderEarningsSummary(this.#api, request);
  }

  /**
   * Fetches current Perps balances for the authenticated account.
   *
   * @throws {@link PerpsSessionAccountError}
   * Thrown on failure.
   *
   * @experimental This API may change in a breaking way in any release, including patch releases.
   */
  async fetchBalances(): Promise<PerpsBalance[]> {
    return await fetchPerpsBalances(this.#api);
  }

  /**
   * Fetches the current Perps portfolio for the authenticated account.
   *
   * @throws {@link PerpsSessionAccountError}
   * Thrown on failure.
   *
   * @experimental This API may change in a breaking way in any release, including patch releases.
   */
  async fetchPortfolio(): Promise<PerpsPortfolio> {
    return await fetchPerpsPortfolio(this.#api);
  }

  /** Fetches snapshots for this session's authenticated account. Owner-only
   * leverage and PnL percentage remain null when historical values are unavailable.
   * This direct batch read does not paginate or retry item statuses.
   * @throws {@link FetchPerpsPositionSnapshotsError} Thrown on failure.
   * @experimental This API may change in a breaking way in any release, including patch releases.
   */
  async fetchPositionSnapshots(
    request: PerpsPositionSnapshotSelection,
  ): Promise<PerpsPositionSnapshots> {
    return fetchOwnPerpsPositionSnapshots(this.#api, this.#owner, request);
  }

  /**
   * Fetches account-level Perps statistics for the authenticated account.
   *
   * @throws {@link PerpsSessionAccountError}
   * Thrown on failure.
   *
   * @experimental This API may change in a breaking way in any release, including patch releases.
   */
  async fetchStats(): Promise<PerpsAccountStats> {
    return await fetchPerpsStats(this.#api);
  }

  /**
   * Fetches Perps account configuration, optionally filtered by instrument.
   *
   * @throws {@link PerpsSessionAccountError}
   * Thrown on failure.
   *
   * @experimental This API may change in a breaking way in any release, including patch releases.
   */
  async fetchAccountConfig(
    request?: FetchPerpsAccountConfigRequest,
  ): Promise<PerpsAccountConfig[]> {
    return await fetchPerpsAccountConfig(this.#api, request);
  }

  /**
   * Fetches the auto-cancel status for the authenticated account, including
   * the armed deadline, today's trigger count, the daily trigger limit, and
   * when the daily counter resets.
   *
   * @throws {@link PerpsSessionAccountError}
   * Thrown on failure.
   *
   * @experimental This API may change in a breaking way in any release, including patch releases.
   */
  async fetchAutoCancelStatus(): Promise<PerpsAutoCancelStatus> {
    return readRetailLease(this.#api);
  }

  /**
   * Fetches currently open Perps orders, optionally filtered by instrument.
   *
   * @throws {@link PerpsSessionAccountError}
   * Thrown on failure.
   *
   * @experimental This API may change in a breaking way in any release, including patch releases.
   */
  async fetchOpenOrders(
    request?: FetchPerpsOpenOrdersRequest,
  ): Promise<PerpsOrder[]> {
    return await fetchPerpsOpenOrders(this.#api, request);
  }

  /**
   * Fetches Perps orders for the authenticated account.
   *
   * @throws {@link PerpsSessionAccountError}
   * Thrown on failure.
   *
   * @experimental This API may change in a breaking way in any release, including patch releases.
   */
  async fetchOrders(request?: FetchPerpsOrdersRequest): Promise<PerpsOrder[]> {
    return await fetchPerpsOrders(this.#api, request);
  }

  /**
   * Lists Perps fills for the authenticated account, optionally by instrument.
   *
   * @remarks
   * Fills are returned newest first by default; set `sort` to change the
   * time direction. Page cursors are opaque values forwarded to the API.
   * An `instrumentId` filter is retained on every page, including when resuming
   * from a cursor. Fill `adl` marks auto-deleveraging; optional
   * `liquidationDetails.mark` is separate from the accounting fill price.
   *
   * @throws {@link PerpsSessionAccountError}
   * Thrown on failure.
   *
   * @experimental This API may change in a breaking way in any release, including patch releases.
   */
  listFills(
    request: ListPerpsFillsRequest = {},
  ): Paginated<PerpsAccountFill[]> {
    return listPerpsFills(this.#api, request);
  }

  /**
   * Lists applied funding payments by inclusive period ID. The period rate is returned as `periodRate`.
   *
   * @throws {@link PerpsSessionAccountError}
   * Thrown on failure.
   *
   * @experimental This API may change in a breaking way in any release, including patch releases.
   */
  listFundingPayments(
    request: ListPerpsFundingPaymentsRequest = {},
  ): Paginated<PerpsFundingPeriodPayment[]> {
    return listPerpsFundingPayments(this.#api, request);
  }

  /**
   * Lists Perps deposits with SDK-owned pagination.
   *
   * @throws {@link PerpsSessionAccountError}
   * Thrown on failure.
   *
   * @experimental This API may change in a breaking way in any release, including patch releases.
   */
  listDeposits(
    request: ListPerpsDepositsRequest = {},
  ): Paginated<PerpsDeposit[]> {
    return listPerpsDeposits(this.#api, request);
  }

  /**
   * Lists settled Perps internal transfers with SDK-owned pagination.
   *
   * @throws {@link PerpsSessionAccountError}
   * Thrown on failure.
   *
   * @experimental This API may change in a breaking way in any release, including patch releases.
   */
  listInternalTransfers(
    request: ListPerpsInternalTransfersRequest = {},
  ): Paginated<PerpsInternalTransfer[]> {
    return listPerpsInternalTransfers(this.#api, request);
  }

  /**
   * Lists Perps withdrawals with SDK-owned pagination.
   *
   * @throws {@link PerpsSessionAccountError}
   * Thrown on failure.
   *
   * @experimental This API may change in a breaking way in any release, including patch releases.
   */
  listWithdrawals(
    request: ListPerpsWithdrawalsRequest = {},
  ): Paginated<PerpsWithdrawal[]> {
    return listPerpsWithdrawals(this.#api, request);
  }

  /**
   * Lists Perps equity history with SDK-owned pagination.
   *
   * @throws {@link PerpsSessionAccountError}
   * Thrown on failure.
   *
   * @experimental This API may change in a breaking way in any release, including patch releases.
   */
  listEquityHistory(
    request: ListPerpsEquityHistoryRequest,
  ): Paginated<PerpsEquityPoint[]> {
    return listPerpsEquityHistory(this.#api, request);
  }

  /**
   * Lists Perps PnL history with SDK-owned pagination.
   *
   * @throws {@link PerpsSessionAccountError}
   * Thrown on failure.
   *
   * @experimental This API may change in a breaking way in any release, including patch releases.
   */
  listPnlHistory(
    request: ListPerpsPnlHistoryRequest,
  ): Paginated<PerpsPnlPoint[]> {
    return listPerpsPnlHistory(this.#api, request);
  }

  /**
   * Lists Perps notifications, newest first, with SDK-owned pagination.
   *
   * @remarks
   * After a `resync` session event, pass `sinceSeq` to backfill missed
   * notifications: anchor it at the `sequence` of the last notification event
   * processed before the gap and deduplicate merged results by notification
   * id. Follow-up pages keep the same `sinceSeq` bound automatically.
   *
   * Notifications with types unknown to this SDK version are omitted from
   * page items, so newly introduced notification kinds never fail the read.
   *
   * @example
   * ```ts
   * const page = await session.listNotifications().firstPage();
   * console.log(page.items.length);
   * ```
   *
   * @throws {@link PerpsSessionAccountError}
   * Thrown on failure.
   *
   * @experimental This API may change in a breaking way in any release, including patch releases.
   */
  listNotifications(
    request: ListPerpsNotificationsRequest = {},
  ): Paginated<PerpsNotificationEntry[]> {
    return listPerpsNotifications(this.#api, request);
  }

  /**
   * Fetches the account's count of unread Perps notifications.
   *
   * @example
   * ```ts
   * const unread = await session.fetchUnreadNotificationsCount();
   * ```
   *
   * @throws {@link PerpsSessionAccountError}
   * Thrown on failure.
   *
   * @experimental This API may change in a breaking way in any release, including patch releases.
   */
  async fetchUnreadNotificationsCount(): Promise<number> {
    return await fetchPerpsUnreadNotificationsCount(this.#api);
  }

  /**
   * Marks Perps notifications read, either by id or up to a notification.
   *
   * @remarks
   * Read state is account-scoped: only the authenticated account's
   * notifications can be marked read.
   *
   * @example
   * ```ts
   * await session.markNotificationsRead({ ids: [notification.id] });
   * ```
   *
   * @example
   * ```ts
   * await session.markNotificationsRead({
   *   upTo: { id: entry.notification.id, timestamp: entry.timestamp },
   * });
   * ```
   *
   * @throws {@link PerpsSessionAccountError}
   * Thrown on failure.
   *
   * @experimental This API may change in a breaking way in any release, including patch releases.
   */
  async markNotificationsRead(
    request: MarkPerpsNotificationsReadRequest,
  ): Promise<void> {
    await markPerpsNotificationsRead(this.#api, request);
  }

  /**
   * Places one Perps order and resolves with the first matching orders update.
   * If the account feed is disconnected, placement fails before submission.
   * If confirmation times out after submission, reconcile the order before retrying.
   * GTD orders require a limit price and gtdExpiry in Unix milliseconds.
   * The order expiry is separate from the expiresAt command deadline.
   *
   * @example
   * ```ts
   * const { order } = await session.placeOrder({
   *   instrumentId: 1,
   *   price: '100',
   *   quantity: '1',
   *   side: OrderSide.BUY,
   *   timeInForce: PerpsTimeInForce.GTC,
   * });
   * ```
   *
   * @example
   * ```ts
   * const { order, tpSl } = await session.placeOrder({
   *   instrumentId: 1,
   *   price: '100',
   *   quantity: '1',
   *   side: OrderSide.BUY,
   *   stopLoss: { triggerPrice: '90' },
   *   timeInForce: PerpsTimeInForce.GTC,
   * });
   * ```
   *
   * @throws {@link PerpsSessionTradingError}
   * Thrown on failure.
   *
   * @experimental This API may change in a breaking way in any release, including patch releases.
   */
  async placeOrder(
    request: PlacePerpsOrderWithTpSlRequest,
  ): Promise<PlacePerpsOrderWithTpSlResult>;
  /**
   * @experimental This API may change in a breaking way in any release, including patch releases.
   */
  async placeOrder(
    request: PlacePerpsOrderRequest,
  ): Promise<PlacePerpsOrderResult>;
  /**
   * @experimental This API may change in a breaking way in any release, including patch releases.
   */
  async placeOrder(
    request: PlacePerpsOrderRequestWithOptions,
  ): Promise<PlacePerpsOrderResult | PlacePerpsOrderWithTpSlResult> {
    if (!this.#account.ready || this.closed)
      throw new TransportError(
        'Perps account feed is unavailable. Order was not sent.',
      );
    return await this.#entry.placeOrder(request);
  }

  /**
   * Posts one or more Perps orders and returns queue-entry acknowledgements.
   * Reconcile orders with status `unknown` before resubmitting them.
   *
   * @remarks
   * This is a low-level method. Most SDK consumers should prefer `placeOrder`.
   *
   * @throws {@link PerpsSessionTradingError}
   * Thrown on failure.
   *
   * @experimental This API may change in a breaking way in any release, including patch releases.
   */
  async postOrders(
    request: PostPerpsOrdersRequest,
  ): Promise<PerpsPostOrderAck[]> {
    return await this.#entry.postOrders(request);
  }

  /**
   * Places take-profit and/or stop-loss protection for the current position.
   *
   * @remarks
   * The exit side is inferred from the current position for the requested
   * instrument. Each trigger may specify a positive `quantity` for a partial
   * close; omission closes the full position at trigger time. A partial fill
   * leaves the other trigger armed while a same-side position remains.
   * If only one leg is placed, {@link PerpsPartialProtectionError} identifies
   * the accepted order and rejected leg. Reconcile before retrying.
   *
   * @example
   * ```ts
   * const { tpSl } = await session.placePositionTpSl({
   *   instrumentId: 1,
   *   stopLoss: { triggerPrice: '90' },
   * });
   * ```
   *
   * @throws {@link PerpsSessionAccountError}
   * Thrown when the current position cannot be read.
   *
   * @throws {@link PerpsSessionTradingError}
   * Thrown when the TP/SL command fails.
   *
   * @experimental This API may change in a breaking way in any release, including patch releases.
   */
  async placePositionTpSl(
    request: PlacePerpsPositionTpSlRequest,
  ): Promise<PlacePerpsPositionTpSlResult> {
    return await this.#entry.placePositionTpSl(request);
  }

  /**
   * Cancels one Perps order and returns the cancel result.
   * An `unknown` outcome requires reconciliation before retrying.
   *
   * @remarks
   * The SDK retries only `order_in_flight` rejections with bounded exponential
   * backoff and jitter. Pass `retry: false` to make one attempt. If the retry
   * budget is exhausted, the final `order_in_flight` result is returned. A
   * rejection of the cancellation request throws; an order-specific rejection
   * is returned in the result.
   * If a later attempt fails, {@link PerpsCancelRetryError} retains the last
   * received result and the failure as `cause`. Its `pendingIndexes` contains
   * `0`; that result describes the earlier attempt, not the failed retry.
   * A lost response may hide a completed cancellation, so reconcile the order
   * before submitting another cancellation.
   *
   * @throws {@link PerpsSessionTradingError}
   * Thrown on failure.
   *
   * @experimental This API may change in a breaking way in any release, including patch releases.
   */
  async cancelOrder(
    request: CancelPerpsOrderRequest,
  ): Promise<PerpsCancelOrderResult> {
    return await cancelPerpsOrder(this.#entry, request);
  }

  /**
   * Cancels one or more Perps orders and returns one result per requested order.
   * The SDK never retries `unknown` results. Check those orders before retrying.
   *
   * @remarks
   * The SDK retries only orders rejected with `order_in_flight`; terminal
   * results are retained while transient orders are retried as a smaller batch.
   * Pass `retry: false` to make one attempt. Exhausted transient results retain
   * their final `order_in_flight` rejection. A rejection of the whole
   * cancellation request throws; order-specific rejections remain in their
   * result positions.
   * If a later attempt fails, {@link PerpsCancelRetryError} retains the last
   * received `results` in the original request order and the failure as `cause`.
   * Its `pendingIndexes` identifies the original request positions included in
   * that failed attempt. Those entries are historical rejections, not outcomes
   * of the failed retry; other entries retain their confirmed outcomes. A lost
   * response may hide completed cancellations, so reconcile the pending orders
   * before submitting another cancellation.
   *
   * @throws {@link PerpsSessionTradingError}
   * Thrown on failure.
   *
   * @experimental This API may change in a breaking way in any release, including patch releases.
   */
  async cancelOrders(
    request: CancelPerpsOrdersRequest,
  ): Promise<PerpsCancelOrderResult[]> {
    return await this.#entry.cancelOrders(request);
  }

  /**
   * Cancels all open Perps orders for the authenticated account.
   *
   * @remarks
   * Omit `instrumentId` to cancel open orders across all instruments. The
   * endpoint returns once the cancel-all request is accepted; individual orders
   * can still race with fills or other cancels.
   *
   * @throws {@link PerpsSessionTradingError}
   * Thrown on failure.
   *
   * @experimental This API may change in a breaking way in any release, including patch releases.
   */
  async cancelAllOrders(request?: CancelAllPerpsOrdersRequest): Promise<void> {
    await this.#entry.cancelAllOrders(request);
  }

  /**
   * Arms the auto-cancel switch that cancels all open Perps orders for the
   * authenticated account at `cancelAt`. Provisioned accounts can instead
   * call `armAutoCancel({ ttlMs: 10_000 })` to start or refresh a ten-second lease.
   *
   * @remarks
   * The switch is one-shot: once it fires and open orders are cancelled, the
   * schedule clears itself and orders placed afterwards are unprotected.
   * Re-arm periodically to keep protection active. Arming again replaces the
   * previous schedule, and `cancelAt` must be at least five seconds in the
   * future. Accounts may only trigger auto-cancel a limited number of times
   * per UTC day; use {@link PerpsSession.fetchAutoCancelStatus} to inspect the
   * limit, today's trigger count, and when the counter resets.
   *
   * @example
   * ```ts
   * // Keep a 60-second dead man's switch alive by re-arming every 20 seconds.
   * await session.armAutoCancel({ cancelAt: Date.now() + 60_000 });
   * const rearm = setInterval(() => {
   *   // A missed re-arm is fail-safe: the previously armed switch still fires.
   *   session.armAutoCancel({ cancelAt: Date.now() + 60_000 }).catch(() => {});
   * }, 20_000);
   *
   * // On graceful shutdown, stop re-arming and disarm the schedule.
   * clearInterval(rearm);
   * await session.disarmAutoCancel();
   * ```
   *
   * @throws {@link ArmPerpsAutoCancelError}
   * Thrown on failure, including `AutoCancelDailyLimitError` when the daily
   * trigger limit has been reached.
   *
   * @experimental This API may change in a breaking way in any release, including patch releases.
   */
  async armAutoCancel(request: ArmPerpsAutoCancelRequest): Promise<void> {
    await armRetailLease(this.#api, request, this.#provisioned);
  }

  /**
   * Disarms the auto-cancel schedule for the authenticated account without
   * triggering it.
   *
   * @remarks
   * Disarming is always allowed, even when the daily trigger limit has been
   * reached.
   *
   * @throws {@link PerpsSessionTradingError}
   * Thrown on failure.
   *
   * @experimental This API may change in a breaking way in any release, including patch releases.
   */
  async disarmAutoCancel(
    request?: DisarmPerpsAutoCancelRequest,
  ): Promise<void> {
    await disarmRetailLease(this.#api, request);
  }

  /**
   * Updates Perps leverage and margin mode for an instrument.
   *
   * @example
   * ```ts
   * await session.updateLeverage({
   *   crossMargin: true,
   *   instrumentId: 1,
   *   leverage: 2,
   * });
   * ```
   *
   * @throws {@link UpdatePerpsLeverageError}
   * Thrown on failure.
   *
   * @experimental This API may change in a breaking way in any release, including patch releases.
   */
  async updateLeverage(
    request: UpdatePerpsLeverageRequest,
  ): Promise<PerpsUpdateLeverageResult> {
    return await updatePerpsLeverage(this.#entry, request);
  }

  /**
   * Updates Perps leverage and margin mode for one or more instruments.
   *
   * @remarks
   * The batch must contain one to 100 unique instruments. Updates are
   * processed sequentially and are not atomic. Results preserve request
   * order. Check instruments with status `unknown` before retrying.
   * Per-instrument rejections, including `internal_error`, are returned
   * as data; `internal_error` may represent an unknown application outcome for
   * that instrument. A whole-request `internal_error` also has an unknown
   * application outcome; reconcile account state before retrying the batch.
   *
   * @example
   * ```ts
   * const results = await session.updateLeverages({
   *   updates: [
   *     { crossMargin: false, instrumentId: 1, leverage: 5 },
   *     { crossMargin: true, instrumentId: 2, leverage: 10 },
   *   ],
   * });
   * ```
   *
   * @throws {@link UpdatePerpsLeveragesError}
   * Thrown when the complete request is rejected, cannot be sent, or returns inconsistent results.
   *
   * @experimental This API may change in a breaking way in any release, including patch releases.
   */
  async updateLeverages(
    request: UpdatePerpsLeveragesRequest,
  ): Promise<PerpsUpdateLeverageBatchResult[]> {
    return await updatePerpsLeverages(this.#entry, request);
  }

  /**
   * Adjusts isolated margin for an instrument position.
   *
   * @remarks
   * A positive amount adds isolated margin. A negative amount removes it.
   *
   * @example
   * ```ts
   * await session.updateMargin({
   *   instrumentId: 1,
   *   amount: '100.25',
   * });
   * ```
   *
   * @throws {@link UpdatePerpsMarginError}
   * Thrown on failure.
   *
   * @experimental This API may change in a breaking way in any release, including patch releases.
   */
  async updateMargin(request: UpdatePerpsMarginRequest): Promise<void> {
    await updatePerpsMargin(this.#entry, request);
  }

  /** Create a chase using this session. Reconcile uncertain submissions before trying again.
   * @throws {@link CreatePerpsChaseError} Thrown on failure.
   * @experimental This API may change in a breaking way in any release, including patch releases.
   */
  async createChase(
    request: CreatePerpsChaseRequest,
  ): Promise<PerpsChaseAccepted> {
    return await this.#entry.createChase(request);
  }
  /** End a chase and cancel its resting child; completed fills remain.
   * @throws {@link CancelPerpsChaseError} Thrown on failure.
   * @experimental This API may change in a breaking way in any release, including patch releases.
   */
  async cancelChase(request: CancelPerpsChaseRequest): Promise<void> {
    return await this.#entry.cancelChase(request);
  }
  /** Fetch all running chases without pagination. Ended chases are absent.
   * @throws {@link FetchPerpsChasesError} Thrown on failure.
   * @experimental This API may change in a breaking way in any release, including patch releases.
   */
  async fetchChases(): Promise<PerpsChase[]> {
    return await fetchPerpsChases(this.#api);
  }

  /** Create a TWAP using this session's credentials.
   * @throws {@link CreatePerpsTwapError} Thrown on failure.
   * @experimental This API may change in a breaking way in any release, including patch releases.
   */
  async createTwap(
    request: CreatePerpsTwapRequest,
  ): Promise<PerpsTwapAccepted> {
    return await this.#entry.createTwap(request);
  }

  /** Pause a TWAP using this session's credentials.
   * @throws {@link PausePerpsTwapError} Thrown on failure.
   * @experimental This API may change in a breaking way in any release, including patch releases.
   */
  async pauseTwap(request: PausePerpsTwapRequest): Promise<void> {
    return await this.#entry.controlTwap(request, 'pause');
  }

  /** Resume a TWAP using this session's credentials.
   * @throws {@link ResumePerpsTwapError} Thrown on failure.
   * @experimental This API may change in a breaking way in any release, including patch releases.
   */
  async resumeTwap(request: ResumePerpsTwapRequest): Promise<void> {
    return await this.#entry.controlTwap(request, 'resume');
  }

  /** Cancel a TWAP using this session's credentials.
   * @throws {@link CancelPerpsTwapError} Thrown on failure.
   * @experimental This API may change in a breaking way in any release, including patch releases.
   */
  async cancelTwap(request: CancelPerpsTwapRequest): Promise<void> {
    return await this.#entry.controlTwap(request, 'cancel');
  }

  /** Fetch all active TWAPs. Ended runs are absent; no pagination.
   * @throws {@link FetchPerpsTwapsError} Thrown on failure.
   * @experimental This API may change in a breaking way in any release, including patch releases.
   */
  async fetchTwaps(): Promise<PerpsTwap[]> {
    return await fetchRetailTwaps(this.#api, (id) =>
      this.#resolveInstrument(id),
    );
  }
  async #resolveInstrument(id: number) {
    const instruments = await this.#api.get('/v1/info/instruments', {
      schema: PerpsInstrumentScalesSchema,
      params: new URLSearchParams({ instrument_id: String(id) }),
    });
    const instrument = instruments.find((item) => item.instrumentId === id);
    if (!instrument)
      throw new UnexpectedResponseError('Unknown Perps instrument.');
    return instrument;
  }
  async #shutdown(error?: Error): Promise<void> {
    this.#queue.end(error);
    try {
      await Promise.all([this.#entry.close(), this.#account.close()]);
    } finally {
      this.#onClose(this);
    }
  }
}

/** @experimental This API may change in a breaking way in any release, including patch releases. */
export {
  CancelPerpsChaseError,
  type CancelPerpsChaseRequest,
  CreatePerpsChaseError,
  type CreatePerpsChaseRequest,
  FetchPerpsChasesError,
} from './actions/chases';

/** @experimental This API may change in a breaking way in any release, including patch releases. */
export {
  CancelPerpsTwapError,
  type CancelPerpsTwapRequest,
  CreatePerpsTwapError,
  type CreatePerpsTwapRequest,
  FetchPerpsTwapsError,
  PausePerpsTwapError,
  type PausePerpsTwapRequest,
  ResumePerpsTwapError,
  type ResumePerpsTwapRequest,
} from './actions/twaps';
