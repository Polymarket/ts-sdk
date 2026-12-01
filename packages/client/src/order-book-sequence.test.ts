import { describe, expect, it } from 'vitest';
import {
  checkOrderBookUpdate,
  OrderBookUpdateAction,
} from './order-book-sequence';

const at = (value: number, epoch = 'epoch-1') => ({ epoch, value });

describe(`Given ${checkOrderBookUpdate.name}`, () => {
  it.each([
    ['the next update', at(5), at(6), OrderBookUpdateAction.Apply],
    [
      'an update the book already reflects',
      at(5),
      at(5),
      OrderBookUpdateAction.Ignore,
    ],
    ['an older update', at(5), at(3), OrderBookUpdateAction.Ignore],
    ['a skipped update', at(5), at(7), OrderBookUpdateAction.Resync],
    ['a new epoch', at(5), at(6, 'epoch-2'), OrderBookUpdateAction.Resync],
    ['an unknown book position', undefined, at(9), OrderBookUpdateAction.Apply],
    ['an unsequenced update', at(5), undefined, OrderBookUpdateAction.Apply],
  ])('when it receives %s', (_, current, update, expected) => {
    expect(checkOrderBookUpdate(current, update)).toBe(expected);
  });
});
