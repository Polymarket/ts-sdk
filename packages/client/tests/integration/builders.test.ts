import {
  type BuilderCode,
  createSecureClient,
  type PublicClient,
} from '@polymarket/client';
import { delay, expectPresent } from '@polymarket/types';
import { describe, expect, it, runMeteredTests } from './fixtures';
import { ROUND_TRIP_MARKET, roundTripMarketBuy } from './helpers';
import { findHighVolumeLowPriceMarket } from './markets';

describe('Builders', () => {
  describe('listBuilderTrades', () => {
    it.runIf(runMeteredTests)(
      'lists builder-attributed trades',
      async ({
        builderAuthentication,
        builderCode,
        depositWalletAddress,
        depositWalletSigner,
        environment,
        publicClient,
      }) => {
        const existingTrades = await publicClient
          .listBuilderTrades({ builderCode })
          .firstPage()
          .then((page) => page.items);

        if (existingTrades.length > 0) {
          expect(existingTrades[0]).toEqual(
            expect.objectContaining({
              id: expect.any(String),
              tokenId: expect.any(String),
            }),
          );
          return;
        }

        const secureClient = await createSecureClient({
          apiKey: builderAuthentication,
          environment,
          signer: depositWalletSigner,
          wallet: depositWalletAddress,
        });
        const market = await findHighVolumeLowPriceMarket(
          publicClient,
          ROUND_TRIP_MARKET,
        );
        const tokenId = expectPresent(market.outcomes.yes.tokenId);

        // Side effect: buys 1 pUSD at market with the builder code and sells
        // it back.
        await roundTripMarketBuy(secureClient, { builderCode, tokenId });

        const newTrades = await waitForBuilderTrades(
          publicClient,
          builderCode,
          tokenId,
        );

        expect(newTrades[0]).toEqual(
          expect.objectContaining({
            id: expect.any(String),
            tokenId,
          }),
        );
      },
      60_000,
    );
  });
});

async function waitForBuilderTrades(
  client: PublicClient,
  builderCode: BuilderCode,
  tokenId: string,
) {
  for (let attempt = 0; attempt < 10; attempt += 1) {
    const { items } = await client
      .listBuilderTrades({ builderCode, tokenId })
      .firstPage();

    if (items.length > 0) {
      return items;
    }

    await delay(500);
  }

  const { items } = await client
    .listBuilderTrades({ builderCode, tokenId })
    .firstPage();

  expect(items.length).toBeGreaterThan(0);

  return items;
}
