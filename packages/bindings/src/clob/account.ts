import { z } from 'zod';
import {
  BaseUnitsSchema,
  ClobAssetIdSchema,
  type ConditionId,
  ConditionIdSchema,
  DecimalishSchema,
  type DecimalString,
  DecimalStringSchema,
  EpochLikeToIsoDateTimeStringSchema,
  EpochMillisecondsToIsoDateTimeStringSchema,
  type EvmAddress,
  EvmAddressSchema,
  emptyStringToNull,
  emptyStringToUndefined,
  type IsoDateTimeString,
  OptionalEpochLikeToIsoDateTimeStringSchema,
  type PositionId,
  type TokenId,
  TradeStatusSchema,
  toIsoDateTimeString,
} from '../shared';

function createCursorPageSchema<TItem extends z.ZodTypeAny>(item: TItem) {
  return z
    .object({
      count: z.number(),
      data: z.array(item),
      limit: z.number(),
      next_cursor: z.string(),
    })
    .transform(({ next_cursor, ...rest }) => ({
      ...rest,
      nextCursor: next_cursor,
    }));
}

export const ClosedOnlyModeSchema = z
  .object({
    closed_only: z.boolean(),
  })
  .transform(({ closed_only }) => ({
    closedOnly: closed_only,
  }));

export type ClosedOnlyMode = z.infer<typeof ClosedOnlyModeSchema>;

export type OpenOrder = {
  id: string;
  /** Exchange asset identifier for a CTF token or Polymarket V2 position. */
  assetId: TokenId | PositionId;
  /** @deprecated Use `assetId`. */
  tokenId: TokenId | PositionId;
  /** Condition ID for the market associated with this order. */
  conditionId: ConditionId;
  owner: string;
  makerAddress: string;
  side: string;
  price: DecimalString;
  originalSize: DecimalString;
  sizeMatched: DecimalString;
  outcome: string;
  orderType: string;
  status: string;
  /** @deprecated Use order sizeMatched or account trade records to track fills. May be empty when omitted by the API. */
  associateTrades: string[];
  createdAt: IsoDateTimeString;
  expiresAt?: IsoDateTimeString;
};

export const OpenOrderSchema = z
  .object({
    asset_id: ClobAssetIdSchema,
    associate_trades: z.array(z.string()).default([]),
    created_at: EpochLikeToIsoDateTimeStringSchema,
    expiration: OptionalEpochLikeToIsoDateTimeStringSchema,
    id: z.string(),
    maker_address: z.string(),
    market: ConditionIdSchema,
    order_type: z.string(),
    original_size: DecimalStringSchema,
    outcome: z.string(),
    owner: z.string(),
    price: DecimalStringSchema,
    side: z.string(),
    size_matched: DecimalStringSchema,
    status: z.string(),
  })
  .transform(
    ({
      asset_id,
      associate_trades,
      created_at,
      expiration,
      maker_address,
      market,
      order_type,
      original_size,
      size_matched,
      ...rest
    }) => {
      const transformed = {
        ...rest,
        conditionId: market,
        assetId: asset_id,
        tokenId: asset_id,
        associateTrades: associate_trades,
        createdAt: created_at,
        makerAddress: maker_address,
        orderType: order_type,
        originalSize: original_size,
        sizeMatched: size_matched,
      };

      return expiration === undefined
        ? transformed
        : { ...transformed, expiresAt: expiration };
    },
  ) satisfies z.ZodType<OpenOrder>;

/**
 * A single order looked up by ID. The API answers `null` when no order with that ID
 * belongs to the authenticated account.
 */
export const FetchOrderResponseSchema = OpenOrderSchema.nullable();

export const OpenOrdersPageSchema = createCursorPageSchema(OpenOrderSchema);

export type OpenOrdersPage = z.infer<typeof OpenOrdersPageSchema>;

/** An open order placed by any signer of a Deposit Wallet. */
export type WalletOpenOrder = {
  id: string;
  assetId: TokenId | PositionId;
  conditionId: ConditionId;
  /** API-key identifier when disclosed, or null when withheld. */
  owner: string | null;
  makerAddress: EvmAddress;
  /** Address of the owner or session signer that placed this order. */
  signerAddress: EvmAddress;
  side: string;
  price: DecimalString;
  originalSize: DecimalString;
  sizeMatched: DecimalString;
  outcome: string;
  orderType: string;
  status: string;
  createdAt: IsoDateTimeString;
  expiresAt?: IsoDateTimeString;
};

export const WalletOpenOrderSchema = z
  .object({
    asset_id: ClobAssetIdSchema,
    created_at: EpochLikeToIsoDateTimeStringSchema,
    expiration: OptionalEpochLikeToIsoDateTimeStringSchema,
    id: z.string(),
    maker_address: EvmAddressSchema,
    market: ConditionIdSchema,
    order_type: z.string(),
    original_size: DecimalStringSchema,
    outcome: z.string(),
    owner: z
      .string()
      .nullish()
      .transform((owner) => owner || null),
    price: DecimalStringSchema,
    side: z.string(),
    signer_address: EvmAddressSchema,
    size_matched: DecimalStringSchema,
    status: z.string(),
  })
  .transform(
    ({
      asset_id,
      created_at,
      expiration,
      maker_address,
      market,
      order_type,
      original_size,
      signer_address,
      size_matched,
      ...rest
    }) => {
      const order = {
        ...rest,
        assetId: asset_id,
        conditionId: market,
        createdAt: created_at,
        makerAddress: maker_address,
        orderType: order_type,
        originalSize: original_size,
        signerAddress: signer_address,
        sizeMatched: size_matched,
      };
      return expiration === undefined
        ? order
        : { ...order, expiresAt: expiration };
    },
  ) satisfies z.ZodType<WalletOpenOrder>;

export const WalletOpenOrdersPageSchema = z
  .object({
    data: z.array(WalletOpenOrderSchema),
    next_cursor: z.string(),
  })
  .transform(({ data, next_cursor }) => ({ data, nextCursor: next_cursor }));

export type MakerOrder = {
  assetId: TokenId | PositionId;
  /** @deprecated Use `assetId`. */
  tokenId: TokenId | PositionId;
  feeRateBps: DecimalString | null;
  makerAddress: string;
  matchedAmount: DecimalString;
  orderId: string;
  outcome: string;
  owner: string;
  price: DecimalString;
  side: string;
};

const MakerOrderSchema = z
  .object({
    asset_id: ClobAssetIdSchema,
    // The API serializes a missing maker fee rate as an empty string.
    // Normalize to null so consumers never see '' as a DecimalString. This
    // matches py-sdk, where MakerOrder.fee_rate_bps is nullable.
    fee_rate_bps: z.preprocess(
      emptyStringToNull,
      DecimalStringSchema.nullable(),
    ),
    maker_address: z.string(),
    matched_amount: DecimalStringSchema,
    order_id: z.string(),
    outcome: z.string(),
    owner: z.string(),
    price: DecimalStringSchema,
    side: z.string(),
  })
  .transform(
    ({
      asset_id,
      fee_rate_bps,
      maker_address,
      matched_amount,
      order_id,
      ...rest
    }) => ({
      ...rest,
      assetId: asset_id,
      tokenId: asset_id,
      feeRateBps: fee_rate_bps,
      makerAddress: maker_address,
      matchedAmount: matched_amount,
      orderId: order_id,
    }),
  ) satisfies z.ZodType<MakerOrder>;

export type ClobTrade = {
  id: string;
  /** Exchange asset identifier for a CTF token or Polymarket V2 position. */
  assetId: TokenId | PositionId;
  /** @deprecated Use `assetId`. */
  tokenId: TokenId | PositionId;
  /** Condition ID for the market associated with this trade. */
  conditionId: ConditionId;
  owner: string;
  makerAddress: string;
  takerOrderId: string;
  side: string;
  traderSide: 'TAKER' | 'MAKER';
  price: DecimalString;
  size: DecimalString;
  outcome: string;
  status: string;
  feeRateBps: DecimalString;
  bucketIndex: number;
  /**
   * Transaction hash, or undefined when unavailable (for example, while
   * broadcast is pending or after a failure before broadcast).
   */
  transactionHash: string | undefined;
  makerOrders: MakerOrder[];
  /**
   * Match time with six fractional digits. Microsecond precise when available,
   * otherwise second precise and zero-padded, such as `.000000Z`.
   */
  matchedAt: IsoDateTimeString;
  updatedAt: IsoDateTimeString;
};

// Pads a fallback match time to six fractional digits so it sorts with
// microsecond match times, such as `.000000Z` before `.000042Z`.
function toMicrosecondIsoDateTimeString(
  value: IsoDateTimeString,
): IsoDateTimeString {
  return toIsoDateTimeString(
    value.replace(
      /(?:\.(\d{1,6}))?Z$/,
      (_, fraction: string | undefined) =>
        `.${(fraction ?? '').padEnd(6, '0')}Z`,
    ),
  );
}

export const ClobTradeSchema = z
  .object({
    asset_id: ClobAssetIdSchema,
    bucket_index: z.number(),
    fee_rate_bps: DecimalStringSchema,
    id: z.string(),
    last_update: EpochLikeToIsoDateTimeStringSchema,
    maker_address: z.string(),
    maker_orders: z.array(MakerOrderSchema),
    market: ConditionIdSchema,
    match_time: EpochLikeToIsoDateTimeStringSchema,
    match_time_micro: EpochLikeToIsoDateTimeStringSchema.optional(),
    outcome: z.string(),
    owner: z.string(),
    price: DecimalStringSchema,
    side: z.string(),
    size: DecimalStringSchema,
    status: TradeStatusSchema,
    taker_order_id: z.string(),
    trader_side: z.enum(['TAKER', 'MAKER']),
    transaction_hash: z.preprocess(
      emptyStringToUndefined,
      z.string().optional(),
    ),
  })
  .transform(
    ({
      asset_id,
      bucket_index,
      fee_rate_bps,
      last_update,
      maker_address,
      maker_orders,
      market,
      match_time,
      match_time_micro,
      taker_order_id,
      trader_side,
      transaction_hash,
      ...rest
    }) => ({
      ...rest,
      conditionId: market,
      assetId: asset_id,
      tokenId: asset_id,
      bucketIndex: bucket_index,
      feeRateBps: fee_rate_bps,
      updatedAt: last_update,
      makerAddress: maker_address,
      makerOrders: maker_orders,
      matchedAt: match_time_micro ?? toMicrosecondIsoDateTimeString(match_time),
      takerOrderId: taker_order_id,
      traderSide: trader_side,
      transactionHash: transaction_hash,
    }),
  ) satisfies z.ZodType<ClobTrade>;

export const ClobTradesPageSchema = createCursorPageSchema(ClobTradeSchema);

export type ClobTradesPage = z.infer<typeof ClobTradesPageSchema>;

export enum AssetType {
  COLLATERAL = 'COLLATERAL',
  CONDITIONAL = 'CONDITIONAL',
  CONDITIONAL_V2 = 'CONDITIONAL-V2',
}

export const AssetTypeSchema = z.enum(AssetType);

export const BalanceAllowanceResponseSchema = z.object({
  allowances: z.record(EvmAddressSchema, z.string().transform(BigInt)),
  balance: BaseUnitsSchema,
});

export type BalanceAllowanceResponse = z.infer<
  typeof BalanceAllowanceResponseSchema
>;

export const OrderScoringResponseSchema = z.object({
  scoring: z.boolean(),
});

export type OrderScoringResponse = z.infer<typeof OrderScoringResponseSchema>;

export const OrdersScoringResponseSchema = z.record(z.string(), z.boolean());

export type OrdersScoringResponse = z.infer<typeof OrdersScoringResponseSchema>;

export const UserEarningSchema = z
  .object({
    asset_address: z.string(),
    asset_rate: DecimalishSchema,
    condition_id: ConditionIdSchema,
    date: EpochMillisecondsToIsoDateTimeStringSchema,
    earnings: DecimalishSchema,
    maker_address: z.string(),
  })
  .transform(
    ({ asset_address, asset_rate, condition_id, maker_address, ...rest }) => ({
      ...rest,
      assetAddress: asset_address,
      assetRate: asset_rate,
      conditionId: condition_id,
      makerAddress: maker_address,
    }),
  );

export type UserEarning = z.infer<typeof UserEarningSchema>;

export const UserEarningsPageSchema = createCursorPageSchema(UserEarningSchema);

export type UserEarningsPage = z.infer<typeof UserEarningsPageSchema>;

export const TotalUserEarningSchema = z
  .object({
    asset_address: z.string(),
    asset_rate: DecimalishSchema,
    date: EpochMillisecondsToIsoDateTimeStringSchema,
    earnings: DecimalishSchema,
    maker_address: z.string(),
    native_earnings: DecimalishSchema.optional(),
    sponsored_earnings: DecimalishSchema.optional(),
  })
  .transform(
    ({
      asset_address,
      asset_rate,
      maker_address,
      native_earnings,
      sponsored_earnings,
      ...rest
    }) => ({
      ...rest,
      assetAddress: asset_address,
      assetRate: asset_rate,
      makerAddress: maker_address,
      nativeEarnings: native_earnings,
      sponsoredEarnings: sponsored_earnings,
    }),
  );

export type TotalUserEarning = z.infer<typeof TotalUserEarningSchema>;

export const TotalUserEarningsResponseSchema = z.array(TotalUserEarningSchema);

export type TotalUserEarningsResponse = z.infer<
  typeof TotalUserEarningsResponseSchema
>;

export const RewardsPercentagesSchema = z.record(ConditionIdSchema, z.number());

export type RewardsPercentages = z.infer<typeof RewardsPercentagesSchema>;

export const TokenSchema = z
  .object({
    outcome: z.string(),
    price: DecimalishSchema,
    token_id: ClobAssetIdSchema,
  })
  .transform(({ token_id, ...rest }) => ({
    ...rest,
    assetId: token_id,
    tokenId: token_id,
  })) satisfies z.ZodType<RewardMarketToken>;

type RewardMarketToken = {
  assetId: TokenId | PositionId;
  /** @deprecated Use `assetId`. */
  tokenId: TokenId | PositionId;
  outcome: string;
  price: DecimalString;
};

export const RewardsConfigSchema = z
  .object({
    asset_address: z.string(),
    end_date: EpochMillisecondsToIsoDateTimeStringSchema,
    rate_per_day: DecimalishSchema,
    start_date: EpochMillisecondsToIsoDateTimeStringSchema,
    total_rewards: DecimalishSchema,
  })
  .transform(
    ({ asset_address, end_date, rate_per_day, start_date, total_rewards }) => ({
      assetAddress: asset_address,
      endDate: end_date,
      ratePerDay: rate_per_day,
      startDate: start_date,
      totalRewards: total_rewards,
    }),
  );

export const EarningSchema = z
  .object({
    asset_address: z.string(),
    asset_rate: DecimalishSchema,
    earnings: DecimalishSchema,
  })
  .transform(({ asset_address, asset_rate, ...rest }) => ({
    ...rest,
    assetAddress: asset_address,
    assetRate: asset_rate,
  }));

export const UserRewardsEarningSchema = z
  .object({
    condition_id: ConditionIdSchema,
    earning_percentage: z.number(),
    earnings: z.array(EarningSchema),
    event_slug: z.string(),
    image: z.string(),
    maker_address: z.string(),
    market_competitiveness: z.number(),
    market_slug: z.string(),
    question: z.string(),
    rewards_config: z.array(RewardsConfigSchema),
    rewards_max_spread: z.number(),
    rewards_min_size: DecimalishSchema,
    tokens: z.array(TokenSchema),
  })
  .transform(
    ({
      condition_id,
      earning_percentage,
      event_slug,
      maker_address,
      market_competitiveness,
      market_slug,
      rewards_config,
      rewards_max_spread,
      rewards_min_size,
      ...rest
    }) => ({
      ...rest,
      conditionId: condition_id,
      earningPercentage: earning_percentage,
      eventSlug: event_slug,
      makerAddress: maker_address,
      marketCompetitiveness: market_competitiveness,
      marketSlug: market_slug,
      rewardsConfig: rewards_config,
      rewardsMaxSpread: rewards_max_spread,
      rewardsMinSize: rewards_min_size,
    }),
  ) satisfies z.ZodType<UserRewardsEarning>;

export type UserRewardsEarning = {
  conditionId: ConditionId;
  earningPercentage: number;
  earnings: Array<{
    assetAddress: string;
    assetRate: DecimalString;
    earnings: DecimalString;
  }>;
  eventSlug: string;
  image: string;
  makerAddress: string;
  marketCompetitiveness: number;
  marketSlug: string;
  question: string;
  rewardsConfig: Array<{
    assetAddress: string;
    endDate: IsoDateTimeString;
    ratePerDay: DecimalString;
    startDate: IsoDateTimeString;
    totalRewards: DecimalString;
  }>;
  rewardsMaxSpread: number;
  rewardsMinSize: DecimalString;
  tokens: RewardMarketToken[];
};

export const UserRewardsEarningsPageSchema = createCursorPageSchema(
  UserRewardsEarningSchema,
);

export type UserRewardsEarningsPage = z.infer<
  typeof UserRewardsEarningsPageSchema
>;
