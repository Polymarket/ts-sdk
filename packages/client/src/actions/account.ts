import {
  EvmAddressSchema,
  PaginationCursorSchema,
  toPaginationCursor,
} from '@polymarket/bindings';
import {
  type AssetType,
  AssetTypeSchema,
  type BalanceAllowanceResponse,
  BalanceAllowanceResponseSchema,
  type ClobTrade,
  ClobTradesPageSchema,
  ClosedOnlyModeSchema,
  END_CURSOR,
  FetchOrderResponseSchema,
  type NotificationsResponse,
  NotificationsResponseSchema,
  type OpenOrder,
  OpenOrdersPageSchema,
  OrderScoringResponseSchema,
  type OrdersScoringResponse,
  OrdersScoringResponseSchema,
  type RewardsPercentages,
  RewardsPercentagesSchema,
  type TotalUserEarning,
  TotalUserEarningsResponseSchema,
  type UserEarning,
  UserEarningsPageSchema,
  type UserRewardsEarning,
  UserRewardsEarningsPageSchema,
  type WalletOpenOrder,
  WalletOpenOrdersPageSchema,
} from '@polymarket/bindings/clob';
import { WalletType } from '@polymarket/bindings/gamma';
import { z } from 'zod';
import type { BaseSecureClient } from '../clients';
import {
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
import { PageSizeSchema, type Paginated, paginate } from '../pagination';
import { parseRequestOptions, type RequestOptions } from '../request-options';
import { toSignatureType } from '../wallet';
import { optionalExchangeAssetRequestSchema } from './exchange-asset';
import { snakeCase, toSearchParams } from './params';

export type FetchClosedOnlyModeError =
  | RequestAbortedError
  | RateLimitError
  | RequestRejectedError
  | SigningError
  | TransportError
  | UnexpectedResponseError
  | UserInputError;
export const FetchClosedOnlyModeError = makeErrorGuard(
  RequestAbortedError,
  RateLimitError,
  RequestRejectedError,
  SigningError,
  TransportError,
  UnexpectedResponseError,
  UserInputError,
);

/**
 * Fetches whether the account is restricted to closed-only trading.
 *
 * @remarks
 * This is a low-level function. Most SDK consumers should prefer the client instance API.
 *
 * @throws {@link FetchClosedOnlyModeError}
 *
 * @example
 * ```ts
 * const closedOnly = await fetchClosedOnlyMode(client);
 * ```
 */
export async function fetchClosedOnlyMode(
  client: BaseSecureClient,
  options: RequestOptions = {},
): Promise<boolean> {
  const requestOptions = parseRequestOptions(options);
  const response = await client.secureClob.get('/auth/ban-status/closed-only', {
    ...requestOptions,
    schema: ClosedOnlyModeSchema,
  });

  return response.closedOnly;
}

const ListOpenOrdersRequestFieldsSchema = z.object({
  cursor: PaginationCursorSchema.optional(),
  id: z.string().optional(),
  market: z.string().optional(),
});

const ListOpenOrdersRequestSchema = optionalExchangeAssetRequestSchema(
  ListOpenOrdersRequestFieldsSchema.shape,
)
  .refine(
    (request) =>
      (request.assetId === undefined && request.tokenId === undefined) ||
      (request.market !== undefined && request.market.trim().length > 0),
    {
      path: ['market'],
      message: 'market is required when filtering by assetId or tokenId',
    },
  )
  .default({});

export type ListOpenOrdersRequest =
  | {
      assetId?: never;
      tokenId?: never;
      cursor?: string;
      id?: string;
      market?: string;
    }
  | {
      /** Identifier for a CTF token or Polymarket V2 position. Requires `market`. */
      assetId: string;
      tokenId?: never;
      cursor?: string;
      id?: string;
      market: string;
    }
  | {
      assetId?: never;
      /** @deprecated Use `assetId`. Requires `market`. */
      tokenId: string;
      cursor?: string;
      id?: string;
      market: string;
    };
export type ListOpenOrdersError =
  | RequestAbortedError
  | RateLimitError
  | RequestRejectedError
  | SigningError
  | TransportError
  | UnexpectedResponseError
  | UserInputError;
export const ListOpenOrdersError = makeErrorGuard(
  RequestAbortedError,
  RateLimitError,
  RequestRejectedError,
  SigningError,
  TransportError,
  UnexpectedResponseError,
  UserInputError,
);

/**
 * Lists open orders placed with this client's credentials across all pages.
 * On a Deposit Wallet, use {@link listWalletOpenOrders} to include orders
 * placed by the owner and its session keys.
 * Supply the market condition ID in `market` when filtering by `assetId` or `tokenId`.
 *
 * @remarks
 * This is a low-level function. Most SDK consumers should prefer the client instance API.
 *
 * @throws {@link ListOpenOrdersError}
 *
 * @example
 * Fetch the first page of results:
 * ```ts
 * const result = listOpenOrders(client, {
 *   market: '0x0000000000000000000000000000000000000000000000000000000000000001',
 * });
 *
 * const firstPage = await result.firstPage();
 *
 * // Optionally, fetch additional pages:
 * for await (const page of result.from(firstPage.nextCursor)) {
 *   // page.items: OpenOrder[]
 * }
 * ```
 *
 * @example
 * Loop through all pages with `for await`:
 * ```ts
 * const result = listOpenOrders(client, {
 *   market: '0x0000000000000000000000000000000000000000000000000000000000000001',
 * });
 *
 * for await (const page of result) {
 *   // page.items: OpenOrder[]
 * }
 * ```
 */
export function listOpenOrders(
  client: BaseSecureClient,
  request?: ListOpenOrdersRequest,
  options: RequestOptions = {},
): Paginated<OpenOrder[]> {
  const requestOptions = parseRequestOptions(options);
  const params = parseUserInput(request, ListOpenOrdersRequestSchema);
  const { cursor } = params;

  return paginate(
    (nextCursor) =>
      client.secureClob
        .get('/data/orders', {
          schema: OpenOrdersPageSchema,
          ...requestOptions,
          params: toSearchParams(
            {
              assetId: params.assetId ?? params.tokenId,
              id: params.id,
              market: params.market,
              nextCursor,
            },
            snakeCase({ assetId: 'asset_id' }),
          ),
        })
        .then((response) => ({
          items: response.data,
          hasMore: response.nextCursor !== END_CURSOR,
          nextCursor:
            response.nextCursor === END_CURSOR
              ? undefined
              : toPaginationCursor(response.nextCursor),
        })),
    cursor,
  );
}

/** Filters for open orders across the authenticated Deposit Wallet. */
export type ListWalletOpenOrdersRequest = {
  assetId?: string;
  market?: string;
  /**
   * Restrict results to orders placed by these signers: the wallet owner or
   * its session keys. Accepts 1 to 50 addresses. Omit to include every signer.
   */
  signerAddresses?: string[];
  cursor?: string;
};

const ListWalletOpenOrdersRequestSchema = z
  .object({
    assetId: z.string().optional(),
    market: z.string().optional(),
    signerAddresses: z.array(EvmAddressSchema).min(1).max(50).optional(),
    cursor: PaginationCursorSchema.optional(),
  })
  .default({});

export type ListWalletOpenOrdersError =
  | RequestAbortedError
  | RateLimitError
  | RequestRejectedError
  | SigningError
  | TransportError
  | UnexpectedResponseError
  | UserInputError;
export const ListWalletOpenOrdersError = makeErrorGuard(
  RequestAbortedError,
  RateLimitError,
  RequestRejectedError,
  SigningError,
  TransportError,
  UnexpectedResponseError,
  UserInputError,
);

/**
 * Lists open orders across the Deposit Wallet, including other signers' orders.
 * Owners and non-revoked session signers can read this collection.
 * Pages can be empty while more results remain; iteration follows the cursor.
 * @throws {@link ListWalletOpenOrdersError} Thrown on failure.
 * @example
 * ```ts
 * for await (const page of listWalletOpenOrders(client, { signerAddresses: [sessionAddress] })) {
 *   for (const order of page.items) console.log(order.id, order.signerAddress);
 * }
 * ```
 */
export function listWalletOpenOrders(
  client: BaseSecureClient,
  request?: ListWalletOpenOrdersRequest,
  options: RequestOptions = {},
): Paginated<WalletOpenOrder[]> {
  if (client.account.walletType !== WalletType.DEPOSIT_WALLET) {
    throw new UserInputError('Wallet-wide orders require a Deposit Wallet.');
  }
  const params = parseUserInput(request, ListWalletOpenOrdersRequestSchema);
  const requestOptions = parseRequestOptions(options);
  return paginate(
    (cursor) =>
      client.secureClob
        .get('/data/wallet-open-orders', {
          ...requestOptions,
          schema: WalletOpenOrdersPageSchema,
          params: toSearchParams(
            {
              assetId: params.assetId,
              market: params.market,
              signerAddresses: params.signerAddresses?.join(','),
              cursor,
            },
            snakeCase({
              assetId: 'asset_id',
              signerAddresses: 'session_keys',
            }),
          ),
        })
        .then((response) => ({
          items: response.data,
          hasMore: response.nextCursor !== '',
          nextCursor:
            response.nextCursor === ''
              ? undefined
              : toPaginationCursor(response.nextCursor),
        })),
    params.cursor,
  );
}

const FetchOrderRequestSchema = z.object({
  orderId: z.string(),
});

export type FetchOrderRequest = z.input<typeof FetchOrderRequestSchema>;
export type FetchOrderError =
  | RequestAbortedError
  | RateLimitError
  | RequestRejectedError
  | SigningError
  | TransportError
  | UnexpectedResponseError
  | UserInputError;
export const FetchOrderError = makeErrorGuard(
  RequestAbortedError,
  RateLimitError,
  RequestRejectedError,
  SigningError,
  TransportError,
  UnexpectedResponseError,
  UserInputError,
);

/**
 * Fetches a single order for the authenticated account, in any status.
 *
 * @remarks
 * This is a low-level function. Most SDK consumers should prefer the client instance API.
 *
 * @throws {@link FetchOrderError}
 * Throws `RequestRejectedError` with status `404` when the authenticated account has
 * no order with that ID, including when the order belongs to another account.
 *
 * @example
 * ```ts
 * const order = await fetchOrder(client, {
 *   orderId: '123',
 * });
 * ```
 */
export async function fetchOrder(
  client: BaseSecureClient,
  request: FetchOrderRequest,
  options: RequestOptions = {},
): Promise<OpenOrder> {
  const requestOptions = parseRequestOptions(options);
  const params = parseUserInput(request, FetchOrderRequestSchema);

  const order = await client.secureClob.get(`/data/order/${params.orderId}`, {
    ...requestOptions,
    schema: FetchOrderResponseSchema,
  });

  if (order === null) {
    throw new RequestRejectedError(`Order ${params.orderId} not found`, {
      status: 404,
    });
  }

  return order;
}

const ListAccountTradesRequestFields = {
  after: z.string().optional(),
  before: z.string().optional(),
  cursor: PaginationCursorSchema.optional(),
  id: z.string().optional(),
  makerAddress: z.string().optional(),
  market: z.string().optional(),
};

const ListAccountTradesRequestSchema = optionalExchangeAssetRequestSchema(
  ListAccountTradesRequestFields,
).default({});

export type ListAccountTradesRequest =
  | {
      /** Identifier for a CTF token or Polymarket V2 position. */
      assetId?: string;
      tokenId?: never;
      after?: string;
      before?: string;
      cursor?: string;
      id?: string;
      makerAddress?: string;
      market?: string;
    }
  | {
      assetId?: never;
      /** @deprecated Use `assetId`. */
      tokenId?: string;
      after?: string;
      before?: string;
      cursor?: string;
      id?: string;
      makerAddress?: string;
      market?: string;
    };
export type ListAccountTradesError =
  | RequestAbortedError
  | RateLimitError
  | RequestRejectedError
  | SigningError
  | TransportError
  | UnexpectedResponseError
  | UserInputError;
export const ListAccountTradesError = makeErrorGuard(
  RequestAbortedError,
  RateLimitError,
  RequestRejectedError,
  SigningError,
  TransportError,
  UnexpectedResponseError,
  UserInputError,
);

/**
 * Lists trades for the authenticated account across all pages.
 *
 * @remarks
 * This is a low-level function. Most SDK consumers should prefer the client instance API.
 *
 * @throws {@link ListAccountTradesError}
 *
 * @example
 * Fetch the first page of results:
 * ```ts
 * const result = listAccountTrades(client, {
 *   market: '0x0000000000000000000000000000000000000000000000000000000000000001',
 * });
 *
 * const firstPage = await result.firstPage();
 *
 * // Optionally, fetch additional pages:
 * for await (const page of result.from(firstPage.nextCursor)) {
 *   // page.items: ClobTrade[]
 * }
 * ```
 *
 * @example
 * Loop through all pages with `for await`:
 * ```ts
 * const result = listAccountTrades(client, {
 *   market: '0x0000000000000000000000000000000000000000000000000000000000000001',
 * });
 *
 * for await (const page of result) {
 *   // page.items: ClobTrade[]
 * }
 * ```
 */
export function listAccountTrades(
  client: BaseSecureClient,
  request?: ListAccountTradesRequest,
  options: RequestOptions = {},
): Paginated<ClobTrade[]> {
  const requestOptions = parseRequestOptions(options);
  const params = parseUserInput(request, ListAccountTradesRequestSchema);
  const { cursor } = params;

  return paginate(
    (nextCursor) =>
      client.secureClob
        .get('/data/trades', {
          schema: ClobTradesPageSchema,
          ...requestOptions,
          params: toSearchParams(
            {
              after: params.after,
              assetId: params.assetId ?? params.tokenId,
              before: params.before,
              id: params.id,
              makerAddress: params.makerAddress,
              market: params.market,
              nextCursor,
            },
            snakeCase({ assetId: 'asset_id' }),
          ),
        })
        .then((response) => ({
          items: response.data,
          hasMore: response.nextCursor !== END_CURSOR,
          nextCursor:
            response.nextCursor === END_CURSOR
              ? undefined
              : toPaginationCursor(response.nextCursor),
        })),
    cursor,
  );
}

export type FetchNotificationsError =
  | RequestAbortedError
  | RateLimitError
  | RequestRejectedError
  | SigningError
  | TransportError
  | UnexpectedResponseError
  | UserInputError;
export const FetchNotificationsError = makeErrorGuard(
  RequestAbortedError,
  RateLimitError,
  RequestRejectedError,
  SigningError,
  TransportError,
  UnexpectedResponseError,
  UserInputError,
);

const DropNotificationsRequestSchema = z.object({
  ids: z.array(z.string()).min(1),
});

export type DropNotificationsRequest = z.input<
  typeof DropNotificationsRequestSchema
>;

/**
 * Fetches notifications for the authenticated account.
 * Notifications of a kind this SDK version does not recognize are omitted.
 *
 * @remarks
 * This is a low-level function. Most SDK consumers should prefer the client instance API.
 *
 * @throws {@link FetchNotificationsError}
 *
 * @example
 * ```ts
 * const notifications = await fetchNotifications(client);
 * ```
 */
export async function fetchNotifications(
  client: BaseSecureClient,
  options: RequestOptions = {},
): Promise<NotificationsResponse> {
  const requestOptions = parseRequestOptions(options);
  const signatureType = toSignatureType(client.account.walletType);

  return client.secureClob.get('/notifications', {
    schema: NotificationsResponseSchema,
    ...requestOptions,
    params: toSearchParams({ signatureType }, snakeCase()),
  });
}

export type DropNotificationsError =
  | RateLimitError
  | RequestRejectedError
  | SigningError
  | TransportError
  | UnexpectedResponseError
  | UserInputError;
export const DropNotificationsError = makeErrorGuard(
  RateLimitError,
  RequestRejectedError,
  SigningError,
  TransportError,
  UnexpectedResponseError,
  UserInputError,
);

/**
 * Drops notifications for the authenticated account.
 *
 * @remarks
 * This is a low-level function. Most SDK consumers should prefer the client instance API.
 *
 * @throws {@link DropNotificationsError}
 * Thrown on failure.
 *
 * @example
 * ```ts
 * await dropNotifications(client, {
 *   ids: ['1', '2'],
 * });
 * ```
 */
export async function dropNotifications(
  client: BaseSecureClient,
  request: DropNotificationsRequest,
): Promise<void> {
  const params = parseUserInput(request, DropNotificationsRequestSchema);
  const signatureType = toSignatureType(client.account.walletType);
  const searchParams = toSearchParams(
    {
      ids: params.ids.join(','),
      signatureType,
    },
    snakeCase(),
  );

  await client.secureClob.del('/notifications', {
    responseType: 'empty',
    params: searchParams,
  });
}

const BalanceAllowanceRequestFieldsSchema = z.object({
  assetType: AssetTypeSchema,
});

const FetchBalanceAllowanceRequestSchema = optionalExchangeAssetRequestSchema(
  BalanceAllowanceRequestFieldsSchema.shape,
);

export type FetchBalanceAllowanceRequest =
  | {
      /** Identifier for a CTF token or Polymarket V2 position. */
      assetId?: string;
      tokenId?: never;
      assetType: AssetType;
    }
  | {
      assetId?: never;
      /** @deprecated Use `assetId`. */
      tokenId?: string;
      assetType: AssetType;
    };

export type FetchBalanceAllowanceError =
  | RequestAbortedError
  | RateLimitError
  | RequestRejectedError
  | SigningError
  | TransportError
  | UnexpectedResponseError
  | UserInputError;
export const FetchBalanceAllowanceError = makeErrorGuard(
  RequestAbortedError,
  RateLimitError,
  RequestRejectedError,
  SigningError,
  TransportError,
  UnexpectedResponseError,
  UserInputError,
);

/**
 * Fetches balance and allowance for the authenticated account.
 *
 * @remarks
 * This is a low-level function. Most SDK consumers should prefer the client instance API.
 *
 * @throws {@link FetchBalanceAllowanceError}
 * Thrown on failure.
 *
 * @example
 * ```ts
 * const balanceAllowance = await fetchBalanceAllowance(client, {
 *   assetType: AssetType.COLLATERAL,
 * });
 * ```
 */
export async function fetchBalanceAllowance(
  client: BaseSecureClient,
  request: FetchBalanceAllowanceRequest,
  options: RequestOptions = {},
): Promise<BalanceAllowanceResponse> {
  const requestOptions = parseRequestOptions(options);
  const params = parseUserInput(request, FetchBalanceAllowanceRequestSchema);
  const signatureType = toSignatureType(client.account.walletType);

  return client.secureClob.get('/balance-allowance', {
    schema: BalanceAllowanceResponseSchema,
    ...requestOptions,
    params: toSearchParams(
      {
        assetType: params.assetType,
        tokenId: params.assetId ?? params.tokenId,
        signatureType,
      },
      snakeCase(),
    ),
  });
}

const UpdateBalanceAllowanceRequestSchema = optionalExchangeAssetRequestSchema(
  BalanceAllowanceRequestFieldsSchema.shape,
);

export type UpdateBalanceAllowanceRequest =
  | {
      /** Identifier for a CTF token or Polymarket V2 position. */
      assetId?: string;
      tokenId?: never;
      assetType: AssetType;
    }
  | {
      assetId?: never;
      /** @deprecated Use `assetId`. */
      tokenId?: string;
      assetType: AssetType;
    };

export type UpdateBalanceAllowanceError =
  | RateLimitError
  | RequestRejectedError
  | SigningError
  | TransportError
  | UnexpectedResponseError
  | UserInputError;
export const UpdateBalanceAllowanceError = makeErrorGuard(
  RateLimitError,
  RequestRejectedError,
  SigningError,
  TransportError,
  UnexpectedResponseError,
  UserInputError,
);

/**
 * Refreshes balance and allowance for the authenticated account.
 *
 * @deprecated Use {@link fetchBalanceAllowance} instead.
 *
 * @remarks
 * This is a low-level function. Most SDK consumers should prefer the client instance API.
 *
 * @throws {@link UpdateBalanceAllowanceError}
 * Thrown on failure.
 *
 * @example
 * ```ts
 * const balanceAllowance = await updateBalanceAllowance(client, {
 *   assetType: AssetType.COLLATERAL,
 * });
 * ```
 */
export async function updateBalanceAllowance(
  client: BaseSecureClient,
  request: UpdateBalanceAllowanceRequest,
): Promise<BalanceAllowanceResponse> {
  const params = parseUserInput(request, UpdateBalanceAllowanceRequestSchema);

  await refreshBalanceAllowance(client, {
    assetType: params.assetType,
    assetId: params.assetId ?? params.tokenId,
  });

  return fetchBalanceAllowance(client, params);
}

/** @internal */
export type RefreshBalanceAllowanceParams = {
  assetType: AssetType;
  assetId?: string;
};

/** @internal */
export async function refreshBalanceAllowance(
  client: BaseSecureClient,
  params: RefreshBalanceAllowanceParams,
): Promise<void> {
  const signatureType = toSignatureType(client.account.walletType);
  const searchParams = toSearchParams(
    {
      assetType: params.assetType,
      tokenId: params.assetId,
      signatureType,
    },
    snakeCase(),
  );

  try {
    await client.secureClob.getWorkflow('/balance-allowance/update', {
      responseType: 'empty',
      params: searchParams,
    });
  } catch (error) {
    if (error instanceof RequestRejectedError && error.status === 404) {
      return;
    }
    throw error;
  }
}

const FetchOrderScoringRequestSchema = z.object({
  orderId: z.string(),
});

export type FetchOrderScoringRequest = z.input<
  typeof FetchOrderScoringRequestSchema
>;
export type FetchOrderScoringError =
  | RequestAbortedError
  | RateLimitError
  | RequestRejectedError
  | SigningError
  | TransportError
  | UnexpectedResponseError
  | UserInputError;
export const FetchOrderScoringError = makeErrorGuard(
  RequestAbortedError,
  RateLimitError,
  RequestRejectedError,
  SigningError,
  TransportError,
  UnexpectedResponseError,
  UserInputError,
);

/**
 * Fetches whether a single order is currently scoring.
 *
 * @remarks
 * This is a low-level function. Most SDK consumers should prefer the client instance API.
 *
 * @throws {@link FetchOrderScoringError}
 *
 * @example
 * ```ts
 * const scoring = await fetchOrderScoring(client, {
 *   orderId: '123',
 * });
 * ```
 */
export async function fetchOrderScoring(
  client: BaseSecureClient,
  request: FetchOrderScoringRequest,
  options: RequestOptions = {},
): Promise<boolean> {
  const requestOptions = parseRequestOptions(options);
  const params = parseUserInput(request, FetchOrderScoringRequestSchema);
  const response = await client.secureClob.get('/order-scoring', {
    schema: OrderScoringResponseSchema,
    ...requestOptions,
    params: toSearchParams(params, snakeCase()),
  });

  return response.scoring;
}

const FetchOrdersScoringRequestSchema = z.object({
  orderIds: z.array(z.string()),
});

export type FetchOrdersScoringRequest = z.input<
  typeof FetchOrdersScoringRequestSchema
>;
export type FetchOrdersScoringError =
  | RequestAbortedError
  | RateLimitError
  | RequestRejectedError
  | SigningError
  | TransportError
  | UnexpectedResponseError
  | UserInputError;
export const FetchOrdersScoringError = makeErrorGuard(
  RequestAbortedError,
  RateLimitError,
  RequestRejectedError,
  SigningError,
  TransportError,
  UnexpectedResponseError,
  UserInputError,
);

/**
 * Fetches scoring state for multiple orders.
 *
 * @remarks
 * This is a low-level function. Most SDK consumers should prefer the client instance API.
 *
 * @throws {@link FetchOrdersScoringError}
 *
 * @example
 * ```ts
 * const scoring = await fetchOrdersScoring(client, {
 *   orderIds: ['1', '2'],
 * });
 * ```
 */
export async function fetchOrdersScoring(
  client: BaseSecureClient,
  request: FetchOrdersScoringRequest,
  options: RequestOptions = {},
): Promise<OrdersScoringResponse> {
  const requestOptions = parseRequestOptions(options);
  const params = parseUserInput(request, FetchOrdersScoringRequestSchema);
  const body = params.orderIds;

  return client.secureClob.postRead('/orders-scoring', {
    schema: OrdersScoringResponseSchema,
    ...requestOptions,
    json: body,
  });
}

const ListUserEarningsForDayRequestSchema = z.object({
  cursor: PaginationCursorSchema.optional(),
  date: z.string(),
});

export type ListUserEarningsForDayRequest = z.input<
  typeof ListUserEarningsForDayRequestSchema
>;
export type ListUserEarningsForDayError =
  | RequestAbortedError
  | RateLimitError
  | RequestRejectedError
  | SigningError
  | TransportError
  | UnexpectedResponseError
  | UserInputError;
export const ListUserEarningsForDayError = makeErrorGuard(
  RequestAbortedError,
  RateLimitError,
  RequestRejectedError,
  SigningError,
  TransportError,
  UnexpectedResponseError,
  UserInputError,
);

/**
 * Lists per-market earnings for the authenticated account on a given day.
 *
 * @remarks
 * This is a low-level function. Most SDK consumers should prefer the client instance API.
 *
 * @throws {@link ListUserEarningsForDayError}
 *
 * @example
 * Fetch the first page of results:
 * ```ts
 * const result = listUserEarningsForDay(client, {
 *   date: '2026-04-16',
 * });
 *
 * const firstPage = await result.firstPage();
 *
 * // Optionally, fetch additional pages:
 * for await (const page of result.from(firstPage.nextCursor)) {
 *   // page.items: UserEarning[]
 * }
 * ```
 *
 * @example
 * Loop through all pages with `for await`:
 * ```ts
 * const result = listUserEarningsForDay(client, {
 *   date: '2026-04-16',
 * });
 *
 * for await (const page of result) {
 *   // page.items: UserEarning[]
 * }
 * ```
 */
export function listUserEarningsForDay(
  client: BaseSecureClient,
  request: ListUserEarningsForDayRequest,
  options: RequestOptions = {},
): Paginated<UserEarning[]> {
  const requestOptions = parseRequestOptions(options);
  const { cursor, ...params } = parseUserInput(
    request,
    ListUserEarningsForDayRequestSchema,
  );
  const signatureType = toSignatureType(client.account.walletType);

  return paginate(
    (nextCursor) =>
      client.secureClob
        .get('/rewards/user', {
          schema: UserEarningsPageSchema,
          ...requestOptions,
          params: toSearchParams(
            {
              ...params,
              nextCursor,
              signatureType,
            },
            snakeCase(),
          ),
        })
        .then((response) => ({
          items: response.data,
          hasMore: response.nextCursor !== END_CURSOR,
          nextCursor:
            response.nextCursor === END_CURSOR
              ? undefined
              : toPaginationCursor(response.nextCursor),
        })),
    cursor,
  );
}

const FetchTotalEarningsForUserForDayRequestSchema = z.object({
  cursor: PaginationCursorSchema.optional(),
  date: z.string(),
  sponsored: z.boolean().optional(),
});

export type FetchTotalEarningsForUserForDayRequest = z.input<
  typeof FetchTotalEarningsForUserForDayRequestSchema
>;
export type FetchTotalEarningsForUserForDayError =
  | RequestAbortedError
  | RateLimitError
  | RequestRejectedError
  | SigningError
  | TransportError
  | UnexpectedResponseError
  | UserInputError;
export const FetchTotalEarningsForUserForDayError = makeErrorGuard(
  RequestAbortedError,
  RateLimitError,
  RequestRejectedError,
  SigningError,
  TransportError,
  UnexpectedResponseError,
  UserInputError,
);

/**
 * Fetches total earnings for the authenticated account on a given day.
 * Set `sponsored: true` to include sponsored rewards and the native/sponsored
 * breakdown. Omitted or false returns native rewards only; absent breakdown
 * fields remain undefined.
 *
 * @remarks
 * This is a low-level function. Most SDK consumers should prefer the client instance API.
 *
 * @throws {@link FetchTotalEarningsForUserForDayError}
 *
 * @example
 * ```ts
 * const earnings = await fetchTotalEarningsForUserForDay(client, {
 *   date: '2026-04-16',
 * });
 * ```
 */
export async function fetchTotalEarningsForUserForDay(
  client: BaseSecureClient,
  request: FetchTotalEarningsForUserForDayRequest,
  options: RequestOptions = {},
): Promise<TotalUserEarning[]> {
  const requestOptions = parseRequestOptions(options);
  const params = parseUserInput(
    request,
    FetchTotalEarningsForUserForDayRequestSchema,
  );
  const signatureType = toSignatureType(client.account.walletType);

  return client.secureClob.get('/rewards/user/total', {
    schema: TotalUserEarningsResponseSchema,
    ...requestOptions,
    params: toSearchParams(
      {
        ...params,
        signatureType,
      },
      snakeCase(),
    ),
  });
}

const ListUserEarningsAndMarketsConfigRequestSchema = z.object({
  cursor: PaginationCursorSchema.optional(),
  date: z.string(),
  noCompetition: z.boolean().optional(),
  orderBy: z.string().optional(),
  pageSize: PageSizeSchema.max(500).default(100),
  position: z.string().optional(),
});

export type ListUserEarningsAndMarketsConfigRequest = z.input<
  typeof ListUserEarningsAndMarketsConfigRequestSchema
>;
export type ListUserEarningsAndMarketsConfigError =
  | RequestAbortedError
  | RateLimitError
  | RequestRejectedError
  | SigningError
  | TransportError
  | UnexpectedResponseError
  | UserInputError;
export const ListUserEarningsAndMarketsConfigError = makeErrorGuard(
  RequestAbortedError,
  RateLimitError,
  RequestRejectedError,
  SigningError,
  TransportError,
  UnexpectedResponseError,
  UserInputError,
);

/**
 * Lists market reward configuration and earnings for the authenticated account on a given day.
 *
 * @remarks
 * This is a low-level function. Most SDK consumers should prefer the client instance API.
 *
 * @throws {@link ListUserEarningsAndMarketsConfigError}
 *
 * @example
 * Fetch the first page of results:
 * ```ts
 * const result = listUserEarningsAndMarketsConfig(client, {
 *   date: '2026-04-16',
 * });
 *
 * const firstPage = await result.firstPage();
 *
 * // Optionally, fetch additional pages:
 * for await (const page of result.from(firstPage.nextCursor)) {
 *   // page.items: UserRewardsEarning[]
 * }
 * ```
 *
 * @example
 * Loop through all pages with `for await`:
 * ```ts
 * const result = listUserEarningsAndMarketsConfig(client, {
 *   date: '2026-04-16',
 * });
 *
 * for await (const page of result) {
 *   // page.items: UserRewardsEarning[]
 * }
 * ```
 */
export function listUserEarningsAndMarketsConfig(
  client: BaseSecureClient,
  request: ListUserEarningsAndMarketsConfigRequest,
  options: RequestOptions = {},
): Paginated<UserRewardsEarning[]> {
  const requestOptions = parseRequestOptions(options);
  const { cursor, ...params } = parseUserInput(
    request,
    ListUserEarningsAndMarketsConfigRequestSchema,
  );
  const signatureType = toSignatureType(client.account.walletType);

  return paginate(
    (nextCursor) =>
      client.secureClob
        .get('/rewards/user/markets', {
          schema: UserRewardsEarningsPageSchema,
          ...requestOptions,
          params: toSearchParams(
            {
              ...params,
              nextCursor,
              signatureType,
            },
            snakeCase(),
          ),
        })
        .then((response) => ({
          items: response.data,
          hasMore: response.nextCursor !== END_CURSOR,
          nextCursor:
            response.nextCursor === END_CURSOR
              ? undefined
              : toPaginationCursor(response.nextCursor),
        })),
    cursor,
  );
}

export type FetchRewardPercentagesError =
  | RequestAbortedError
  | RateLimitError
  | RequestRejectedError
  | SigningError
  | TransportError
  | UnexpectedResponseError
  | UserInputError;
export const FetchRewardPercentagesError = makeErrorGuard(
  RequestAbortedError,
  RateLimitError,
  RequestRejectedError,
  SigningError,
  TransportError,
  UnexpectedResponseError,
  UserInputError,
);

/**
 * Fetches reward percentages for the authenticated account.
 *
 * @remarks
 * This is a low-level function. Most SDK consumers should prefer the client instance API.
 *
 * @throws {@link FetchRewardPercentagesError}
 *
 * @example
 * ```ts
 * const percentages = await fetchRewardPercentages(client);
 * ```
 */
export async function fetchRewardPercentages(
  client: BaseSecureClient,
  options: RequestOptions = {},
): Promise<RewardsPercentages> {
  const requestOptions = parseRequestOptions(options);
  const signatureType = toSignatureType(client.account.walletType);

  return client.secureClob.get('/rewards/user/percentages', {
    schema: RewardsPercentagesSchema,
    ...requestOptions,
    params: toSearchParams({ signatureType }, snakeCase()),
  });
}
