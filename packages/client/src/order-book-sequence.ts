import type { OrderBookSequence } from '@polymarket/bindings/subscriptions';

export type { OrderBookSequence } from '@polymarket/bindings/subscriptions';

/**
 * How to handle an order book level update.
 */
export enum OrderBookUpdateAction {
  /** Apply the update to the local book. */
  Apply = 'apply',
  /** The local book already reflects the update. */
  Ignore = 'ignore',
  /** Updates were missed. Rebuild the local book from a new snapshot. */
  Resync = 'resync',
}

/**
 * Checks a level update against the position of a local order book.
 *
 * Track the position per asset: set it from each `book` event's `sequence`
 * and from each applied price change's `sequence`. When either position is
 * unknown, the update is applied.
 *
 * @example
 * ```ts
 * const positions = new Map<string, OrderBookSequence | undefined>();
 *
 * for await (const event of handle) {
 *   if (event.type === 'book') {
 *     positions.set(event.payload.assetId, event.payload.sequence);
 *   } else if (event.type === 'price_change') {
 *     for (const change of event.payload.priceChanges) {
 *       const action = checkOrderBookUpdate(
 *         positions.get(change.assetId),
 *         change.sequence,
 *       );
 *
 *       if (action === OrderBookUpdateAction.Apply) {
 *         positions.set(change.assetId, change.sequence);
 *       } else if (action === OrderBookUpdateAction.Resync) {
 *         positions.delete(change.assetId);
 *       }
 *     }
 *   }
 * }
 * ```
 */
export function checkOrderBookUpdate(
  current: OrderBookSequence | undefined,
  update: OrderBookSequence | undefined,
): OrderBookUpdateAction {
  if (current === undefined || update === undefined) {
    return OrderBookUpdateAction.Apply;
  }

  if (current.epoch !== update.epoch) {
    return OrderBookUpdateAction.Resync;
  }

  if (update.value <= current.value) {
    return OrderBookUpdateAction.Ignore;
  }

  return update.value === current.value + 1n
    ? OrderBookUpdateAction.Apply
    : OrderBookUpdateAction.Resync;
}
