import { OrderSide } from '@polymarket/bindings';
import type {
  OrderBook,
  OrderBookLevel,
  OrderBookSequence,
} from '@polymarket/bindings/clob';
import type {
  MarketBookEvent,
  MarketPriceChangeEvent,
  PriceChange,
} from '@polymarket/bindings/subscriptions';

export type BookSyncResyncReason =
  | 'snapshot_lagged'
  | 'sequence_gap'
  | 'epoch_changed';

export type BookSyncResult =
  | { kind: 'buffered' }
  | { kind: 'applied'; sequence?: OrderBookSequence }
  | { kind: 'ignored' }
  | { kind: 'resync'; reason: BookSyncResyncReason };

export type BookSnapshotInput = Pick<
  OrderBook | MarketBookEvent['payload'],
  'assetId' | 'bids' | 'asks' | 'sequence'
>;

export type PriceChangeInput = Pick<
  MarketPriceChangeEvent['payload'],
  'priceChanges'
>;

type SideLevels = Map<string, string>;

type AssetBook = {
  bids: SideLevels;
  asks: SideLevels;
};

/**
 * Synchronizes L2 order books for one market from REST/WS snapshots and
 * `price_change` deltas using `(epoch, seq)` without relying on legacy hashes.
 */
export class MarketBookSync {
  #books = new Map<string, AssetBook>();
  #buffer: PriceChange[][] = [];
  #sequence: OrderBookSequence | undefined;
  #synced = false;

  /** Current applied `(epoch, value)`, if synced with a sequenced snapshot. */
  get sequence(): OrderBookSequence | undefined {
    return this.#sequence;
  }

  /** Whether a snapshot has been applied and the book is live. */
  get synced(): boolean {
    return this.#synced;
  }

  /** Current bid and ask levels for `assetId` (price -> size). */
  getBook(
    assetId: string,
  ): { bids: OrderBookLevel[]; asks: OrderBookLevel[] } | undefined {
    const book = this.#books.get(assetId);
    if (!book) return undefined;
    return {
      bids: [...book.bids.entries()].map(([price, size]) => ({
        price: price as OrderBookLevel['price'],
        size: size as OrderBookLevel['size'],
      })),
      asks: [...book.asks.entries()].map(([price, size]) => ({
        price: price as OrderBookLevel['price'],
        size: size as OrderBookLevel['size'],
      })),
    };
  }

  /** Clear state before resubscribing for a fresh snapshot. */
  reset(): void {
    this.#books.clear();
    this.#buffer = [];
    this.#sequence = undefined;
    this.#synced = false;
  }

  /**
   * Apply a `book` snapshot (initial, REST, or trade-emitted `book` frame).
   *
   * - On initial sync: installs levels, drops buffered `seq <= snapshot.seq`,
   *   and requires `firstApplied.seq === snapshot.seq + 1` (else `snapshot_lagged`).
   * - While synced: accepts equal `seq` (trade `book` frame) or resets to a
   *   newer sequenced `book` frame; epoch changes reset cleanly to the new snapshot.
   */
  applySnapshot(snapshot: BookSnapshotInput): BookSyncResult {
    const seq = snapshot.sequence;

    if (!seq) {
      this.#replaceLevels(snapshot);
      this.#synced = true;
      return { kind: 'applied', sequence: this.#sequence };
    }

    if (this.#synced && this.#sequence) {
      if (
        this.#sequence.epoch === seq.epoch &&
        seq.value < this.#sequence.value
      ) {
        return { kind: 'ignored' };
      }
      this.#replaceLevels(snapshot);
      this.#sequence = { ...seq };
      return { kind: 'applied', sequence: this.#sequence };
    }

    this.#replaceLevels(snapshot);
    this.#sequence = { ...seq };
    this.#synced = true;

    const pending = this.#buffer;
    this.#buffer = [];
    for (const batch of pending) {
      const result = this.#applyBatch(batch, true);
      if (result.kind === 'resync') {
        return result;
      }
    }
    return { kind: 'applied', sequence: this.#sequence };
  }

  /** Apply or buffer a `price_change` payload. */
  applyPriceChange(payload: PriceChangeInput): BookSyncResult {
    if (payload.priceChanges.length === 0) {
      return { kind: 'ignored' };
    }
    if (!this.#synced) {
      this.#buffer.push(payload.priceChanges);
      return { kind: 'buffered' };
    }
    return this.#applyBatch(payload.priceChanges, false);
  }

  #applyBatch(changes: PriceChange[], drainingBuffer: boolean): BookSyncResult {
    const groups = groupBySequence(changes);
    for (const group of groups) {
      const seq = group.sequence;
      if (seq && this.#sequence) {
        if (seq.epoch !== this.#sequence.epoch) {
          this.#synced = false;
          return { kind: 'resync', reason: 'epoch_changed' };
        }
        if (seq.value <= this.#sequence.value) {
          continue;
        }
        if (seq.value !== this.#sequence.value + 1) {
          this.#synced = false;
          return {
            kind: 'resync',
            reason: drainingBuffer ? 'snapshot_lagged' : 'sequence_gap',
          };
        }
        this.#sequence = { ...seq };
      } else if (seq && !this.#sequence) {
        this.#sequence = { ...seq };
      }

      for (const change of group.changes) {
        this.#applyLevel(change);
      }
    }
    return { kind: 'applied', sequence: this.#sequence };
  }

  #replaceLevels(snapshot: BookSnapshotInput): void {
    const bids: SideLevels = new Map();
    for (const level of snapshot.bids) {
      if (!isZeroSize(level.size)) bids.set(level.price, level.size);
    }
    const asks: SideLevels = new Map();
    for (const level of snapshot.asks) {
      if (!isZeroSize(level.size)) asks.set(level.price, level.size);
    }
    this.#books.set(snapshot.assetId, { bids, asks });
  }

  #applyLevel(change: PriceChange): void {
    let book = this.#books.get(change.assetId);
    if (!book) {
      book = { bids: new Map(), asks: new Map() };
      this.#books.set(change.assetId, book);
    }
    const levels = change.side === OrderSide.BUY ? book.bids : book.asks;
    if (isZeroSize(change.size)) {
      levels.delete(change.price);
    } else {
      levels.set(change.price, change.size);
    }
  }
}

function groupBySequence(
  changes: PriceChange[],
): Array<{ sequence: OrderBookSequence | undefined; changes: PriceChange[] }> {
  const groups: Array<{
    sequence: OrderBookSequence | undefined;
    changes: PriceChange[];
  }> = [];
  for (const change of changes) {
    const last = groups.at(-1);
    if (
      last &&
      last.sequence?.epoch === change.sequence?.epoch &&
      last.sequence?.value === change.sequence?.value
    ) {
      last.changes.push(change);
    } else {
      groups.push({ sequence: change.sequence, changes: [change] });
    }
  }
  return groups;
}

function isZeroSize(size: string): boolean {
  return Number(size) === 0;
}
