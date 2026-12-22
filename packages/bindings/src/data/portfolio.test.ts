import { describe, expect, it } from 'vitest';
import { MarketInstrumentKind } from '../gamma/market';
import {
  ComboPositionMarketSchema,
  FetchPortfolioValueResponseSchema,
  FetchUserPnlResponseSchema,
  FetchUserStatsResponseSchema,
  FetchUserVolumeResponseSchema,
  PositionSchema,
} from './portfolio';
import { TokenModule } from './tokens';

const WALLET = `0x${'1'.repeat(40)}`;

const POSITION_PAYLOAD = {
  proxy_wallet: WALLET,
  token_id: '123',
  condition_id: `0x${'2'.repeat(64)}`,
  current_size: 10,
  avg_price: 0.4,
  entry_cost_usdc: 4,
  entry_fees_usdc: 0,
  total_cost_usdc: 4,
  current_price: 0.5,
  current_value: 5,
  total_size: 10,
  realized_pnl: 0,
  unrealized_pnl: 1,
  total_pnl: 1,
  percent_pnl: 25,
  percent_realized_pnl: 0,
  status: 'OPEN',
  redeemable: false,
  mergeable: false,
  negative_risk: false,
  archived: false,
  verified: false,
  last_event_at: 1_700_000_000,
};

describe('PositionSchema', () => {
  it.each([
    'bucket',
    'void',
    'threshold',
  ])('normalizes directional %s metadata on a position', (kind) => {
    const position = PositionSchema.parse({
      ...POSITION_PAYLOAD,
      metadata: {
        module: 'directional',
        module_id: 4,
        instrument: { kind, index: 2, bucket_count: 5 },
      },
    });

    expect(position.metadata).toEqual({
      module: TokenModule.Directional,
      moduleId: 4,
      instrument: { kind, index: 2, bucketCount: 5 },
    });
  });

  it('accepts position rows without metadata or a directional instrument', () => {
    expect(PositionSchema.parse(POSITION_PAYLOAD).metadata).toBeUndefined();
    for (const metadata of [
      { module: 'v1_ctf', module_id: 0 },
      { module: 'directional', module_id: 4 },
    ]) {
      expect(
        PositionSchema.parse({ ...POSITION_PAYLOAD, metadata }).metadata,
      ).toMatchObject({
        module: metadata.module,
        moduleId: metadata.module_id,
      });
    }
  });

  it('rejects a mismatched module ID and an instrument on a non-directional position', () => {
    for (const metadata of [
      { module: 'directional', module_id: 0 },
      {
        module: 'binary',
        module_id: 1,
        instrument: {
          kind: MarketInstrumentKind.Bucket,
          index: 2,
          bucket_count: 5,
        },
      },
    ]) {
      expect(
        PositionSchema.safeParse({ ...POSITION_PAYLOAD, metadata }).success,
      ).toBe(false);
    }
  });
  it.each([
    {
      firstEntry: { first_entry_at: 1_690_000_000 },
      expected: 1_690_000_000_000,
    },
    { firstEntry: { first_entry_at: 0 }, expected: undefined },
    { firstEntry: {}, expected: undefined },
  ])('normalizes first acquisition independently of the last event: $firstEntry', ({
    firstEntry,
    expected,
  }) => {
    const position = PositionSchema.parse({
      ...POSITION_PAYLOAD,
      ...firstEntry,
    });

    expect(position.firstEntryAt).toBe(expected);
    expect(position.lastEventAt).toBe(1_700_000_000_000);
    expect(position).not.toHaveProperty('first_entry_at');
  });
});

describe('FetchPortfolioValueResponseSchema', () => {
  it('normalizes a numeric portfolio value to a decimal string', () => {
    const value = FetchPortfolioValueResponseSchema.parse({
      data: {
        proxy_wallet: WALLET,
        value: 12.3456,
      },
    });

    expect(value).toEqual({ wallet: WALLET, value: '12.3456' });
  });

  it('accepts an already-string decimal value', () => {
    expect(
      FetchPortfolioValueResponseSchema.parse({
        data: {
          proxy_wallet: WALLET,
          value: '12.3456',
        },
      }),
    ).toEqual({ wallet: WALLET, value: '12.3456' });
  });
});

describe('FetchUserStatsResponseSchema', () => {
  it('normalizes profile stats and the latest PnL point', () => {
    const stats = FetchUserStatsResponseSchema.parse({
      data: {
        proxy_wallet: WALLET,
        trades: 42,
        biggest_win: 123.456789,
        views: 7,
        join_date: 1_700_000_000,
        all_time_pnl: userPnlPoint(),
      },
    });

    expect(stats).toMatchObject({
      wallet: WALLET,
      tradedMarketCount: 42,
      biggestWin: '123.456789',
      views: 7,
      joinDate: 1_700_000_000_000,
      allTimePnl: {
        timestamp: 1_700_000_100_000,
        sourceBlock: 12_345,
        realizedMarketPnl: '10.123456',
        realizedLpPnl: '2.5',
        realizedComboPnl: '-1.25',
        realizedPnl: '11.373456',
        unrealizedPnl: null,
        fees: '-0.5',
        feesPaid: '-0.25',
        volume: '1000.123456',
        volumeUsdc: '750.654321',
        tradeCount: 99,
      },
    });
  });

  it('preserves an unknown wallet as null', () => {
    expect(FetchUserStatsResponseSchema.parse({ data: null })).toBeNull();
  });

  it('normalizes omitted optional profile fields to null', () => {
    expect(
      FetchUserStatsResponseSchema.parse({
        data: {
          proxy_wallet: WALLET,
          trades: 0,
          biggest_win: 0,
          views: 0,
        },
      }),
    ).toEqual({
      wallet: WALLET,
      tradedMarketCount: 0,
      biggestWin: '0',
      views: 0,
      joinDate: null,
      allTimePnl: null,
    });
  });
});

describe('FetchUserPnlResponseSchema', () => {
  it('normalizes the series metadata and points', () => {
    expect(
      FetchUserPnlResponseSchema.parse({
        data: {
          proxy_wallet: WALLET,
          interval: '1w',
          fidelity: '3h',
          source_fidelity: '1d',
          points: [userPnlPoint()],
        },
      }),
    ).toMatchObject({
      wallet: WALLET,
      interval: '1w',
      fidelity: '3h',
      sourceFidelity: '1d',
      points: [
        {
          timestamp: 1_700_000_100_000,
          realizedPnl: '11.373456',
          unrealizedPnl: null,
        },
      ],
    });
  });
});

describe('FetchUserVolumeResponseSchema', () => {
  it('normalizes volume amounts to decimal strings', () => {
    expect(
      FetchUserVolumeResponseSchema.parse({
        data: {
          volume: 1000.123456,
          volume_usdc: '750.654321',
          trade_count: 99,
        },
      }),
    ).toEqual({
      volume: '1000.123456',
      volumeUsdc: '750.654321',
      tradeCount: 99,
    });
  });
});

function userPnlPoint() {
  return {
    timestamp: 1_700_000_100,
    source_block: 12_345,
    realized_market_pnl: 10.123456,
    realized_lp_pnl: 2.5,
    realized_combo_pnl: -1.25,
    unrealized_pnl: null,
    fees_refunded: 0.25,
    maker_rebate: 0.1,
    taker_rebate: 0.2,
    reward_income: 1,
    yield_income: 0.5,
    referral_income: 0.25,
    deposits: null,
    withdrawals: null,
    realized_pnl: 11.373456,
    wallet_income: 2.05,
    position_pnl: null,
    settled_pnl: 13.423456,
    economic_pnl: null,
    trade_pnl: 10.873456,
    sponsored_income: 1.75,
    fees: -0.5,
    fees_paid: '-0.25',
    cashflow_net: null,
    volume: 1_000.123456,
    volume_usdc: 750.654321,
    trade_count: 99,
  };
}

describe('ComboPositionMarketSchema', () => {
  it.each([
    2.5,
    null,
  ])('preserves combo display metadata with line %s', (line) => {
    const market = ComboPositionMarketSchema.parse({
      question: 'Will the total exceed 2.5?',
      group_item_title: 'Total goals',
      sports_market_type: 'totals',
      line,
      outcomes: ['Over', 'Under'],
    });
    expect(market).toMatchObject({
      question: 'Will the total exceed 2.5?',
      groupItemTitle: 'Total goals',
      sportsMarketType: 'totals',
      line,
      outcomes: ['Over', 'Under'],
    });
    expect(market).not.toHaveProperty('group_item_title');
    expect(market).not.toHaveProperty('sports_market_type');
  });
});
