import { describe, expect, it } from 'vitest';
import { MarketInfoSchema, TickSizeSchema } from './clob';
import { MarketSchema } from './gamma';
import { MarketEventSchema } from './subscriptions';
import { TickTableSchema } from './tick-table';

type Range = [start: string, end: string, increment: string];

function parse(ranges: Range[]) {
  return TickTableSchema.safeParse({
    ranges: ranges.map(([start, end, increment]) => ({
      start,
      end,
      increment,
    })),
  });
}

// The Python SDK runs the same cases in tests/unit/test_tick_table.py.
describe('TickTableSchema', () => {
  it.each([
    [
      'tapered_10_90',
      [
        ['0', '0.1', '0.001'],
        ['0.1', '0.9', '0.01'],
        ['0.9', '1', '0.001'],
      ],
    ],
    [
      'tapered_4_96',
      [
        ['0', '0.04', '0.001'],
        ['0.04', '0.96', '0.01'],
        ['0.96', '1', '0.001'],
      ],
    ],
    ['one range', [['0', '1', '0.001']]],
  ] as [string, Range[]][])('accepts %s', (_name, ranges) => {
    expect(parse(ranges).success).toBe(true);
  });

  it.each([
    ['no ranges', []],
    [
      'nine ranges',
      [
        ['0', '0.1', '0.01'],
        ['0.1', '0.2', '0.02'],
        ['0.2', '0.3', '0.01'],
        ['0.3', '0.4', '0.02'],
        ['0.4', '0.6', '0.01'],
        ['0.6', '0.7', '0.02'],
        ['0.7', '0.8', '0.01'],
        ['0.8', '0.9', '0.02'],
        ['0.9', '1', '0.01'],
      ],
    ],
    ['a start above 0', [['0.1', '1', '0.01']]],
    ['an end below 1', [['0', '0.9', '0.01']]],
    [
      'a gap',
      [
        ['0', '0.1', '0.001'],
        ['0.2', '0.8', '0.01'],
        ['0.9', '1', '0.001'],
      ],
    ],
    [
      'an overlap',
      [
        ['0', '0.2', '0.001'],
        ['0.1', '0.9', '0.01'],
        ['0.8', '1', '0.001'],
      ],
    ],
    [
      'ranges out of order',
      [
        ['0.9', '1', '0.001'],
        ['0.1', '0.9', '0.01'],
        ['0', '0.1', '0.001'],
      ],
    ],
    ['a zero increment', [['0', '1', '0']]],
    ['an increment that does not divide 1', [['0', '1', '0.03']]],
    [
      'an edge off the neighbouring increment',
      [
        ['0', '0.105', '0.001'],
        ['0.105', '0.895', '0.01'],
        ['0.895', '1', '0.001'],
      ],
    ],
    [
      'increments that do not nest',
      [
        ['0', '0.1', '0.02'],
        ['0.1', '0.9', '0.05'],
        ['0.9', '1', '0.02'],
      ],
    ],
    [
      'equal neighbouring increments',
      [
        ['0', '0.5', '0.01'],
        ['0.5', '1', '0.01'],
      ],
    ],
    [
      'an asymmetric table',
      [
        ['0', '0.1', '0.001'],
        ['0.1', '1', '0.01'],
      ],
    ],
    ['a negative increment', [['0', '1', '-0.01']]],
    ['text that is not a decimal', [['0', '1', 'abc']]],
    ['more than six decimals', [['0', '1', '0.0000001']]],
  ] as [string, Range[]][])('rejects %s', (_name, ranges) => {
    expect(parse(ranges).success).toBe(false);
  });
});

describe('market data with a tick table', () => {
  const tickTable = {
    ranges: [
      { start: '0', end: '0.1', increment: '0.001' },
      { start: '0.1', end: '0.9', increment: '0.01' },
      { start: '0.9', end: '1', increment: '0.001' },
    ],
  };
  const conditionId = `0x${'ab'.repeat(32)}`;

  function parseEverywhere(table: unknown) {
    const snakeCase = table === undefined ? {} : { tick_table: table };
    const camelCase = table === undefined ? {} : { tickTable: table };
    const tickSizeChange = MarketEventSchema.parse({
      event_type: 'tick_size_change',
      market: conditionId,
      asset_id: '123',
      old_tick_size: '0.001',
      new_tick_size: '0.001',
      ...snakeCase,
    });
    const newMarket = MarketEventSchema.parse({
      event_type: 'new_market',
      id: '1',
      market: conditionId,
      order_price_min_tick_size: '0.001',
      ...snakeCase,
    });

    return [
      TickSizeSchema.parse({ minimum_tick_size: 0.001, ...snakeCase })
        .tickTable,
      MarketInfoSchema.parse({ mts: 0.001, t: [], ...snakeCase }).tickTable,
      MarketSchema.parse({
        id: '1',
        outcomes: '["Yes", "No"]',
        orderPriceMinTickSize: 0.001,
        ...camelCase,
      }).trading.tickTable,
      tickSizeChange.type === 'tick_size_change' &&
        tickSizeChange.payload.tickTable,
      newMarket.type === 'new_market' && newMarket.payload.tickTable,
    ];
  }

  it('exposes the table wherever a tick size is exposed', () => {
    expect(parseEverywhere(tickTable)).toEqual(Array(5).fill(tickTable));
  });

  it('accepts a missing or null table', () => {
    expect(parseEverywhere(undefined)).toEqual(Array(5).fill(undefined));
    expect(parseEverywhere(null)).toEqual(Array(5).fill(null));
  });
});
