import { OrderSide } from '@polymarket/bindings';
import { describe, expect, it } from 'vitest';
import { validatePriceOnTickTable } from './actions/orders/context';
import { UserInputError } from './errors';
import {
  getTickTable,
  isValidPrice,
  nextTick,
  prevTick,
  roundToValidPrice,
} from './tick-table';

// The Python SDK runs the same cases in tests/unit/test_tick_table.py.
const TABLES = {
  tapered_10_90: getTickTable({
    tickSize: 0.001,
    tickTable: {
      ranges: [
        { start: '0', end: '0.1', increment: '0.001' },
        { start: '0.1', end: '0.9', increment: '0.01' },
        { start: '0.9', end: '1', increment: '0.001' },
      ],
    },
  }),
  tapered_4_96: getTickTable({
    tickSize: 0.001,
    tickTable: {
      ranges: [
        { start: '0', end: '0.04', increment: '0.001' },
        { start: '0.04', end: '0.96', increment: '0.01' },
        { start: '0.96', end: '1', increment: '0.001' },
      ],
    },
  }),
  one_range: getTickTable({
    tickSize: 0.001,
    tickTable: { ranges: [{ start: '0', end: '1', increment: '0.001' }] },
  }),
  flat_0_01: getTickTable({ tickSize: 0.01 }),
  flat_0_0025: getTickTable({ tickSize: 0.0025, tickTable: null }),
};

type Case = [
  table: keyof typeof TABLES,
  price: string,
  valid: boolean,
  prev: string | null,
  next: string | null,
  buy: string | null,
  sell: string | null,
];

const CASES: Case[] = [
  ['tapered_10_90', '0', false, null, '0.001', null, '0.001'],
  ['tapered_10_90', '0.0005', false, null, '0.001', null, '0.001'],
  ['tapered_10_90', '0.001', true, null, '0.002', '0.001', '0.001'],
  ['tapered_10_90', '0.053', true, '0.052', '0.054', '0.053', '0.053'],
  ['tapered_10_90', '0.0535', false, '0.053', '0.054', '0.053', '0.054'],
  ['tapered_10_90', '0.099', true, '0.098', '0.1', '0.099', '0.099'],
  ['tapered_10_90', '0.0995', false, '0.099', '0.1', '0.099', '0.1'],
  ['tapered_10_90', '0.1', true, '0.099', '0.11', '0.1', '0.1'],
  ['tapered_10_90', '0.101', false, '0.1', '0.11', '0.1', '0.11'],
  ['tapered_10_90', '0.52', true, '0.51', '0.53', '0.52', '0.52'],
  ['tapered_10_90', '0.523', false, '0.52', '0.53', '0.52', '0.53'],
  ['tapered_10_90', '0.5200001', false, '0.52', '0.53', '0.52', '0.53'],
  ['tapered_10_90', '0.89', true, '0.88', '0.9', '0.89', '0.89'],
  ['tapered_10_90', '0.899', false, '0.89', '0.9', '0.89', '0.9'],
  ['tapered_10_90', '0.9', true, '0.89', '0.901', '0.9', '0.9'],
  ['tapered_10_90', '0.947', true, '0.946', '0.948', '0.947', '0.947'],
  ['tapered_10_90', '0.999', true, '0.998', null, '0.999', '0.999'],
  ['tapered_10_90', '0.9995', false, '0.999', null, '0.999', null],
  ['tapered_10_90', '1', false, '0.999', null, '0.999', null],
  ['tapered_10_90', '1.5', false, '0.999', null, '0.999', null],
  ['tapered_10_90', '-0.1', false, null, '0.001', null, '0.001'],
  ['tapered_4_96', '0.039', true, '0.038', '0.04', '0.039', '0.039'],
  ['tapered_4_96', '0.04', true, '0.039', '0.05', '0.04', '0.04'],
  ['tapered_4_96', '0.053', false, '0.05', '0.06', '0.05', '0.06'],
  ['tapered_4_96', '0.95', true, '0.94', '0.96', '0.95', '0.95'],
  ['tapered_4_96', '0.959', false, '0.95', '0.96', '0.95', '0.96'],
  ['tapered_4_96', '0.96', true, '0.95', '0.961', '0.96', '0.96'],
  ['one_range', '0.001', true, null, '0.002', '0.001', '0.001'],
  ['one_range', '0.1', true, '0.099', '0.101', '0.1', '0.1'],
  ['one_range', '0.523', true, '0.522', '0.524', '0.523', '0.523'],
  ['one_range', '0.5235', false, '0.523', '0.524', '0.523', '0.524'],
  ['one_range', '0.999', true, '0.998', null, '0.999', '0.999'],
  ['flat_0_01', '0.01', true, null, '0.02', '0.01', '0.01'],
  ['flat_0_01', '0.055', false, '0.05', '0.06', '0.05', '0.06'],
  ['flat_0_01', '0.1', true, '0.09', '0.11', '0.1', '0.1'],
  ['flat_0_01', '0.99', true, '0.98', null, '0.99', '0.99'],
  ['flat_0_0025', '0.0025', true, null, '0.005', '0.0025', '0.0025'],
  ['flat_0_0025', '0.501', false, '0.5', '0.5025', '0.5', '0.5025'],
];

describe('tick table helpers', () => {
  it.each(CASES)('%s at %s', (name, price, valid, prev, next, buy, sell) => {
    const table = TABLES[name];

    for (const input of [price, Number(price)]) {
      expect(isValidPrice(input, table)).toBe(valid);
      expect(prevTick(input, table)).toBe(prev);
      expect(nextTick(input, table)).toBe(next);
      expect(roundToValidPrice(input, table, OrderSide.BUY)).toBe(buy);
      expect(roundToValidPrice(input, table, OrderSide.SELL)).toBe(sell);
    }
  });

  it('visits the same valid prices walking up and down', () => {
    for (const [name, count] of [
      ['tapered_10_90', 279],
      ['tapered_4_96', 171],
      ['one_range', 999],
      ['flat_0_01', 99],
    ] as [keyof typeof TABLES, number][]) {
      const table = TABLES[name];
      const up = walk((price) => nextTick(price, table), '0');
      const down = walk((price) => prevTick(price, table), '1');

      expect(up).toHaveLength(count);
      expect(down.reverse()).toEqual(up);
      expect(up.every((price) => isValidPrice(price, table))).toBe(true);
    }
  });

  it('ignores floating-point noise in number prices', () => {
    expect(isValidPrice(0.1 + 0.2, TABLES.tapered_10_90)).toBe(true);
    expect(nextTick(0.1 + 0.2, TABLES.tapered_10_90)).toBe('0.31');
  });

  it('treats a price that is not a number as invalid', () => {
    const table = TABLES.tapered_10_90;

    for (const price of ['', 'abc', Number.NaN]) {
      expect(isValidPrice(price, table)).toBe(false);
      expect(() => nextTick(price, table)).toThrow(UserInputError);
    }
  });

  it('rejects invalid tick sizes and tables', () => {
    for (const tickSize of [0, 0.3, -0.01, 'abc']) {
      expect(() => getTickTable({ tickSize })).toThrow(UserInputError);
    }
    expect(() =>
      getTickTable({ tickSize: 0.01, tickTable: { ranges: [] } }),
    ).toThrow(UserInputError);
  });
});

describe('validatePriceOnTickTable', () => {
  it('accepts exactly the prices isValidPrice accepts', () => {
    for (const [name, price, valid] of CASES) {
      const validate = () =>
        validatePriceOnTickTable(Number(price), TABLES[name]);

      if (valid) {
        expect(validate()).toBe(BigInt(Math.round(Number(price) * 1e6)));
      } else {
        expect(validate).toThrow(UserInputError);
      }
    }
  });

  it('names the tick size at the rejected price', () => {
    expect(() => validatePriceOnTickTable(0.523, TABLES.tapered_10_90)).toThrow(
      '0.523 must be a multiple of 0.01, the tick size from 0.1 to 0.9.',
    );
    expect(() =>
      validatePriceOnTickTable(0.0535, TABLES.tapered_10_90),
    ).toThrow(
      '0.0535 must be a multiple of 0.001, the tick size from 0 to 0.1.',
    );
  });
});

function walk(step: (price: string) => string | null, from: string): string[] {
  const prices: string[] = [];

  for (let price = step(from); price !== null; price = step(price)) {
    prices.push(price);
  }

  return prices;
}
