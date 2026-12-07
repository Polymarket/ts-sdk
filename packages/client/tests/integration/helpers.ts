import { type BuilderCode, OrderSide } from '@polymarket/bindings';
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
 * it bought, so the test holds no position afterwards. Returns the accepted
 * buy so the caller can check what it observed.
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
    await sellOnceSpendable(client, request.tokenId, buy.takingAmount);
  }

  return buy;
}

/** How long a sell waits for just-settled shares to become spendable. */
const SPENDABLE_TIMEOUT_MS = 60_000;
const SPENDABLE_RETRY_MS = 3_000;

/**
 * Sells `shares` at market. Settled shares reach the order book's balance a
 * little later, so a sell refused for balance is retried until they arrive.
 */
async function sellOnceSpendable(
  client: SecureClient,
  tokenId: string,
  shares: string,
): Promise<void> {
  const deadline = Date.now() + SPENDABLE_TIMEOUT_MS;
  for (;;) {
    try {
      expectAcceptedOrderResponse(
        await client.placeMarketOrder({
          shares,
          side: OrderSide.SELL,
          tokenId,
        }),
      );
      return;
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
