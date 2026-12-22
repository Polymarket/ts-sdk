import { type BuilderCode, OrderSide, OrderType } from '@polymarket/bindings';
import type {
  AcceptedOrderResponse,
  OrderResponse,
} from '@polymarket/bindings/clob';
import {
  type Page,
  type Paginated,
  RequestRejectedError,
  type SecureClient,
} from '@polymarket/client';
import {
  delay,
  expectNonEmptyArray,
  type NonEmptyArray,
} from '@polymarket/types';
import { expect } from 'vitest';

export function expectAcceptedOrderResponse(
  response: OrderResponse,
): AcceptedOrderResponse {
  expect(response.ok).toBe(true);

  if (!response.ok) {
    throw new Error(
      `Expected accepted order response, received: ${response.code}`,
    );
  }

  return response;
}

export function expectNonEmptyPage<T>(
  page: Page<T[]>,
): Omit<Page<T[]>, 'items'> & { items: NonEmptyArray<T> } {
  return {
    ...page,
    items: expectNonEmptyArray(page.items),
  };
}

export async function expectPageWindow<T>(
  paginator: Paginated<T[]>,
  firstPage: Pick<Page<unknown>, 'nextCursor'>,
  additionalPages: number,
): Promise<void> {
  let remainingPages = additionalPages;

  for await (const _page of paginator.from(firstPage.nextCursor)) {
    if (--remainingPages === 0) {
      break;
    }
  }
}

/** Amount, in pUSD, that market-order tests buy. */
export const MARKET_BUY_AMOUNT = 1;
/**
 * Price band market-order tests trade in: {@link MARKET_BUY_AMOUNT} buys at
 * least 5.5 shares, above a typical 5-share minimum, and selling back across
 * a {@link MAX_MARKET_SPREAD} spread loses at most about 10%.
 */
export const MIN_MARKET_BUY_PRICE = 0.1;
export const MAX_MARKET_BUY_PRICE = 0.18;
/** Widest spread market-order tests trade into, so selling back loses little. */
export const MAX_MARKET_SPREAD = 0.01;

/** Market filter for tests that buy at market and sell back. */
export const ROUND_TRIP_MARKET = {
  maxBuyPrice: MAX_MARKET_BUY_PRICE,
  maxSpread: MAX_MARKET_SPREAD,
  minBuyPrice: MIN_MARKET_BUY_PRICE,
  sportsOnly: false,
};

/**
 * Buys {@link MARKET_BUY_AMOUNT} of `tokenId` at market, then sells every share
 * it bought with a fill-or-kill order and checks that the sale settled, so the
 * test leaves less than one 0.01-share lot behind. Returns the accepted buy so
 * the caller can check what it observed.
 *
 * Side effect: one market BUY and one market SELL; costs the spread and fees.
 */
export async function roundTripMarketBuy(
  client: SecureClient,
  request: { tokenId: string; builderCode?: BuilderCode },
  observe?: (buy: AcceptedOrderResponse) => Promise<void>,
): Promise<AcceptedOrderResponse> {
  const buy = expectAcceptedOrderResponse(
    await client.placeMarketOrder({
      ...request,
      amount: MARKET_BUY_AMOUNT,
      side: OrderSide.BUY,
    }),
  );
  try {
    await observe?.(buy);
  } finally {
    // The shares must settle before they can be sold.
    await client.waitForOrderFillSettlement(buy);
    const sell = await sellOnceSpendable(
      client,
      request.tokenId,
      buy.takingAmount,
    );
    // Fill-or-kill sells every share or nothing; the order rounds the size
    // down to the market's 0.01-share lot, so only less than a lot remains.
    expect(Number(buy.takingAmount) - Number(sell.makingAmount)).toBeLessThan(
      MIN_SHARE_LOT,
    );
    await expect(
      client.waitForOrderFillSettlement(sell),
    ).resolves.not.toHaveLength(0);
  }

  return buy;
}

/** Smallest share increment an order can trade. */
const MIN_SHARE_LOT = 0.01;
/** How long a sell waits for just-settled shares to become spendable. */
const SPENDABLE_TIMEOUT_MS = 60_000;
const SPENDABLE_RETRY_MS = 3_000;

/**
 * Sells `shares` at market, fill-or-kill. Settled shares reach the order
 * book's balance a little later, so a sell refused for balance is retried
 * until they arrive.
 */
async function sellOnceSpendable(
  client: SecureClient,
  tokenId: string,
  shares: string,
): Promise<AcceptedOrderResponse> {
  const deadline = Date.now() + SPENDABLE_TIMEOUT_MS;
  for (;;) {
    try {
      return expectAcceptedOrderResponse(
        await client.placeMarketOrder({
          orderType: OrderType.FOK,
          shares,
          side: OrderSide.SELL,
          tokenId,
        }),
      );
    } catch (error) {
      if (
        !(error instanceof RequestRejectedError) ||
        !error.message.includes('not enough balance') ||
        Date.now() + SPENDABLE_RETRY_MS > deadline
      ) {
        throw error;
      }
      await delay(SPENDABLE_RETRY_MS);
    }
  }
}
