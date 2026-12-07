import { OrderSide } from '@polymarket/bindings';
import {
  ComboAcceptFailureReason,
  type ComboMarket,
} from '@polymarket/bindings/combos';
import {
  FetchRfqStatusError,
  type PublicClient,
  RfqStatus,
  type SecureClient,
} from '@polymarket/client';
import { fetchRfqStatus } from '@polymarket/client/actions';
import { delay } from '@polymarket/types';
import { describe, expect, it, runMeteredTests } from './fixtures';

function loadComboLegPositionIds(): string[] | undefined {
  const legs = process.env.POLYMARKET_COMBO_LEG_POSITION_IDS?.split(',')
    .map((leg) => leg.trim())
    .filter((leg) => leg !== '');

  return legs !== undefined && legs.length >= 2 ? legs : undefined;
}

// Combo-enabled markets churn as games resolve, so a fixed leg pair goes
// stale within days. Discover legs from the live catalog instead: YES
// positions of two unrelated markets cannot be contradictory, and mid-priced
// markets with volume are the likeliest to attract a maker quote. Different
// slugs are not enough: two candidates for the same office have unrelated
// slugs but cannot both win, so the legs must also share no tag.
async function discoverComboLegPositionIds(
  client: PublicClient,
): Promise<string[] | undefined> {
  const page = await client.listComboMarkets({ pageSize: 100 }).firstPage();
  const picked: ComboMarket[] = [];

  for (const market of page.items) {
    const price = Number(market.outcomes.yes.price);

    if (market.pending || price < 0.05 || price > 0.95 || market.volume <= 0) {
      continue;
    }
    if (picked.some((other) => related(market, other))) {
      continue;
    }

    picked.push(market);

    if (picked.length === 2) {
      return picked.map((leg) => leg.outcomes.yes.positionId);
    }
  }

  return undefined;
}

function related(market: ComboMarket, other: ComboMarket): boolean {
  return (
    market.slug.startsWith(other.slug) ||
    other.slug.startsWith(market.slug) ||
    market.tags.some((tag) => other.tags.includes(tag))
  );
}

describe('Combo RFQ integration', () => {
  it('rejects status reads for unknown RFQs', { timeout: 60_000 }, async ({
    secureClientWithDepositWallet: client,
  }) => {
    const error = await fetchRfqStatus(client, {
      rfqId: 'rfq-00000000-0000-0000-0000-000000000000',
    }).catch((caught: unknown) => caught);

    expect(FetchRfqStatusError.isError(error)).toBe(true);
    expect(error).toMatchObject({ name: 'RfqRequestRejectedError' });
  });

  // Metered: buys 1 pUSD of a combo through an accepted quote, then sells the
  // shares back through a SELL quote when a maker quotes one.
  it.runIf(runMeteredTests)(
    'buys a combo through a quote and sells it back',
    { timeout: 300_000 },
    async ({
      annotate,
      publicClient,
      secureClientWithDepositWallet: client,
      skip,
    }) => {
      const legPositionIds =
        loadComboLegPositionIds() ??
        (await discoverComboLegPositionIds(publicClient));

      if (legPositionIds === undefined) {
        skip(
          'No combo legs discoverable; set POLYMARKET_COMBO_LEG_POSITION_IDS to override.',
        );
        return;
      }

      const result = await client.requestComboQuote({
        amount: 1,
        direction: OrderSide.BUY,
        legPositionIds,
      });

      if (result.quote === null) {
        skip(`No quote available: ${result.reason}`);
        return;
      }

      annotate(
        `Quoted RFQ ${result.rfqId} at ${result.quote.blendedPrice} for ${result.quote.totalRequired} total`,
      );

      const acceptance = await client.acceptComboQuote(result.quote);

      if (acceptance.status === 'failed') {
        // A maker declining or the window expiring is a market outcome; a
        // failure to execute an accepted quote is a defect.
        if (acceptance.reason === ComboAcceptFailureReason.ExecutionFailed) {
          expect.fail(
            `Acceptance of RFQ ${acceptance.rfqId} failed to execute: ${JSON.stringify(acceptance.error)}`,
          );
        }

        skip(`Acceptance did not execute: ${acceptance.reason}`);
        return;
      }

      const fill = await client.waitForComboFill({
        rfqId: acceptance.rfqId,
        timeoutMs: 120_000,
      });

      annotate(`Terminal RFQ state: ${fill.status}`);

      if (fill.status !== RfqStatus.Filled) {
        expect.fail(
          `RFQ ${acceptance.rfqId} was handed off for execution but ended ${fill.status}: ${JSON.stringify(fill.error)}`,
        );
      }

      expect(fill.txHash).toMatch(/^0x/);

      // Sell back only the shares this fill bought. Other test runs share the
      // wallet and can hold the same combo.
      const shares = result.quote.takerAmount;
      await waitForComboShares(client, result.quote.positionId, shares);
      const sell = await requestSellQuote(client, legPositionIds, shares);
      if (sell.quote === null) {
        // The BUY passed, but the sell-back is unverified, so report a skip.
        skip(
          `No SELL quote for ${shares} shares (${sell.reason}); the combo stays held`,
        );
        return;
      }
      if (sell.quote.direction !== OrderSide.SELL) {
        expect.fail(`SELL request returned a ${sell.quote.direction} quote`);
      }
      expect(Number(sell.quote.netReceive)).toBeGreaterThan(0);
      annotate(
        `SELL RFQ ${sell.rfqId} returns ${sell.quote.netReceive} for ${shares} shares`,
      );

      const sellAcceptance = await client.acceptComboQuote(sell.quote);
      if (sellAcceptance.status === 'failed') {
        if (
          sellAcceptance.reason === ComboAcceptFailureReason.ExecutionFailed
        ) {
          expect.fail(
            `Acceptance of RFQ ${sellAcceptance.rfqId} failed to execute: ${JSON.stringify(sellAcceptance.error)}`,
          );
        }
        skip(
          `SELL acceptance did not execute (${sellAcceptance.reason}); the combo stays held`,
        );
        return;
      }
      const sellFill = await client.waitForComboFill({
        rfqId: sellAcceptance.rfqId,
        timeoutMs: 120_000,
      });
      expect(sellFill.status).toBe(RfqStatus.Filled);
    },
  );
});

/**
 * Waits up to a minute for a combo position to hold at least `shares`, so
 * the SELL quote covers the shares just bought.
 */
async function waitForComboShares(
  client: SecureClient,
  positionId: string,
  shares: string,
): Promise<void> {
  const deadline = Date.now() + 60_000;
  for (;;) {
    let held: string | undefined;
    for await (const page of client.listComboPositions()) {
      const position = page.items.find(
        (item) => item.positionId === positionId,
      );
      if (position !== undefined) {
        held = position.currentSize;
        break;
      }
    }
    if (held !== undefined && Number(held) >= Number(shares)) return;
    if (Date.now() + 5_000 > deadline) return;
    await delay(5_000);
  }
}

/**
 * Requests a SELL quote for `shares`, retrying for up to a minute while the
 * shares just bought are still settling.
 */
async function requestSellQuote(
  client: SecureClient,
  legPositionIds: string[],
  shares: string,
) {
  const deadline = Date.now() + 60_000;
  for (;;) {
    const result = await client.requestComboQuote({
      direction: OrderSide.SELL,
      legPositionIds,
      size: shares,
    });
    if (result.quote !== null || Date.now() + 5_000 > deadline) return result;
    await delay(5_000);
  }
}
