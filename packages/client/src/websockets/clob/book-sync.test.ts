import {
  type DecimalString,
  OrderSide,
  type TokenId,
} from '@polymarket/bindings';
import type { OrderBookSequence } from '@polymarket/bindings/clob';
import type { PriceChange } from '@polymarket/bindings/subscriptions';
import { describe, expect, it } from 'vitest';
import { MarketBookSync } from './book-sync';

const EPOCH_1 = '01950f4b-8b1e-7a00-8000-000000000001';
const EPOCH_2 = '01950f4b-8b1e-7a00-8000-000000000002';
const YES = '111' as TokenId;
const NO = '222' as TokenId;

function pc(
  assetId: TokenId,
  side: OrderSide,
  price: string,
  size: string,
  sequence?: OrderBookSequence,
): PriceChange {
  return {
    assetId,
    tokenId: assetId,
    side,
    price: price as DecimalString,
    size: size as DecimalString,
    bestBid: undefined,
    bestAsk: undefined,
    sequence,
  };
}

describe('MarketBookSync', () => {
  it('starts quiet markets at seq 0 and advances +1 with YES/NO mirror pairs', () => {
    const sync = new MarketBookSync();
    expect(
      sync.applySnapshot({
        assetId: YES,
        bids: [],
        asks: [],
        sequence: { epoch: EPOCH_1, value: 0 },
      }),
    ).toEqual({ kind: 'applied', sequence: { epoch: EPOCH_1, value: 0 } });

    const res = sync.applyPriceChange({
      priceChanges: [
        pc(YES, OrderSide.BUY, '0.45', '10', { epoch: EPOCH_1, value: 1 }),
        pc(NO, OrderSide.SELL, '0.55', '10', { epoch: EPOCH_1, value: 1 }),
      ],
    });
    expect(res).toEqual({
      kind: 'applied',
      sequence: { epoch: EPOCH_1, value: 1 },
    });
    expect(sync.getBook(YES)?.bids).toEqual([{ price: '0.45', size: '10' }]);
    expect(sync.getBook(NO)?.asks).toEqual([{ price: '0.55', size: '10' }]);
  });

  it('buffers deltas, drops <= snapshot.seq, and replays contiguous updates', () => {
    const sync = new MarketBookSync();
    expect(
      sync.applyPriceChange({
        priceChanges: [
          pc(YES, OrderSide.BUY, '0.40', '5', { epoch: EPOCH_1, value: 9 }),
        ],
      }),
    ).toEqual({ kind: 'buffered' });
    expect(
      sync.applyPriceChange({
        priceChanges: [
          pc(YES, OrderSide.BUY, '0.45', '12', { epoch: EPOCH_1, value: 11 }),
        ],
      }),
    ).toEqual({ kind: 'buffered' });

    const res = sync.applySnapshot({
      assetId: YES,
      bids: [{ price: '0.40' as DecimalString, size: '8' as DecimalString }],
      asks: [],
      sequence: { epoch: EPOCH_1, value: 10 },
    });
    expect(res).toEqual({
      kind: 'applied',
      sequence: { epoch: EPOCH_1, value: 11 },
    });
    expect(sync.getBook(YES)?.bids).toEqual([
      { price: '0.40', size: '8' },
      { price: '0.45', size: '12' },
    ]);
  });

  it('returns snapshot_lagged when buffered first delta skips past snapshot.seq + 1', () => {
    const sync = new MarketBookSync();
    sync.applyPriceChange({
      priceChanges: [
        pc(YES, OrderSide.BUY, '0.50', '5', { epoch: EPOCH_1, value: 12 }),
      ],
    });
    const res = sync.applySnapshot({
      assetId: YES,
      bids: [],
      asks: [],
      sequence: { epoch: EPOCH_1, value: 10 },
    });
    expect(res).toEqual({ kind: 'resync', reason: 'snapshot_lagged' });
    expect(sync.synced).toBe(false);
  });

  it('accepts equal-seq trade book frames and requests resync on gap or epoch change', () => {
    const sync = new MarketBookSync();
    sync.applySnapshot({
      assetId: YES,
      bids: [{ price: '0.40' as DecimalString, size: '10' as DecimalString }],
      asks: [],
      sequence: { epoch: EPOCH_1, value: 5 },
    });

    // Trade book frame reusing seq 5
    expect(
      sync.applySnapshot({
        assetId: YES,
        bids: [{ price: '0.40' as DecimalString, size: '4' as DecimalString }],
        asks: [],
        sequence: { epoch: EPOCH_1, value: 5 },
      }),
    ).toEqual({ kind: 'applied', sequence: { epoch: EPOCH_1, value: 5 } });

    // Steady-state gap
    expect(
      sync.applyPriceChange({
        priceChanges: [
          pc(YES, OrderSide.BUY, '0.40', '0', { epoch: EPOCH_1, value: 7 }),
        ],
      }),
    ).toEqual({ kind: 'resync', reason: 'sequence_gap' });

    // Resync via fresh snapshot on new epoch, then detect epoch rollover on delta
    sync.applySnapshot({
      assetId: YES,
      bids: [],
      asks: [],
      sequence: { epoch: EPOCH_1, value: 7 },
    });
    expect(
      sync.applyPriceChange({
        priceChanges: [
          pc(YES, OrderSide.BUY, '0.41', '2', { epoch: EPOCH_2, value: 1 }),
        ],
      }),
    ).toEqual({ kind: 'resync', reason: 'epoch_changed' });
  });
});
