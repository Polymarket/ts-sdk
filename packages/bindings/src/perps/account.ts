import { z } from 'zod';
import { DecimalStringSchema, EpochMillisecondsSchema } from '../shared';
import {
  PerpsAssetSchema,
  PerpsEntityIdSchema,
  PerpsFundingPaymentIdSchema,
  PerpsInstrumentIdSchema,
  PerpsKeysetResponseSchema,
  PerpsUint64Schema,
} from './common';
import { decimal, milliseconds, signed128 } from './units';

/**
 * @experimental This API may change in a breaking way in any release, including patch releases.
 */
export const PerpsBalanceSchema = z.object({
  asset: PerpsAssetSchema,
  balance: DecimalStringSchema,
  value: DecimalStringSchema,
});

/**
 * @experimental This API may change in a breaking way in any release, including patch releases.
 */
export type PerpsBalance = z.infer<typeof PerpsBalanceSchema>;

/**
 * @experimental This API may change in a breaking way in any release, including patch releases.
 */
export const FetchPerpsBalancesResponseSchema = z.array(PerpsBalanceSchema);

/**
 * @experimental This API may change in a breaking way in any release, including patch releases.
 */
export const PerpsAccountStatsSchema = z
  .object({
    volume_7d: DecimalStringSchema,
    taker_volume_7d: DecimalStringSchema,
    maker_volume_7d: DecimalStringSchema,
    account_maker_share_7d: DecimalStringSchema,
    entity_maker_share_7d: DecimalStringSchema.optional(),
    entity_id: PerpsEntityIdSchema.optional(),
    entity_name: z.string().min(1).optional(),
  })
  .transform((stats) => ({
    volume7d: stats.volume_7d,
    takerVolume7d: stats.taker_volume_7d,
    makerVolume7d: stats.maker_volume_7d,
    accountMakerShare7d: stats.account_maker_share_7d,
    entityMakerShare7d: stats.entity_maker_share_7d,
    entityId: stats.entity_id,
    entityName: stats.entity_name,
  }));

/**
 * @experimental This API may change in a breaking way in any release, including patch releases.
 */
export type PerpsAccountStats = z.infer<typeof PerpsAccountStatsSchema>;

/**
 * @experimental This API may change in a breaking way in any release, including patch releases.
 */
export const FetchPerpsAccountStatsResponseSchema = PerpsAccountStatsSchema;

/**
 * @experimental This API may change in a breaking way in any release, including patch releases.
 */
export const PerpsPortfolioPositionSchema = z
  .object({
    instrument_id: PerpsInstrumentIdSchema,
    symbol: z.string().min(1),
    size: DecimalStringSchema,
    entry_price: DecimalStringSchema,
    leverage: z.number().int().positive(),
    cross: z.boolean(),
    initial_margin: DecimalStringSchema,
    maintenance_margin: DecimalStringSchema,
    position_value: DecimalStringSchema,
    liquidation_price: DecimalStringSchema.nullable(),
    unrealized_pnl: DecimalStringSchema,
    return_on_equity: DecimalStringSchema,
    cumulative_funding: DecimalStringSchema,
    adl_index: z.preprocess(
      (tier) =>
        typeof tier === 'string' && /^[0-3]$/.test(tier) ? Number(tier) : tier,
      z
        .union([z.literal(0), z.literal(1), z.literal(2), z.literal(3)])
        .nullable(),
    ),
  })
  .transform((position) => ({
    instrumentId: position.instrument_id,
    symbol: position.symbol,
    size: position.size,
    entryPrice: position.entry_price,
    leverage: position.leverage,
    cross: position.cross,
    initialMargin: position.initial_margin,
    maintenanceMargin: position.maintenance_margin,
    positionValue: position.position_value,
    /** Null when the liquidation price is unavailable for this position. */
    liquidationPrice: position.liquidation_price,
    unrealizedPnl: position.unrealized_pnl,
    returnOnEquity: position.return_on_equity,
    cumulativeFunding: position.cumulative_funding,
    /** Auto-deleveraging risk tier. Higher values indicate higher risk. Null when unavailable. */
    adlIndex: position.adl_index,
  }));

/**
 * @experimental This API may change in a breaking way in any release, including patch releases.
 */
export type PerpsPortfolioPosition = z.infer<
  typeof PerpsPortfolioPositionSchema
>;

/**
 * @experimental This API may change in a breaking way in any release, including patch releases.
 */
export const PerpsMarginSummarySchema = z.object({
  totalAccountValue: DecimalStringSchema,
  availableOrderMargin: DecimalStringSchema,
  totalInitialMargin: DecimalStringSchema,
  totalMaintenanceMargin: DecimalStringSchema,
  totalPositionValue: DecimalStringSchema,
});

/**
 * @experimental This API may change in a breaking way in any release, including patch releases.
 */
export type PerpsMarginSummary = z.infer<typeof PerpsMarginSummarySchema>;

const RawPerpsMarginSummarySchema = z
  .object({
    total_account_value: DecimalStringSchema,
    available_order_margin: DecimalStringSchema,
    total_initial_margin: DecimalStringSchema,
    total_maintenance_margin: DecimalStringSchema,
    total_position_value: DecimalStringSchema,
  })
  .transform((margin) => ({
    totalAccountValue: margin.total_account_value,
    availableOrderMargin: margin.available_order_margin,
    totalInitialMargin: margin.total_initial_margin,
    totalMaintenanceMargin: margin.total_maintenance_margin,
    totalPositionValue: margin.total_position_value,
  }));

/**
 * @experimental This API may change in a breaking way in any release, including patch releases.
 */
export const PerpsPortfolioSchema = z
  .object({
    positions: z.array(PerpsPortfolioPositionSchema),
    margin: RawPerpsMarginSummarySchema,
    withdrawable: DecimalStringSchema,
    in_liquidation: z.boolean(),
    fee_tier: z.number().int(),
    timestamp: EpochMillisecondsSchema,
  })
  .transform((portfolio) => ({
    positions: portfolio.positions,
    margin: portfolio.margin,
    withdrawable: portfolio.withdrawable,
    inLiquidation: portfolio.in_liquidation,
    /** Zero-based index into the perpetual fee schedule's tiers. */
    feeTier: portfolio.fee_tier,
    timestamp: portfolio.timestamp,
  }));

/**
 * @experimental This API may change in a breaking way in any release, including patch releases.
 */
export type PerpsPortfolio = z.infer<typeof PerpsPortfolioSchema>;

/**
 * @experimental This API may change in a breaking way in any release, including patch releases.
 */
export const FetchPerpsPortfolioResponseSchema = PerpsPortfolioSchema;

/**
 * @experimental This API may change in a breaking way in any release, including patch releases.
 */
export const PerpsAccountFundingPaymentSchema = z
  .object({
    id: PerpsFundingPaymentIdSchema,
    instrument_id: PerpsInstrumentIdSchema,
    size: DecimalStringSchema,
    funding_rate: DecimalStringSchema,
    funding_asset: PerpsAssetSchema,
    funding: DecimalStringSchema,
    timestamp: EpochMillisecondsSchema,
  })
  .transform((funding) => ({
    id: funding.id,
    instrumentId: funding.instrument_id,
    size: funding.size,
    fundingRate: funding.funding_rate,
    fundingAsset: funding.funding_asset,
    funding: funding.funding,
    timestamp: funding.timestamp,
  }));

/**
 * @experimental This API may change in a breaking way in any release, including patch releases.
 */
export type PerpsAccountFundingPayment = z.infer<
  typeof PerpsAccountFundingPaymentSchema
>;

/**
 * @experimental This API may change in a breaking way in any release, including patch releases.
 */
export const PerpsFundingPeriodPaymentSchema = z
  .object({
    kind: z.literal('payment'),
    id: PerpsFundingPaymentIdSchema,
    period_id: PerpsUint64Schema,
    instrument_id: PerpsInstrumentIdSchema,
    timestamp_ns: PerpsUint64Schema,
    size: DecimalStringSchema,
    asset: PerpsAssetSchema,
    rate_nano: signed128,
    payment_atoms: signed128,
  })
  .transform((row) => ({
    id: row.id,
    periodId: row.period_id,
    instrumentId: row.instrument_id,
    timestamp: milliseconds(row.timestamp_ns),
    size: row.size,
    fundingAsset: row.asset,
    periodRate: decimal(row.rate_nano, 9),
    funding: decimal(row.payment_atoms, 6),
  }));

/** @experimental This API may change in a breaking way in any release, including patch releases. */
export type PerpsFundingPeriodPayment = z.infer<
  typeof PerpsFundingPeriodPaymentSchema
>;

/** @experimental This API may change in a breaking way in any release, including patch releases. */
export const ListPerpsFundingPaymentsResponseSchema = PerpsKeysetResponseSchema(
  PerpsFundingPeriodPaymentSchema,
);

/**
 * @experimental This API may change in a breaking way in any release, including patch releases.
 */
export const PerpsAccountConfigSchema = z
  .object({
    instrument_id: PerpsInstrumentIdSchema,
    leverage: z.number().int().positive(),
    cross: z.boolean(),
  })
  .transform((config) => ({
    instrumentId: config.instrument_id,
    leverage: config.leverage,
    cross: config.cross,
  }));

/**
 * @experimental This API may change in a breaking way in any release, including patch releases.
 */
export type PerpsAccountConfig = z.infer<typeof PerpsAccountConfigSchema>;

/**
 * @experimental This API may change in a breaking way in any release, including patch releases.
 */
export const FetchPerpsAccountConfigResponseSchema = z.array(
  PerpsAccountConfigSchema,
);

function portfolioSeries<M extends string, T extends z.ZodType>(
  metric: M,
  item: T,
) {
  return z
    .discriminatedUnion('more', [
      z.object({
        metric: z.literal(metric),
        data: z.array(item),
        more: z.literal(false),
      }),
      z.object({
        metric: z.literal(metric),
        data: z.array(item),
        more: z.literal(true),
        next_cursor: z.string().min(1),
      }),
    ])
    .transform((page) =>
      page.more
        ? { data: page.data, more: page.more, cursor: page.next_cursor }
        : { data: page.data, more: page.more },
    );
}

/**
 * @experimental This API may change in a breaking way in any release, including patch releases.
 */
export const PerpsEquityPointSchema = z
  .object({ timestamp_ns: PerpsUint64Schema, equity: DecimalStringSchema })
  .transform((row) => ({
    timestamp: milliseconds(row.timestamp_ns),
    equity: row.equity,
  }));

/**
 * @experimental This API may change in a breaking way in any release, including patch releases.
 */
export type PerpsEquityPoint = z.infer<typeof PerpsEquityPointSchema>;

/**
 * @experimental This API may change in a breaking way in any release, including patch releases.
 */
export const ListPerpsEquityHistoryResponseSchema = portfolioSeries(
  'equity',
  PerpsEquityPointSchema,
);

/**
 * @experimental This API may change in a breaking way in any release, including patch releases.
 */
export const PerpsPnlPointSchema = z
  .object({ timestamp_ns: PerpsUint64Schema, net: DecimalStringSchema })
  .transform((row) => ({
    timestamp: milliseconds(row.timestamp_ns),
    pnl: row.net,
  }));

/**
 * @experimental This API may change in a breaking way in any release, including patch releases.
 */
export type PerpsPnlPoint = z.infer<typeof PerpsPnlPointSchema>;

/**
 * @experimental This API may change in a breaking way in any release, including patch releases.
 */
export const ListPerpsPnlHistoryResponseSchema = portfolioSeries(
  'realized_pnl',
  PerpsPnlPointSchema,
);
