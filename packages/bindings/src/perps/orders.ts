import { z } from 'zod';
import {
  type DecimalString,
  DecimalStringSchema,
  EpochMillisecondsSchema,
  OrderSide,
  toDecimalString,
} from '../shared';
import { PerpsBuilderTermsSchema } from './builders';
import { PerpsChaseIdSchema } from './chases';
import {
  PerpsAssetSchema,
  PerpsClientOrderIdSchema,
  PerpsInstrumentIdSchema,
  PerpsKeysetResponseSchema,
  PerpsOrderIdSchema,
  PerpsSideSchema,
  PerpsTimeInForceSchema,
  PerpsTpSlKindSchema,
  PerpsTpSlScopeSchema,
  PerpsTradeIdSchema,
  PerpsTxHashSchema,
} from './common';

const FeeDecimalSchema = z
  .string()
  .regex(/^-?\d+(?:\.\d+)?$/)
  .pipe(DecimalStringSchema);

// Fees can include rebates. Align decimal scales before adding so large values
// and fractions never pass through floating-point arithmetic.
function totalFee(
  exchangeFee: DecimalString,
  builderFee: DecimalString,
): DecimalString {
  const [exchangeWhole = '0', exchangeFraction = ''] = exchangeFee.split('.');
  const [builderWhole = '0', builderFraction = ''] = builderFee.split('.');
  const scale = Math.max(exchangeFraction.length, builderFraction.length);
  const exchangeUnits = BigInt(
    `${exchangeWhole}${exchangeFraction.padEnd(scale, '0')}`,
  );
  const builderUnits = BigInt(
    `${builderWhole}${builderFraction.padEnd(scale, '0')}`,
  );
  const sum = exchangeUnits + builderUnits;
  const digits = (sum < 0n ? -sum : sum).toString().padStart(scale + 1, '0');
  const fraction = scale === 0 ? '' : digits.slice(-scale).replace(/0+$/, '');
  const whole = scale === 0 ? digits : digits.slice(0, -scale);
  return toDecimalString(
    `${sum < 0n ? '-' : ''}${whole}${fraction ? `.${fraction}` : ''}`,
  );
}

/**
 * @experimental This API may change in a breaking way in any release, including patch releases.
 */
export enum PerpsOrderStatus {
  Accepted = 'accepted',
  Open = 'open',
  Partial = 'partial',
  Filled = 'filled',
  Cancelled = 'cancelled',
  AutoCancelled = 'auto_cancelled',
  PostOnlyRejected = 'post_only_rejected',
  FokUnfilled = 'fok_unfilled',
  IocNoFill = 'ioc_no_fill',
  IocExpired = 'ioc_expired',
  StpCancelled = 'stp_cancelled',
  ZeroQuantity = 'zero_quantity',
  DuplicateOrder = 'duplicate_order',
  OrderNotFound = 'order_not_found',
  OrderAlreadyTerminal = 'order_already_terminal',
  ReduceOnlyInvalid = 'reduce_only_invalid',
  ReduceOnlyExpired = 'reduce_only_expired',
  OrderExpired = 'order_expired',
  SweepCapExceeded = 'sweep_cap_exceeded',
  RestingOrderLimitExceeded = 'resting_order_limit_exceeded',
  BelowMinNotional = 'below_min_notional',
  InstrumentDisabled = 'instrument_disabled',
  InstrumentCloseOnly = 'instrument_close_only',
  InstrumentSettled = 'instrument_settled',
  InsufficientMarginAtFill = 'insufficient_margin_at_fill',
  MarkPriceUnavailable = 'mark_price_unavailable',
  Untriggered = 'untriggered',
  Armed = 'armed',
  Triggered = 'triggered',
  ParentCancelled = 'parent_cancelled',
  PositionClosed = 'position_closed',
  PositionFlipped = 'position_flipped',
  ReduceOnlyInvalidAtTrigger = 'reduce_only_invalid_at_trigger',
  Expired = 'expired',
}

/**
 * @experimental This API may change in a breaking way in any release, including patch releases.
 */
export const PerpsTpSlOrderFieldsSchema = z
  .object({
    kind: PerpsTpSlKindSchema,
    scope: PerpsTpSlScopeSchema,
    trp: DecimalStringSchema,
    parent_oid: PerpsOrderIdSchema.optional(),
    armed_qty: DecimalStringSchema.optional(),
    slip_bps: z.number().int().nonnegative().optional(),
    trail_bps: z.number().int().nonnegative().optional(),
    act: DecimalStringSchema.optional(),
    trail_anchor: DecimalStringSchema.optional(),
    trail_active: z.boolean().optional(),
  })
  .transform((fields) => ({
    kind: fields.kind,
    scope: fields.scope,
    triggerPrice: fields.trp,
    parentOrderId: fields.parent_oid,
    armedQuantity: fields.armed_qty,
    slippageBps: fields.slip_bps,
    trailingBps: fields.trail_bps,
    activationPrice: fields.act,
    trailingAnchor: fields.trail_anchor,
    trailingActive: fields.trail_active,
  }));

/**
 * @experimental This API may change in a breaking way in any release, including patch releases.
 */
export type PerpsTpSlOrderFields = z.infer<typeof PerpsTpSlOrderFieldsSchema>;

/**
 * @experimental This API may change in a breaking way in any release, including patch releases.
 */
export const PerpsOrderStatusSchema = z.enum(PerpsOrderStatus);

/**
 * @experimental This API may change in a breaking way in any release, including patch releases.
 */
export const PerpsCommandStatusSchema = z.enum(['ok', 'err']);

/**
 * Known rejection identifiers returned when a Perps order cancellation fails.
 *
 * The service evolves this set independently of released clients, so
 * cancellation parsing accepts unknown identifiers as plain strings; see
 * {@link PerpsCancelOrderErrorCode}.
 *
 * @experimental This API may change in a breaking way in any release, including patch releases.
 */
export enum PerpsKnownCancelOrderErrorCode {
  OrderUnknown = 'order_unknown',
  OrderNotInOrderbook = 'order_not_in_orderbook',
  OrderInFlight = 'order_in_flight',
  OrderNotPendingEngine = 'order_not_pending_engine',
  OrderNotFound = 'order_not_found',
}

/**
 * A Perps order cancellation rejection identifier. Known identifiers are
 * enumerated in {@link PerpsKnownCancelOrderErrorCode}; newly introduced
 * identifiers flow through as plain strings so they can be handled before a
 * client release that enumerates them.
 *
 * @experimental This API may change in a breaking way in any release, including patch releases.
 */
export type PerpsCancelOrderErrorCode =
  | PerpsKnownCancelOrderErrorCode
  | (string & {});

/**
 * @experimental This API may change in a breaking way in any release, including patch releases.
 */
export const PerpsCancelOrderErrorCodeSchema = z
  .string()
  .min(1)
  .transform((value): PerpsCancelOrderErrorCode => value);

const PerpsAckErrorSchema = z
  .string()
  .min(1)
  .optional()
  .transform(perpsAckError);

/**
 * @experimental This API may change in a breaking way in any release, including patch releases.
 */
export const PerpsCommandAckSchema = z.discriminatedUnion('status', [
  z.object({ status: z.literal('ok') }),
  z.object({
    status: z.literal('err'),
    error: PerpsAckErrorSchema,
  }),
]);

/**
 * @experimental This API may change in a breaking way in any release, including patch releases.
 */
export type PerpsCommandAck = z.infer<typeof PerpsCommandAckSchema>;

/**
 * @experimental This API may change in a breaking way in any release, including patch releases.
 */
export const PerpsPostOrderAckSchema = z
  .object({
    status: PerpsCommandStatusSchema,
    oid: PerpsOrderIdSchema.optional(),
    coid: PerpsClientOrderIdSchema.optional(),
    error: z.string().optional(),
    builder: PerpsBuilderTermsSchema.optional(),
  })
  .transform((ack, ctx) => {
    if (ack.status === 'err') {
      return {
        status: 'err' as const,
        error: perpsAckError(ack.error),
        clientOrderId: ack.coid,
      };
    }

    if (ack.oid === undefined) {
      ctx.addIssue({
        code: 'custom',
        message: 'Expected Perps place order acknowledgement order id.',
      });
      return z.NEVER;
    }

    return {
      status: 'ok' as const,
      orderId: ack.oid,
      clientOrderId: ack.coid,
      ...(ack.builder === undefined ? {} : { builder: ack.builder }),
    };
  });

/**
 * @experimental This API may change in a breaking way in any release, including patch releases.
 */
export type PerpsPostOrderAck = z.infer<typeof PerpsPostOrderAckSchema>;

/**
 * @experimental This API may change in a breaking way in any release, including patch releases.
 */
export const PerpsCancelOrderResultSchema = z
  .discriminatedUnion('status', [
    z.object({
      status: z.literal('ok'),
      oid: PerpsOrderIdSchema.optional(),
      coid: PerpsClientOrderIdSchema.optional(),
    }),
    z.object({
      status: z.literal('err'),
      error: PerpsCancelOrderErrorCodeSchema,
      oid: PerpsOrderIdSchema.optional(),
      coid: PerpsClientOrderIdSchema.optional(),
    }),
  ])
  .transform((ack) => {
    if (ack.status === 'err') {
      return {
        status: 'err' as const,
        error: ack.error,
        orderId: ack.oid,
        clientOrderId: ack.coid,
      };
    }

    return {
      status: 'ok' as const,
      orderId: ack.oid,
      clientOrderId: ack.coid,
    };
  });

/**
 * @experimental This API may change in a breaking way in any release, including patch releases.
 */
export type PerpsCancelOrderResult = z.infer<
  typeof PerpsCancelOrderResultSchema
>;

/**
 * @experimental This API may change in a breaking way in any release, including patch releases.
 */
export const PerpsCancelAllOrdersResponseSchema = z.object({
  status: z.literal('ok'),
});

/**
 * @experimental This API may change in a breaking way in any release, including patch releases.
 */
export type PerpsCancelAllOrdersResponse = z.infer<
  typeof PerpsCancelAllOrdersResponseSchema
>;

/**
 * @experimental This API may change in a breaking way in any release, including patch releases.
 */
export const PerpsUpdateLeverageResultSchema = z
  .object({
    status: z.literal('ok'),
    instrument_id: PerpsInstrumentIdSchema,
    leverage: z.number().int().positive(),
    cross: z.boolean(),
  })
  .transform((result) => ({
    status: result.status,
    instrumentId: result.instrument_id,
    leverage: result.leverage,
    crossMargin: result.cross,
  }));

/**
 * @experimental This API may change in a breaking way in any release, including patch releases.
 */
export type PerpsUpdateLeverageResult = z.infer<
  typeof PerpsUpdateLeverageResultSchema
>;

/**
 * A rejected item in a batch Perps leverage update.
 *
 * @experimental This API may change in a breaking way in any release, including patch releases.
 */
export const PerpsUpdateLeverageRejectionSchema = z
  .object({
    status: z.literal('err'),
    instrument_id: PerpsInstrumentIdSchema,
    error: z.string().optional(),
  })
  .transform((result) => ({
    status: result.status,
    instrumentId: result.instrument_id,
    error: perpsAckError(result.error),
  }));

/**
 * A rejected item in a batch Perps leverage update.
 *
 * @experimental This API may change in a breaking way in any release, including patch releases.
 */
export type PerpsUpdateLeverageRejection = z.infer<
  typeof PerpsUpdateLeverageRejectionSchema
>;

/**
 * The result for one item in a batch Perps leverage update.
 *
 * @experimental This API may change in a breaking way in any release, including patch releases.
 */
export const PerpsUpdateLeverageBatchResultSchema = z.union([
  PerpsUpdateLeverageResultSchema,
  PerpsUpdateLeverageRejectionSchema,
]);

/**
 * The result for one item in a batch Perps leverage update.
 *
 * @experimental This API may change in a breaking way in any release, including patch releases.
 */
export type PerpsUpdateLeverageBatchResult = z.infer<
  typeof PerpsUpdateLeverageBatchResultSchema
>;

function perpsAckError(error: string | undefined): string {
  return error ?? 'Perps command was rejected.';
}

/**
 * @experimental This API may change in a breaking way in any release, including patch releases.
 */
export const PerpsOrderSchema = z
  .object({
    order_id: PerpsOrderIdSchema,
    instrument_id: PerpsInstrumentIdSchema,
    buy: z.boolean(),
    price: DecimalStringSchema,
    quantity: DecimalStringSchema,
    tif: PerpsTimeInForceSchema,
    post_only: z.boolean(),
    ro: z.boolean(),
    status: PerpsOrderStatusSchema,
    resting_quantity: DecimalStringSchema,
    filled_quantity: DecimalStringSchema,
    created_timestamp: EpochMillisecondsSchema,
    updated_timestamp: EpochMillisecondsSchema,
    client_order_id: z.string().optional(),
    chid: PerpsChaseIdSchema.optional(),
    tpsl: PerpsTpSlOrderFieldsSchema.nullish(),
    builder: PerpsBuilderTermsSchema.optional(),
  })
  .transform((order) => ({
    id: order.order_id,
    instrumentId: order.instrument_id,
    side: order.buy ? OrderSide.BUY : OrderSide.SELL,
    price: order.price,
    quantity: order.quantity,
    timeInForce: order.tif,
    postOnly: order.post_only,
    reduceOnly: order.ro,
    status: order.status,
    restingQuantity: order.resting_quantity,
    filledQuantity: order.filled_quantity,
    createdTimestamp: order.created_timestamp,
    updatedTimestamp: order.updated_timestamp,
    clientOrderId: order.client_order_id,
    ...(order.chid === undefined ? {} : { chaseId: order.chid }),
    tpSl: order.tpsl ?? undefined,
    ...(order.builder === undefined ? {} : { builder: order.builder }),
  }));

/**
 * @experimental This API may change in a breaking way in any release, including patch releases.
 */
export type PerpsOrder = z.infer<typeof PerpsOrderSchema>;

/**
 * @experimental This API may change in a breaking way in any release, including patch releases.
 */
export const FetchPerpsOrdersResponseSchema = z.array(PerpsOrderSchema);

/**
 * @experimental This API may change in a breaking way in any release, including patch releases.
 */
export const FetchPerpsOpenOrdersResponseSchema = z.array(PerpsOrderSchema);

/**
 * @experimental This API may change in a breaking way in any release, including patch releases.
 */
export const PerpsOrderUpdateSchema = z
  .object({
    oid: PerpsOrderIdSchema,
    iid: PerpsInstrumentIdSchema,
    buy: z.boolean(),
    p: DecimalStringSchema,
    qty: DecimalStringSchema,
    tif: PerpsTimeInForceSchema,
    po: z.boolean(),
    ro: z.boolean(),
    status: PerpsOrderStatusSchema,
    rest: DecimalStringSchema,
    fill: DecimalStringSchema,
    cts: EpochMillisecondsSchema,
    uts: EpochMillisecondsSchema,
    coid: z.string().optional(),
    chid: PerpsChaseIdSchema.optional(),
    tpsl: PerpsTpSlOrderFieldsSchema.nullish(),
    builder: PerpsBuilderTermsSchema.optional(),
  })
  .transform((order) => ({
    id: order.oid,
    instrumentId: order.iid,
    side: order.buy ? OrderSide.BUY : OrderSide.SELL,
    price: order.p,
    quantity: order.qty,
    timeInForce: order.tif,
    postOnly: order.po,
    reduceOnly: order.ro,
    status: order.status,
    restingQuantity: order.rest,
    filledQuantity: order.fill,
    createdTimestamp: order.cts,
    updatedTimestamp: order.uts,
    clientOrderId: order.coid,
    ...(order.chid === undefined ? {} : { chaseId: order.chid }),
    tpSl: order.tpsl ?? undefined,
    ...(order.builder === undefined ? {} : { builder: order.builder }),
  }));

/**
 * @experimental This API may change in a breaking way in any release, including patch releases.
 */
export enum PerpsLiquidationMethod {
  Market = 'market',
  Backstop = 'backstop',
}

/**
 * Liquidation command context, distinct from the fill's accounting price.
 * @experimental This API may change in a breaking way in any release, including patch releases.
 */
export const PerpsLiquidationDetailsSchema = z
  .object({
    liquidated_user: z.string().optional(),
    mark: z
      .string()
      .regex(/^-?\d+(?:\.\d+)?$/)
      .pipe(DecimalStringSchema),
    method: z.enum(PerpsLiquidationMethod),
  })
  .transform((details) => ({
    ...(details.liquidated_user === undefined
      ? {}
      : { liquidatedUser: details.liquidated_user }),
    mark: details.mark,
    method: details.method,
  }));

/**
 * @experimental This API may change in a breaking way in any release, including patch releases.
 */
export type PerpsLiquidationDetails = z.infer<
  typeof PerpsLiquidationDetailsSchema
>;

/**
 * @experimental This API may change in a breaking way in any release, including patch releases.
 */
export const PerpsAccountFillSchema = z
  .object({
    trade_id: PerpsTradeIdSchema,
    order_id: PerpsOrderIdSchema,
    instrument_id: PerpsInstrumentIdSchema,
    side: PerpsSideSchema,
    settlement: z.boolean().default(false),
    price: DecimalStringSchema,
    quantity: DecimalStringSchema,
    taker: z.boolean(),
    fee: FeeDecimalSchema,
    builder_fee: FeeDecimalSchema.optional(),
    total_fee: FeeDecimalSchema.optional(),
    builder: PerpsBuilderTermsSchema.nullish(),
    fee_asset: PerpsAssetSchema,
    previous_size: DecimalStringSchema,
    previous_entry_price: DecimalStringSchema,
    pnl: DecimalStringSchema,
    liquidation: z.boolean(),
    adl: z.boolean(),
    liquidation_details: PerpsLiquidationDetailsSchema.nullish(),
    timestamp: EpochMillisecondsSchema,
    hash: PerpsTxHashSchema,
  })
  .transform((fill) => ({
    tradeId: fill.trade_id,
    orderId: fill.order_id,
    instrumentId: fill.instrument_id,
    side: fill.side,
    /** True for a position close at instrument settlement; false on older responses. */
    settlement: fill.settlement,
    price: fill.price,
    quantity: fill.quantity,
    taker: fill.taker,
    /** Exchange fee for this fill, excluding any builder fee. */
    fee: fill.fee,
    /** Builder fee charged in addition to `fee`; zero without one. */
    builderFee: fill.builder_fee ?? toDecimalString('0'),
    /** Sum of `fee` and `builderFee`. */
    totalFee:
      fill.total_fee ??
      totalFee(fill.fee, fill.builder_fee ?? toDecimalString('0')),
    ...(fill.builder == null ? {} : { builder: fill.builder }),
    feeAsset: fill.fee_asset,
    previousSize: fill.previous_size,
    previousEntryPrice: fill.previous_entry_price,
    pnl: fill.pnl,
    liquidation: fill.liquidation,
    /** Whether this fill came from auto-deleveraging. */
    adl: fill.adl,
    /** Present for backstop liquidations; ordinary order-book liquidations omit it. */
    liquidationDetails: fill.liquidation_details ?? undefined,
    timestamp: fill.timestamp,
    hash: fill.hash,
  }));

/**
 * @experimental This API may change in a breaking way in any release, including patch releases.
 */
export type PerpsAccountFill = z.infer<typeof PerpsAccountFillSchema>;

/**
 * @experimental This API may change in a breaking way in any release, including patch releases.
 */
export const ListPerpsFillsResponseSchema = PerpsKeysetResponseSchema(
  PerpsAccountFillSchema,
);

/**
 * @experimental This API may change in a breaking way in any release, including patch releases.
 */
export const PerpsAccountFillUpdateSchema = z
  .object({
    tid: PerpsTradeIdSchema,
    oid: PerpsOrderIdSchema,
    iid: PerpsInstrumentIdSchema,
    side: PerpsSideSchema,
    settlement: z.boolean().default(false),
    p: DecimalStringSchema,
    qty: DecimalStringSchema,
    taker: z.boolean(),
    fee: FeeDecimalSchema,
    builder_fee: FeeDecimalSchema.optional(),
    total_fee: FeeDecimalSchema.optional(),
    builder: PerpsBuilderTermsSchema.optional(),
    fea: PerpsAssetSchema,
    psz: DecimalStringSchema,
    pep: DecimalStringSchema,
    pnl: DecimalStringSchema,
    liq: z.boolean(),
    adl: z.boolean(),
    liquidation_details: PerpsLiquidationDetailsSchema.optional(),
    ts: EpochMillisecondsSchema,
    coid: z.string().optional(),
  })
  .transform((fill) => ({
    tradeId: fill.tid,
    orderId: fill.oid,
    instrumentId: fill.iid,
    side: fill.side,
    /** True for a position close at instrument settlement; false on older responses. */
    settlement: fill.settlement,
    price: fill.p,
    quantity: fill.qty,
    taker: fill.taker,
    /** Exchange fee for this fill, excluding any builder fee. */
    fee: fill.fee,
    /** Builder fee charged in addition to `fee`; zero without one. */
    builderFee: fill.builder_fee ?? toDecimalString('0'),
    /** Sum of `fee` and `builderFee`. */
    totalFee:
      fill.total_fee ??
      totalFee(fill.fee, fill.builder_fee ?? toDecimalString('0')),
    ...(fill.builder === undefined ? {} : { builder: fill.builder }),
    feeAsset: fill.fea,
    previousSize: fill.psz,
    previousEntryPrice: fill.pep,
    pnl: fill.pnl,
    liquidation: fill.liq,
    /** Whether this fill came from auto-deleveraging. */
    adl: fill.adl,
    /** Present for backstop liquidations; ordinary order-book liquidations omit it. */
    liquidationDetails: fill.liquidation_details,
    timestamp: fill.ts,
    clientOrderId: fill.coid,
  }));
