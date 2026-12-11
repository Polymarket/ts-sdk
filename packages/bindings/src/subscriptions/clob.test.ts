import { describe, expect, it } from 'vitest';
import { MarketEventSchema, TradeStatus, UserEventSchema } from './clob';

const CONDITION_ID = `0x${'ab'.repeat(32)}`;

describe('UserEventSchema', () => {
  const orderCancellation = (status: string) => ({
    asset_id: '1',
    event_type: 'order',
    id: '0x01',
    market: CONDITION_ID,
    original_size: '5',
    owner: 'owner-1',
    price: '0.5',
    side: 'BUY',
    size_matched: '0',
    status,
    timestamp: '1710000000000',
    type: 'CANCELLATION',
  });

  it.each([
    'CANCELED',
    'INVALID',
    'CANCELED_MARKET_RESOLVED',
    "CANCELED_order couldn't be fully filled. FOK orders are fully filled or killed.",
  ])('accepts order cancellations with status %s', (status) => {
    const result = UserEventSchema.safeParse(orderCancellation(status));

    expect(result.success).toBe(true);
    expect(result.data?.payload).toMatchObject({ status });
  });

  it('still rejects an unknown order status', () => {
    const result = UserEventSchema.safeParse(orderCancellation('NOT_A_STATUS'));

    expect(result.success).toBe(false);
  });

  it('accepts short trade statuses from the user websocket and normalizes them', () => {
    const result = UserEventSchema.safeParse({
      asset_id: '1',
      event_type: 'trade',
      fee_rate_bps: '0',
      id: 'trade-1',
      last_update: '1710000000',
      maker_address: '0x0000000000000000000000000000000000000001',
      market: CONDITION_ID,
      match_time: '1710000000',
      owner: 'owner-1',
      price: '0.5',
      side: 'BUY',
      size: '1',
      status: 'CONFIRMED',
      taker_order_id: 'order-1',
      timestamp: '1710000000000',
      trade_owner: 'owner-1',
      type: 'TRADE',
    });

    expect(result.success).toBe(true);

    if (!result.success) {
      throw result.error;
    }

    expect(result.data).toMatchObject({
      payload: {
        assetId: '1',
        conditionId: CONDITION_ID,
        status: TradeStatus.Confirmed,
        tokenId: '1',
      },
      topic: 'user',
      type: 'trade',
    });
  });

  it.each([
    ['MATCHED', TradeStatus.Matched],
    ['CONFIRMED', TradeStatus.Confirmed],
  ])('prefers match_time_micro for matchedAt on a %s trade', (status, expectedStatus) => {
    const result = UserEventSchema.safeParse({
      asset_id: '1',
      event_type: 'trade',
      fee_rate_bps: '0',
      id: 'trade-micro',
      last_update: '1710000001',
      market: CONDITION_ID,
      match_time: '1710000000',
      match_time_micro: '1710000000123456',
      owner: 'owner-1',
      price: '0.5',
      side: 'BUY',
      size: '1',
      status,
      taker_order_id: 'order-micro',
      timestamp: '1710000000000',
      type: 'TRADE',
    });

    if (!result.success) {
      throw result.error;
    }

    expect(result.data).toMatchObject({
      payload: {
        matchedAt: '2024-03-09T16:00:00.123456Z',
        status: expectedStatus,
        updatedAt: '2024-03-09T16:00:01.000Z',
      },
      type: 'trade',
    });
  });

  it('zero-pads the match_time fallback for matchedAt to six digits', () => {
    const result = UserEventSchema.safeParse({
      asset_id: '1',
      event_type: 'trade',
      id: 'trade-seconds',
      market: CONDITION_ID,
      matchtime: '1710000000',
      owner: 'owner-1',
      price: '0.5',
      side: 'BUY',
      size: '1',
      status: 'MATCHED',
      taker_order_id: 'order-seconds',
      timestamp: '1710000000000',
      type: 'TRADE',
    });

    if (!result.success) {
      throw result.error;
    }

    expect(result.data).toMatchObject({
      payload: { matchedAt: '2024-03-09T16:00:00.000000Z' },
      type: 'trade',
    });
  });

  it('still accepts prefixed trade statuses', () => {
    const result = UserEventSchema.safeParse({
      asset_id: '1',
      event_type: 'trade',
      fee_rate_bps: '0',
      id: 'trade-2',
      last_update: '1710000000',
      maker_address: '0x0000000000000000000000000000000000000001',
      market: CONDITION_ID,
      match_time: '1710000000',
      owner: 'owner-1',
      price: '0.5',
      side: 'BUY',
      size: '1',
      status: TradeStatus.Matched,
      taker_order_id: 'order-2',
      timestamp: '1710000000001',
      trade_owner: 'owner-1',
      type: 'TRADE',
    });

    expect(result.success).toBe(true);
  });

  it('normalizes empty-string fee_rate_bps to null on trades and maker orders', () => {
    const result = UserEventSchema.safeParse({
      asset_id: '1',
      event_type: 'trade',
      fee_rate_bps: '',
      id: 'trade-3',
      last_update: '1710000000',
      maker_address: '0x0000000000000000000000000000000000000001',
      maker_orders: [
        {
          asset_id: '1',
          fee_rate_bps: '',
          matched_amount: '10',
          order_id: 'order-4',
          owner: 'owner-2',
          price: '0.5',
          side: 'SELL',
        },
      ],
      market: CONDITION_ID,
      match_time: '1710000000',
      owner: 'owner-1',
      price: '0.5',
      side: 'BUY',
      size: '1',
      status: 'CONFIRMED',
      taker_order_id: 'order-3',
      timestamp: '1710000000002',
      trade_owner: 'owner-1',
      type: 'TRADE',
    });

    expect(result.success).toBe(true);

    if (!result.success) {
      throw result.error;
    }

    expect(result.data).toMatchObject({
      payload: {
        feeRateBps: null,
        makerOrders: [{ feeRateBps: null }],
      },
    });
  });
});

describe('MarketEventSchema', () => {
  const NEW_MARKET = {
    event_type: 'new_market',
    id: '5290391',
    market: CONDITION_ID,
    assets_ids: ['1', '2'],
    outcomes: ['Over', 'Under'],
    timestamp: '1791133357388',
  };

  it('normalizes a space-separated game_start_time to ISO 8601', () => {
    const result = MarketEventSchema.safeParse({
      ...NEW_MARKET,
      game_start_time: '2026-10-17 23:30:00+00',
    });

    expect(result.success).toBe(true);

    if (!result.success) {
      throw result.error;
    }

    expect(result.data).toMatchObject({
      payload: { gameStartTime: '2026-10-17T23:30:00.000Z' },
    });
  });

  it('keeps an ISO 8601 game_start_time unchanged', () => {
    const result = MarketEventSchema.safeParse({
      ...NEW_MARKET,
      game_start_time: '2024-01-15T19:00:00Z',
    });

    expect(result.success).toBe(true);

    if (!result.success) {
      throw result.error;
    }

    expect(result.data).toMatchObject({
      payload: { gameStartTime: '2024-01-15T19:00:00Z' },
    });
  });

  it('normalizes an empty game_start_time to null', () => {
    const result = MarketEventSchema.safeParse({
      ...NEW_MARKET,
      game_start_time: '',
    });

    expect(result.success).toBe(true);

    if (!result.success) {
      throw result.error;
    }

    expect(result.data).toMatchObject({ payload: { gameStartTime: null } });
  });

  it('normalizes empty-string best_bid and best_ask to null on price changes', () => {
    const result = MarketEventSchema.safeParse({
      event_type: 'price_change',
      market: CONDITION_ID,
      price_changes: [
        {
          asset_id: '1',
          best_ask: '',
          best_bid: '',
          hash: 'b'.repeat(40),
          price: '0.5',
          side: 'BUY',
          size: '10',
        },
      ],
      timestamp: '1710000000000',
    });

    expect(result.success).toBe(true);

    if (!result.success) {
      throw result.error;
    }

    expect(result.data).toMatchObject({
      payload: {
        conditionId: CONDITION_ID,
        priceChanges: [
          { assetId: '1', bestAsk: null, bestBid: null, tokenId: '1' },
        ],
      },
    });
  });

  it('exposes the book sequence on book and price change events', () => {
    const epoch = '6f9619ff-8b86-4d01-b42d-00c04fc964ff';
    const book = MarketEventSchema.parse({
      asks: [],
      asset_id: '1',
      bids: [],
      event_type: 'book',
      hash: '',
      seq: '7',
      market: CONDITION_ID,
      epoch: epoch,
    });
    const priceChange = MarketEventSchema.parse({
      event_type: 'price_change',
      market: CONDITION_ID,
      price_changes: [
        {
          asset_id: '1',
          best_ask: '0.6',
          best_bid: '0.4',
          hash: '',
          seq: '8',
          price: '0.5',
          epoch: epoch,
          side: 'BUY',
          size: '10',
        },
      ],
    });

    expect(book).toMatchObject({
      payload: { sequence: { epoch, value: 7 } },
    });
    expect(priceChange).toMatchObject({
      payload: { priceChanges: [{ sequence: { epoch, value: 8 } }] },
    });
  });

  it('keeps a book hash on book and price change events and drops a missing one', () => {
    const hash = 'c'.repeat(40);
    const book = MarketEventSchema.parse({
      asks: [],
      asset_id: '1',
      bids: [],
      event_type: 'book',
      hash,
      market: CONDITION_ID,
    });
    const priceChange = MarketEventSchema.parse({
      event_type: 'price_change',
      market: CONDITION_ID,
      price_changes: [
        { asset_id: '1', hash, price: '0.5', side: 'BUY', size: '10' },
        { asset_id: '1', hash: null, price: '0.5', side: 'BUY', size: '10' },
      ],
    });

    expect(book).toMatchObject({ payload: { hash } });
    if (priceChange.type !== 'price_change')
      throw new Error('expected price_change');
    expect(priceChange.payload.priceChanges[0]).toMatchObject({ hash });
    expect(priceChange.payload.priceChanges[1]?.hash).toBeUndefined();
  });

  it('reads a book sequence sent as a JSON integer', () => {
    // A frame can carry its own top-level `sequence` counter; only `epoch` and
    // `seq` give the book position.
    const book = MarketEventSchema.parse({
      asks: [],
      asset_id: '1',
      bids: [],
      event_index: 0,
      event_type: 'book',
      item_index: 0,
      seq: 4,
      market: CONDITION_ID,
      epoch: '369c632d-0c9e-45a4-b01c-75126912b0cd',
      sequence: 8484659824,
      timestamp: '1796200210185',
    });

    expect(book).toMatchObject({
      payload: {
        sequence: { epoch: '369c632d-0c9e-45a4-b01c-75126912b0cd', value: 4 },
      },
    });
  });

  it('reads a price change sequence sent as a JSON integer', () => {
    const priceChange = MarketEventSchema.parse({
      event_type: 'price_change',
      market: CONDITION_ID,
      price_changes: [
        {
          asset_id: '1',
          seq: 5,
          price: '0.5',
          epoch: 'epoch-1',
          side: 'BUY',
          size: '10',
        },
      ],
    });

    expect(priceChange).toMatchObject({
      payload: {
        priceChanges: [{ sequence: { epoch: 'epoch-1', value: 5 } }],
      },
    });
  });

  it.each([
    ['an empty seq', { epoch: 'epoch-1', seq: '' }],
    ['a negative seq', { epoch: 'epoch-1', seq: -1 }],
    ['a fractional seq', { epoch: 'epoch-1', seq: 1.5 }],
    ['an unsafe seq', { epoch: 'epoch-1', seq: '18446744073709551615' }],
    ['a numeric epoch', { epoch: 1, seq: 1 }],
    ['an unrecognized hash', { hash: 'hash-1' }],
  ])('keeps a book event with %s and drops only that field', (_label, fields) => {
    const book = MarketEventSchema.parse({
      asks: [],
      asset_id: '1',
      bids: [],
      event_type: 'book',
      market: CONDITION_ID,
      ...fields,
    });

    if (book.type !== 'book') throw new Error('expected book');
    expect(book.payload.sequence).toBeUndefined();
    expect(book.payload.hash).toBeUndefined();
  });

  it('omits the book sequence when the epoch is empty', () => {
    const book = MarketEventSchema.parse({
      asks: [],
      asset_id: '1',
      bids: [],
      event_type: 'book',
      seq: '0',
      market: CONDITION_ID,
      epoch: '',
    });

    expect(book.payload).toHaveProperty('sequence', undefined);
  });

  it('keeps populated best_bid_ask decimals intact', () => {
    const result = MarketEventSchema.safeParse({
      asset_id: '1',
      best_ask: '0.51',
      best_bid: '0.49',
      event_type: 'best_bid_ask',
      market: CONDITION_ID,
      spread: '',
      timestamp: '1710000000000',
    });

    expect(result.success).toBe(true);

    if (!result.success) {
      throw result.error;
    }

    expect(result.data).toMatchObject({
      payload: {
        bestAsk: '0.51',
        bestBid: '0.49',
        spread: null,
      },
    });
  });
});
