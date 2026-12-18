import {
  type PaginationCursor,
  PaginationCursorSchema,
  TxHashSchema,
  toPaginationCursor,
} from '@polymarket/bindings';
import {
  FetchPerpsAccountConfigResponseSchema,
  FetchPerpsAccountStatsResponseSchema,
  FetchPerpsBalancesResponseSchema,
  FetchPerpsOpenOrdersResponseSchema,
  FetchPerpsOrdersResponseSchema,
  FetchPerpsPortfolioResponseSchema,
  FetchPerpsUnreadNotificationsCountResponseSchema,
  ListPerpsDepositsResponseSchema,
  ListPerpsEquityHistoryResponseSchema,
  ListPerpsFillsResponseSchema,
  ListPerpsFundingPaymentsResponseSchema,
  ListPerpsInternalTransfersResponseSchema,
  ListPerpsNotificationsResponseSchema,
  ListPerpsPnlHistoryResponseSchema,
  ListPerpsWithdrawalsResponseSchema,
  MarkPerpsNotificationsReadResponseSchema,
  type PerpsAccountConfig,
  type PerpsAccountFill,
  type PerpsAccountStats,
  type PerpsBalance,
  PerpsClientOrderIdSchema,
  type PerpsDeposit,
  type PerpsDepositStatus,
  PerpsDepositStatusSchema,
  type PerpsEquityPoint,
  type PerpsFundingPeriodPayment,
  PerpsInstrumentIdSchema,
  type PerpsInternalTransfer,
  type PerpsNotificationEntry,
  type PerpsOrder,
  PerpsOrderIdSchema,
  type PerpsPnlInterval,
  PerpsPnlIntervalSchema,
  type PerpsPnlPoint,
  type PerpsPortfolio,
  type PerpsSortDirection,
  PerpsSortDirectionSchema,
  PerpsUint64Schema,
  type PerpsWithdrawal,
  type PerpsWithdrawalStatus,
  PerpsWithdrawalStatusSchema,
} from '@polymarket/bindings/perps';
import { invariant } from '@polymarket/types';
import { z } from 'zod';
import { snakeCase, toSearchParams } from '../../../actions/params';
import { RequestRejectedError } from '../../../errors';
import { parseUserInput } from '../../../input';
import {
  decodeCursorState,
  encodeCursorState,
  type Page,
  type Paginated,
  paginate,
} from '../../../pagination';
import type { ServiceClient } from '../../../ServiceClient';

const NINETY_DAYS_MS = 90 * 24 * 60 * 60 * 1000;

const TimestampInputSchema = z.number().int().nonnegative();

const PerpsHistoryRequestBaseSchema = z.object({
  start: TimestampInputSchema.optional(),
  end: TimestampInputSchema.optional(),
});

/**
 * @experimental This API may change in a breaking way in any release, including patch releases.
 */
export async function fetchPerpsBalances(
  api: ServiceClient,
): Promise<PerpsBalance[]> {
  return await api.get('/v1/account/balances', {
    schema: FetchPerpsBalancesResponseSchema,
  });
}

/**
 * @experimental This API may change in a breaking way in any release, including patch releases.
 */
export async function fetchPerpsPortfolio(
  api: ServiceClient,
): Promise<PerpsPortfolio> {
  return await api.get('/v1/account/portfolio', {
    schema: FetchPerpsPortfolioResponseSchema,
  });
}

/**
 * @experimental This API may change in a breaking way in any release, including patch releases.
 */
export async function fetchPerpsStats(
  api: ServiceClient,
): Promise<PerpsAccountStats> {
  return await api.get('/v1/account/stats', {
    schema: FetchPerpsAccountStatsResponseSchema,
  });
}

const FetchPerpsAccountConfigRequestSchema = z
  .object({
    instrumentId: PerpsInstrumentIdSchema.optional(),
  })
  .default({}) satisfies z.ZodType<FetchPerpsAccountConfigRequest>;

/**
 * @experimental This API may change in a breaking way in any release, including patch releases.
 */
export type FetchPerpsAccountConfigRequest = {
  /** Optional Perps instrument identifier filter. */
  instrumentId?: number;
};

/**
 * @experimental This API may change in a breaking way in any release, including patch releases.
 */
export async function fetchPerpsAccountConfig(
  api: ServiceClient,
  request?: FetchPerpsAccountConfigRequest,
): Promise<PerpsAccountConfig[]> {
  const params = parseUserInput(request, FetchPerpsAccountConfigRequestSchema);
  return await api.get('/v1/account/config', {
    schema: FetchPerpsAccountConfigResponseSchema,
    params: toPerpsSearchParams(params),
  });
}

const FetchPerpsOpenOrdersRequestSchema = z
  .object({
    instrumentId: PerpsInstrumentIdSchema.optional(),
  })
  .default({}) satisfies z.ZodType<FetchPerpsOpenOrdersRequest>;

/**
 * @experimental This API may change in a breaking way in any release, including patch releases.
 */
export type FetchPerpsOpenOrdersRequest = {
  /** Optional Perps instrument identifier filter. */
  instrumentId?: number;
};

/**
 * @experimental This API may change in a breaking way in any release, including patch releases.
 */
export async function fetchPerpsOpenOrders(
  api: ServiceClient,
  request?: FetchPerpsOpenOrdersRequest,
): Promise<PerpsOrder[]> {
  const params = parseUserInput(request, FetchPerpsOpenOrdersRequestSchema);
  return await api.get('/v1/account/open-orders', {
    schema: FetchPerpsOpenOrdersResponseSchema,
    params: toPerpsSearchParams(params),
  });
}

const FetchPerpsOrdersRequestInputSchema = z
  .object({
    orderId: PerpsOrderIdSchema.optional(),
    clientOrderId: PerpsClientOrderIdSchema.optional(),
    instrumentId: PerpsInstrumentIdSchema.optional(),
    start: TimestampInputSchema.optional(),
    end: TimestampInputSchema.optional(),
  })
  .default({}) satisfies z.ZodType<FetchPerpsOrdersRequest>;

const FetchPerpsOrdersRequestSchema =
  FetchPerpsOrdersRequestInputSchema.transform(
    ({ end, start, ...request }) => ({
      ...request,
      endTimestamp: end,
      startTimestamp: start,
    }),
  );

/**
 * @experimental This API may change in a breaking way in any release, including patch releases.
 */
export type FetchPerpsOrdersRequest = {
  /** Optional order identifier filter. */
  orderId?: string;
  /** Optional caller-supplied idempotency identifier filter. */
  clientOrderId?: string;
  /** Optional Perps instrument identifier filter. */
  instrumentId?: number;
  /** Inclusive start timestamp in milliseconds. */
  start?: number;
  /** Inclusive end timestamp in milliseconds. */
  end?: number;
};

/**
 * @experimental This API may change in a breaking way in any release, including patch releases.
 */
export async function fetchPerpsOrders(
  api: ServiceClient,
  request?: FetchPerpsOrdersRequest,
): Promise<PerpsOrder[]> {
  const params = parseUserInput(request, FetchPerpsOrdersRequestSchema);
  return await api.get('/v1/account/orders', {
    schema: FetchPerpsOrdersResponseSchema,
    params: toPerpsSearchParams(params),
  });
}

const ListPerpsFillsRequestSchema = z.object({
  instrumentId: z.number().int().min(0).max(4_294_967_295).optional(),
  start: TimestampInputSchema.optional(),
  end: TimestampInputSchema.optional(),
  sort: PerpsSortDirectionSchema.optional(),
  cursor: PaginationCursorSchema.optional(),
}) satisfies z.ZodType<ListPerpsFillsRequest>;

/**
 * @experimental This API may change in a breaking way in any release, including patch releases.
 */
export type ListPerpsFillsRequest = {
  /** Only fills for this instrument; an unsigned 32-bit identifier. */
  instrumentId?: number;
  /** Inclusive start timestamp in milliseconds. */
  start?: number;
  /** Inclusive end timestamp in milliseconds. */
  end?: number;
  /** Time sort direction. Defaults to newest fills first. */
  sort?: PerpsSortDirection;
  /** Opaque cursor returned by a previous page. */
  cursor?: PaginationCursor;
};

/**
 * Lists authenticated account fills, retaining any instrument filter on each page.
 * @throws {@link PerpsSessionAccountError} Thrown on invalid input or request failure.
 * @experimental This API may change in a breaking way in any release, including patch releases.
 */
export function listPerpsFills(
  api: ServiceClient,
  request: ListPerpsFillsRequest = {},
): Paginated<PerpsAccountFill[]> {
  const params = parseUserInput(request, ListPerpsFillsRequestSchema);
  return paginate(
    (cursor) =>
      api
        .get('/v1/account/fills', {
          schema: ListPerpsFillsResponseSchema,
          params: toPerpsSearchParams({
            startTimestamp: params.start,
            endTimestamp: params.end,
            instrumentId: params.instrumentId,
            sort: params.sort,
            cursor: cursor ?? params.cursor,
          }),
        })
        .then(keysetPage),
    params.cursor,
  );
}

const fundingFilters = z
  .strictObject({
    startPeriod: PerpsUint64Schema.prefault('0'),
    endPeriod: PerpsUint64Schema.prefault('18446744073709551615'),
    pageSize: z.int().positive().default(100),
    instrumentId: PerpsInstrumentIdSchema.optional(),
  })
  .refine(
    (q) => BigInt(q.startPeriod) <= BigInt(q.endPeriod),
    'startPeriod must be at or before endPeriod.',
  );

const fundingRequest = fundingFilters.safeExtend({
  cursor: PaginationCursorSchema.optional(),
});

/** @experimental This API may change in a breaking way in any release, including patch releases. */
export type ListPerpsFundingPaymentsRequest = {
  /** Inclusive unsigned period IDs. Omitted bounds cover all certified periods. */
  startPeriod?: string;
  endPeriod?: string;
  /** Number of payments per page. Defaults to 100. */
  pageSize?: number;
  instrumentId?: number;
  cursor?: PaginationCursor;
};

/** @experimental This API may change in a breaking way in any release, including patch releases. */
export function listPerpsFundingPayments(
  api: ServiceClient,
  request: ListPerpsFundingPaymentsRequest = {},
): Paginated<PerpsFundingPeriodPayment[]> {
  const { cursor, ...filters } = parseUserInput(request, fundingRequest);
  return listAccountHistory(api, {
    route: 'funding-series',
    schema: ListPerpsFundingPaymentsResponseSchema,
    filters: fundingFilters,
    query: filters,
    cursor,
  });
}

type KeysetResult<T> =
  | { data: T[]; more: false }
  | { data: T[]; more: true; cursor: string };

function keysetPage<T>(response: KeysetResult<T>): Page<T[]> {
  return response.more
    ? {
        items: response.data,
        hasMore: true,
        nextCursor: toPaginationCursor(response.cursor),
      }
    : { items: response.data, hasMore: false };
}

const moneyHistoryFilters = z.object({
  startTimestamp: TimestampInputSchema.optional(),
  endTimestamp: TimestampInputSchema.optional(),
  depositStatus: PerpsDepositStatusSchema.optional(),
  withdrawalStatus: PerpsWithdrawalStatusSchema.optional(),
  hash: TxHashSchema.optional(),
});

function listMoneyHistory<T>(
  api: ServiceClient,
  kind: 'deposits' | 'withdrawals',
  schema: z.ZodType<KeysetResult<T>>,
  request: {
    cursor?: PaginationCursor;
    start?: number;
    end?: number;
    depositStatus?: PerpsDepositStatus;
    withdrawalStatus?: PerpsWithdrawalStatus;
    hash?: z.output<typeof TxHashSchema>;
  },
): Paginated<T[]> {
  const { cursor, start, end, ...filters } = request;
  const query = { ...filters, startTimestamp: start, endTimestamp: end };
  return listAccountHistory(api, {
    route: kind,
    schema,
    filters: moneyHistoryFilters,
    query,
    cursor,
  });
}

function listAccountHistory<T, Q extends object>(
  api: ServiceClient,
  options: {
    route: string;
    kind?: string;
    schema: z.ZodType<KeysetResult<T>>;
    filters: z.ZodType<Q>;
    query: Q | undefined;
    cursor?: PaginationCursor;
    selectors?: Record<string, string>;
  },
): Paginated<T[]> {
  const {
    route,
    kind = route,
    schema,
    filters,
    query,
    cursor,
    selectors,
  } = options;
  const stateSchema = z.object({
    kind: z.literal(kind),
    query: filters,
    cursor: z.string().min(1),
  });
  return paginate(async (pageCursor) => {
    const state =
      pageCursor === undefined
        ? { kind, query, cursor: undefined }
        : decodeCursorState(
            pageCursor,
            stateSchema,
            'Invalid Perps account pagination cursor',
          );
    invariant(
      state.query !== undefined,
      'Expected initial Perps account history filters.',
    );
    const response = await api.get(`/v1/account/${route}`, {
      schema,
      params: toPerpsSearchParams({
        ...state.query,
        ...selectors,
        cursor: state.cursor,
      }),
    });
    return response.more
      ? {
          items: response.data,
          hasMore: true,
          nextCursor: encodeCursorState({ ...state, cursor: response.cursor }),
        }
      : { items: response.data, hasMore: false };
  }, cursor);
}

const ListPerpsDepositsRequestSchema = PerpsHistoryRequestBaseSchema.extend({
  cursor: PaginationCursorSchema.optional(),
  depositStatus: PerpsDepositStatusSchema.optional(),
  hash: TxHashSchema.optional(),
});

/**
 * @experimental This API may change in a breaking way in any release, including patch releases.
 */
export type ListPerpsDepositsRequest =
  | {
      /** Optional deposit status filter. */
      depositStatus?: PerpsDepositStatus;
      /** Optional transaction hash filter. */
      hash?: string;
      /** Inclusive start timestamp in milliseconds. */
      start?: number;
      /** Inclusive end timestamp in milliseconds. */
      end?: number;
      /** Opaque cursor returned by a previous page. */
      cursor?: PaginationCursor;
    }
  | {
      /** Opaque cursor returned by a previous page. */
      cursor: PaginationCursor;
    };

/**
 * @experimental This API may change in a breaking way in any release, including patch releases.
 */
export function listPerpsDeposits(
  api: ServiceClient,
  request: ListPerpsDepositsRequest = {},
): Paginated<PerpsDeposit[]> {
  return listMoneyHistory(
    api,
    'deposits',
    ListPerpsDepositsResponseSchema,
    parseUserInput(request, ListPerpsDepositsRequestSchema),
  );
}

const ListPerpsWithdrawalsRequestSchema = PerpsHistoryRequestBaseSchema.extend({
  cursor: PaginationCursorSchema.optional(),
  withdrawalStatus: PerpsWithdrawalStatusSchema.optional(),
  hash: TxHashSchema.optional(),
});

/**
 * @experimental This API may change in a breaking way in any release, including patch releases.
 */
export type ListPerpsWithdrawalsRequest =
  | {
      /** Optional withdrawal status filter. */
      withdrawalStatus?: PerpsWithdrawalStatus;
      /** Optional transaction hash filter. */
      hash?: string;
      /** Inclusive start timestamp in milliseconds. */
      start?: number;
      /** Inclusive end timestamp in milliseconds. */
      end?: number;
      /** Opaque cursor returned by a previous page. */
      cursor?: PaginationCursor;
    }
  | {
      /** Opaque cursor returned by a previous page. */
      cursor: PaginationCursor;
    };

/**
 * @experimental This API may change in a breaking way in any release, including patch releases.
 */
export function listPerpsWithdrawals(
  api: ServiceClient,
  request: ListPerpsWithdrawalsRequest = {},
): Paginated<PerpsWithdrawal[]> {
  return listMoneyHistory(
    api,
    'withdrawals',
    ListPerpsWithdrawalsResponseSchema,
    parseUserInput(request, ListPerpsWithdrawalsRequestSchema),
  );
}

const timeBounds = z.object({
  startTimestamp: TimestampInputSchema,
  endTimestamp: TimestampInputSchema,
});

/** @experimental This API may change in a breaking way in any release, including patch releases. */
export type ListPerpsInternalTransfersRequest = {
  /** Inclusive timestamps in milliseconds. Defaults to the last 90 days. */
  start?: number;
  end?: number;
  cursor?: PaginationCursor;
};

/** @experimental This API may change in a breaking way in any release, including patch releases. */
export function listPerpsInternalTransfers(
  api: ServiceClient,
  request: ListPerpsInternalTransfersRequest = {},
): Paginated<PerpsInternalTransfer[]> {
  const { start, end, cursor } = parseUserInput(
    request,
    PerpsHistoryRequestBaseSchema.extend({
      cursor: PaginationCursorSchema.optional(),
    }),
  );
  const endTimestamp = end ?? Date.now();
  return listAccountHistory(api, {
    route: 'activity',
    kind: 'transfers',
    schema: ListPerpsInternalTransfersResponseSchema,
    filters: timeBounds,
    query: {
      startTimestamp: start ?? Math.max(0, endTimestamp - NINETY_DAYS_MS),
      endTimestamp,
    },
    cursor,
    selectors: { kind: 'transfers' },
  });
}

const portfolioFilters = timeBounds.extend({
  interval: PerpsPnlIntervalSchema,
});
const portfolioRequest = z.union([
  z
    .object({
      start: TimestampInputSchema,
      end: TimestampInputSchema.optional(),
      interval: PerpsPnlIntervalSchema,
      cursor: PaginationCursorSchema.optional(),
    })
    .transform(({ start, end, interval, cursor }) => ({
      cursor,
      query: {
        startTimestamp: start,
        endTimestamp: end ?? Date.now(),
        interval,
      },
    })),
  z
    .strictObject({ cursor: PaginationCursorSchema })
    .transform(({ cursor }) => ({ cursor, query: undefined })),
]);

/** @experimental This API may change in a breaking way in any release, including patch releases. */
export type ListPerpsEquityHistoryRequest =
  | {
      interval: PerpsPnlInterval;
      start: number;
      end?: number;
      cursor?: PaginationCursor;
    }
  | { cursor: PaginationCursor };

/** @experimental This API may change in a breaking way in any release, including patch releases. */
export type ListPerpsPnlHistoryRequest = ListPerpsEquityHistoryRequest;

/** @experimental This API may change in a breaking way in any release, including patch releases. */
export function listPerpsEquityHistory(
  api: ServiceClient,
  request: ListPerpsEquityHistoryRequest,
): Paginated<PerpsEquityPoint[]> {
  const { cursor, query } = parseUserInput(request, portfolioRequest);
  return listAccountHistory(api, {
    route: 'portfolio-series',
    kind: 'equity',
    schema: ListPerpsEquityHistoryResponseSchema,
    filters: portfolioFilters,
    query,
    cursor,
    selectors: { metric: 'equity' },
  });
}

/** @experimental This API may change in a breaking way in any release, including patch releases. */
export function listPerpsPnlHistory(
  api: ServiceClient,
  request: ListPerpsPnlHistoryRequest,
): Paginated<PerpsPnlPoint[]> {
  const { cursor, query } = parseUserInput(request, portfolioRequest);
  return listAccountHistory(api, {
    route: 'portfolio-series',
    kind: 'realized_pnl',
    schema: ListPerpsPnlHistoryResponseSchema,
    filters: portfolioFilters,
    query,
    cursor,
    selectors: { metric: 'realized_pnl' },
  });
}

const PerpsNotificationsCursorStateSchema = z.object({
  kind: z.literal('perpsNotifications'),
  cursor: z.string().min(1),
  sinceSeq: PerpsUint64Schema.optional(),
  limit: z.number().int().positive().optional(),
});

type PerpsNotificationsCursorState = z.infer<
  typeof PerpsNotificationsCursorStateSchema
>;

const ListPerpsNotificationsInitialRequestSchema = z.object({
  sinceSeq: PerpsUint64Schema.optional(),
  limit: z.number().int().positive().optional(),
  cursor: PaginationCursorSchema.optional(),
}) satisfies z.ZodType<
  Exclude<ListPerpsNotificationsRequest, { cursor: PaginationCursor }>
>;

const ListPerpsNotificationsCursorRequestSchema = z.object({
  cursor: PaginationCursorSchema,
}) satisfies z.ZodType<
  Extract<ListPerpsNotificationsRequest, { cursor: PaginationCursor }>
>;

const ListPerpsNotificationsRequestSchema = z.union([
  ListPerpsNotificationsInitialRequestSchema.transform(
    ({ cursor, ...request }) => ({
      cursor,
      params: request,
    }),
  ),
  ListPerpsNotificationsCursorRequestSchema.transform(({ cursor }) => ({
    cursor,
    params: undefined,
  })),
]);

/**
 * @experimental This API may change in a breaking way in any release, including patch releases.
 */
export type ListPerpsNotificationsRequest =
  | {
      /**
       * Inclusive sequence lower bound used to backfill notifications missed
       * while disconnected. Use the `sequence` of the last notification event
       * processed before the gap. Follow-up pages keep the same bound
       * automatically. Merged results should be deduplicated by notification
       * id.
       */
      sinceSeq?: string;
      /** Maximum number of notifications per page. */
      limit?: number;
      /** Opaque cursor returned by a previous page. */
      cursor?: PaginationCursor;
    }
  | {
      /** Opaque cursor returned by a previous page. */
      cursor: PaginationCursor;
    };

/**
 * @experimental This API may change in a breaking way in any release, including patch releases.
 */
export function listPerpsNotifications(
  api: ServiceClient,
  request: ListPerpsNotificationsRequest = {},
): Paginated<PerpsNotificationEntry[]> {
  const { cursor, params } = parseUserInput(
    request,
    ListPerpsNotificationsRequestSchema,
  );
  return paginate((pageCursor) => {
    let state: PerpsNotificationsCursorState | undefined;
    if (pageCursor === undefined) {
      invariant(
        params !== undefined,
        'Expected initial Perps notifications params.',
      );
    } else {
      state = decodeCursorState(
        pageCursor,
        PerpsNotificationsCursorStateSchema,
        'Invalid Perps account pagination cursor',
      );
    }
    const sinceSeq = state === undefined ? params?.sinceSeq : state.sinceSeq;
    const limit = state === undefined ? params?.limit : state.limit;

    return api
      .get('/v1/account/notifications', {
        schema: ListPerpsNotificationsResponseSchema,
        params: toPerpsSearchParams({
          cursor: state?.cursor,
          limit,
          sinceSeq,
        }),
      })
      .then((response): Page<PerpsNotificationEntry[]> => {
        const hasMore = response.has_more && response.next_cursor !== null;
        return {
          items: response.items,
          hasMore,
          nextCursor:
            hasMore && response.next_cursor !== null
              ? encodeCursorState({
                  kind: 'perpsNotifications',
                  cursor: response.next_cursor,
                  limit,
                  sinceSeq,
                })
              : undefined,
        };
      });
  }, cursor);
}

/**
 * @experimental This API may change in a breaking way in any release, including patch releases.
 */
export async function fetchPerpsUnreadNotificationsCount(
  api: ServiceClient,
): Promise<number> {
  const response = await api.get('/v1/account/notifications', {
    schema: FetchPerpsUnreadNotificationsCountResponseSchema,
    params: toPerpsSearchParams({ limit: 1 }),
  });
  return response.unread;
}

const MarkPerpsNotificationsReadByIdsRequestSchema = z.object({
  ids: z.array(z.string().min(1)).min(1),
}) satisfies z.ZodType<
  Extract<MarkPerpsNotificationsReadRequest, { ids: string[] }>
>;

const MarkPerpsNotificationsReadUpToRequestSchema = z.object({
  upTo: z.object({
    id: z.string().min(1),
    timestamp: z.number().int().nonnegative(),
  }),
}) satisfies z.ZodType<
  Exclude<MarkPerpsNotificationsReadRequest, { ids: string[] }>
>;

const MarkPerpsNotificationsReadRequestSchema = z.union([
  MarkPerpsNotificationsReadByIdsRequestSchema.transform(({ ids }) => ({
    ids,
  })),
  MarkPerpsNotificationsReadUpToRequestSchema.transform(({ upTo }) => ({
    before: encodePerpsNotificationsReadCursor(upTo),
  })),
]);

/**
 * @experimental This API may change in a breaking way in any release, including patch releases.
 */
export type MarkPerpsNotificationsReadRequest =
  | {
      /** Notification ids to mark read. */
      ids: string[];
    }
  | {
      /**
       * Mark every notification at or before this notification read,
       * inclusive.
       */
      upTo: {
        /** Notification id. */
        id: string;
        /** Notification timestamp in milliseconds. */
        timestamp: number;
      };
    };

/**
 * @experimental This API may change in a breaking way in any release, including patch releases.
 */
export async function markPerpsNotificationsRead(
  api: ServiceClient,
  request: MarkPerpsNotificationsReadRequest,
): Promise<void> {
  const body = parseUserInput(request, MarkPerpsNotificationsReadRequestSchema);
  const response = await api.post('/v1/account/notifications/read', {
    schema: MarkPerpsNotificationsReadResponseSchema,
    json: body,
  });
  if (response.status === 'err') {
    throw new RequestRejectedError(
      response.error ?? 'Perps notifications read request was rejected.',
      { status: 200 },
    );
  }
}

// The upstream read cursor is base64url-encoded JSON keyed as {ts, id}.
function encodePerpsNotificationsReadCursor(upTo: {
  id: string;
  timestamp: number;
}): string {
  return btoa(JSON.stringify({ ts: upTo.timestamp, id: upTo.id }))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
}

function toPerpsSearchParams(params: object): URLSearchParams {
  return toSearchParams(
    params as Record<string, string | number | boolean | undefined>,
    snakeCase(),
  );
}
