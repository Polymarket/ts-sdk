import { z } from 'zod';
import type {
  PerpsAccountFundingPayment,
  PerpsBalance,
  PerpsPortfolio,
} from '../perps/account';
import type { PerpsBuilderEarning } from '../perps/builders';
import { type PerpsOrderId, PerpsUint64Schema } from '../perps/common';
import type {
  PerpsDepositUpdateSchema,
  PerpsWithdrawalUpdateSchema,
} from '../perps/funds';
import { PerpsNotificationSchema } from '../perps/notifications';
import type { PerpsAccountFill, PerpsOrder } from '../perps/orders';
import {
  type BigIntString,
  type EpochMilliseconds,
  EpochMillisecondsSchema,
} from '../shared';

/** @experimental This API may change in a breaking way in any release, including patch releases. */
export * from './perps-market';

// Notifications carry a bounded inbox sequence inside the native account feed.
const NotificationSequenceSchema = z
  .number()
  .int()
  .nonnegative()
  .transform(String)
  .pipe(PerpsUint64Schema);

// Wire ets is an unsigned epoch-ms value; zero attests no event horizon.
const PerpsEventHorizonSchema = EpochMillisecondsSchema.refine(
  (value) => value >= 0,
).transform((value) => (value === 0 ? null : value));

type AccountEvent<
  TType extends string,
  TChannel extends string,
  TPayload,
  TTimestamp extends number = number,
> = {
  type: TType;
  channel: TChannel;
  timestamp: TTimestamp;
  /** Newest reflected event time, when available. */
  eventTimestamp: EpochMilliseconds | null;
  sequence: BigIntString;
  payload: TPayload;
};

/** @experimental This API may change in a breaking way in any release, including patch releases. */
export type PerpsBalanceUpdateEvent = AccountEvent<
  'balance',
  'balances',
  PerpsBalance
>;

/** @experimental This API may change in a breaking way in any release, including patch releases. */
export type PerpsPortfolioUpdateEvent = AccountEvent<
  'portfolio',
  'portfolio',
  PerpsPortfolio
>;

/** @experimental This API may change in a breaking way in any release, including patch releases. */
export type PerpsOrderUpdateEvent = AccountEvent<'order', 'orders', PerpsOrder>;

/** @experimental This API may change in a breaking way in any release, including patch releases. */
export type PerpsFillUpdateEvent = AccountEvent<
  'fill',
  'fills',
  (PerpsAccountFill & { clientOrderId: string | undefined })[]
>;

/** @experimental This API may change in a breaking way in any release, including patch releases. */
export type PerpsBuilderFillUpdateEvent = AccountEvent<
  'builderFill',
  'builderFills',
  PerpsBuilderEarning[],
  EpochMilliseconds
>;

/** @experimental This API may change in a breaking way in any release, including patch releases. */
export type PerpsFundingUpdateEvent = AccountEvent<
  'funding',
  'funding',
  PerpsAccountFundingPayment
>;

/** @experimental This API may change in a breaking way in any release, including patch releases. */
export type PerpsDepositUpdateEvent = AccountEvent<
  'deposit',
  'deposits',
  z.output<typeof PerpsDepositUpdateSchema>
>;

/** @experimental This API may change in a breaking way in any release, including patch releases. */
export type PerpsWithdrawalUpdateEvent = AccountEvent<
  'withdrawal',
  'withdrawals',
  z.output<typeof PerpsWithdrawalUpdateSchema>
>;

/** @experimental This API may change in a breaking way in any release, including patch releases. */
export type PerpsTpSlUpdateEvent = AccountEvent<
  'tpsl',
  string,
  {
    orderId: PerpsOrderId;
    status: 'untriggered' | 'armed' | 'activated' | 'cancelled' | 'expired';
    reason: string | undefined;
  },
  EpochMilliseconds
>;

/** @experimental This API may change in a breaking way in any release, including patch releases. */
export const PerpsNotificationUpdateEventSchema = z
  .object({
    ch: z.literal('notifications'),
    ts: EpochMillisecondsSchema,
    ets: PerpsEventHorizonSchema,
    sq: NotificationSequenceSchema,
    data: PerpsNotificationSchema,
  })
  .transform(({ ch, ts, ets, sq, data }) => ({
    type: 'notification' as const,
    channel: ch,
    timestamp: ts,
    eventTimestamp: ets,
    sequence: sq,
    payload: data,
  }));
/**
 * @experimental This API may change in a breaking way in any release, including patch releases.
 */
export type PerpsNotificationUpdateEvent = z.infer<
  typeof PerpsNotificationUpdateEventSchema
>;

/**
 * Backpressure control frame on the `notifications` channel. The server sends
 * it when one or more notification data frames were dropped; `sq` is the
 * highest engine sequence among the dropped notifications.
 *
 * @experimental This API may change in a breaking way in any release, including patch releases.
 */
export const PerpsNotificationsResyncFrameSchema = z
  .object({
    ch: z.literal('notifications'),
    ts: EpochMillisecondsSchema,
    ets: PerpsEventHorizonSchema,
    sq: NotificationSequenceSchema,
    type: z.literal('resync'),
  })
  .transform(({ ch, ts, ets, sq }) => ({
    type: 'resync' as const,
    reason: 'server' as const,
    channel: ch,
    timestamp: ts,
    /** Newest reflected event time; null means the event horizon is unknown. */
    eventTimestamp: ets,
    sequence: sq,
  }));

/** @experimental This API may change in a breaking way in any release, including patch releases. */
export type PerpsSessionUpdateEvent =
  | PerpsBalanceUpdateEvent
  | PerpsPortfolioUpdateEvent
  | PerpsOrderUpdateEvent
  | PerpsFillUpdateEvent
  | PerpsBuilderFillUpdateEvent
  | PerpsFundingUpdateEvent
  | PerpsDepositUpdateEvent
  | PerpsWithdrawalUpdateEvent
  | PerpsTpSlUpdateEvent
  | PerpsNotificationUpdateEvent;

/**
 * A recovery signal after reconnect, a sequence gap, or dropped notifications.
 * For `reason: 'server'`, `sequence` is the highest dropped notification
 * sequence, not a backfill lower bound. Backfill from the last notification
 * successfully processed and deduplicate by notification id.
 *
 * @experimental This API may change in a breaking way in any release, including patch releases.
 */
export type PerpsResyncEvent =
  | {
      type: 'resync';
      reason: 'reconnect' | 'sequence_gap';
      /** Local recovery has no attested event horizon. */
      eventTimestamp?: never;
      channel?: string;
      sequence?: never;
    }
  | z.infer<typeof PerpsNotificationsResyncFrameSchema>;

/**
 * @experimental This API may change in a breaking way in any release, including patch releases.
 */
export type PerpsSessionEvent = PerpsSessionUpdateEvent | PerpsResyncEvent;
