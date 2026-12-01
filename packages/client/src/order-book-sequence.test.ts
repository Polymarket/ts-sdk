import { describe, expect, it } from 'vitest';
import {
  checkOrderBookUpdate,
  OrderBookUpdateAction,
} from './order-book-sequence';

const at = (value: bigint, epoch = 'epoch-1') => ({ epoch, value });

describe(`Given ${checkOrderBookUpdate.name}`, () => {
  it.each([
    ['the next update', at(5n), at(6n), OrderBookUpdateAction.Apply],
    [
      'an update the book already reflects',
      at(5n),
      at(5n),
      OrderBookUpdateAction.Ignore,
    ],
    ['an older update', at(5n), at(3n), OrderBookUpdateAction.Ignore],
    ['a skipped update', at(5n), at(7n), OrderBookUpdateAction.Resync],
    ['a new epoch', at(5n), at(6n, 'epoch-2'), OrderBookUpdateAction.Resync],
    [
      'an unknown book position',
      undefined,
      at(9n),
      OrderBookUpdateAction.Apply,
    ],
    ['an unsequenced update', at(5n), undefined, OrderBookUpdateAction.Apply],
  ])('when it receives %s', (_, current, update, expected) => {
    expect(checkOrderBookUpdate(current, update)).toBe(expected);
  });
});
