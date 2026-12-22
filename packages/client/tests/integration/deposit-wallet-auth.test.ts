import { OrderSide } from '@polymarket/bindings';
import {
  type ApiKeyAuthorization,
  createSecureClient,
  type EnvironmentConfig,
  OrderPostStatus,
  type SecureClient,
  type Signer,
} from '@polymarket/client';
import type { EvmAddress } from '@polymarket/types';
import { expectPresent } from '@polymarket/types';
import type { OnTestFinishedHandler } from 'vitest';
import {
  describe,
  expect,
  it,
  publicClient,
  runMeteredTests,
} from './fixtures';
import { expectAcceptedOrderResponse } from './helpers';
import { findHighVolumeLowPriceMarket } from './markets';

// Every feature runs through `secureClientWithDepositWallet`, which signs in
// with a Platform API Key. These tests cover the other ways to sign in to the
// same Deposit Wallet with one read and one trade each. The trade is an order,
// which spends no gasless quota, so a run without a Platform or Builder key
// cannot exhaust the signer's daily quota.

const market = await findHighVolumeLowPriceMarket(publicClient);

type ClientSetup = {
  apiKey?: ApiKeyAuthorization;
  environment: EnvironmentConfig;
  signer: Signer;
  wallet: EvmAddress;
};

describe('Deposit Wallet sign-in', { timeout: 60_000 }, () => {
  describe('with a Builder API Key', () => {
    it('reads open orders', async ({
      builderAuthentication,
      depositWalletAddress,
      depositWalletSigner,
      environment,
    }) => {
      const client = await createSecureClient({
        apiKey: builderAuthentication,
        environment,
        signer: depositWalletSigner,
        wallet: depositWalletAddress,
      });

      expect(client.hasBuilderApiKey).toBe(true);
      await expectOpenOrdersRead(client);
    });

    // Side effect: places one post-only BUY at the market's minimum price and
    // size, then cancels it.
    it.runIf(runMeteredTests)(
      'places and cancels a resting order',
      async ({
        builderAuthentication,
        depositWalletAddress,
        depositWalletSigner,
        environment,
        onTestFinished,
      }) => {
        await expectRestingOrderRoundTrip(
          {
            apiKey: builderAuthentication,
            environment,
            signer: depositWalletSigner,
            wallet: depositWalletAddress,
          },
          onTestFinished,
        );
      },
    );
  });

  describe('with a deprecated Relayer API Key', () => {
    it('reads open orders', async ({
      depositWalletAddress,
      depositWalletSigner,
      environment,
      relayerAuthentication,
    }) => {
      const client = await createSecureClient({
        apiKey: relayerAuthentication,
        environment,
        signer: depositWalletSigner,
        wallet: depositWalletAddress,
      });

      expect(client.hasBuilderApiKey).toBe(false);
      await expectOpenOrdersRead(client);
    });

    // Side effect: places one post-only BUY at the market's minimum price and
    // size, then cancels it.
    it.runIf(runMeteredTests)(
      'places and cancels a resting order',
      async ({
        depositWalletAddress,
        depositWalletSigner,
        environment,
        onTestFinished,
        relayerAuthentication,
      }) => {
        await expectRestingOrderRoundTrip(
          {
            apiKey: relayerAuthentication,
            environment,
            signer: depositWalletSigner,
            wallet: depositWalletAddress,
          },
          onTestFinished,
        );
      },
    );
  });

  describe('without an API key', () => {
    it('reads open orders', async ({
      depositWalletAddress,
      depositWalletSigner,
      environment,
    }) => {
      const client = await createSecureClient({
        environment,
        signer: depositWalletSigner,
        wallet: depositWalletAddress,
      });

      expect(client.hasBuilderApiKey).toBe(false);
      await expectOpenOrdersRead(client);
    });

    // Side effect: places one post-only BUY at the market's minimum price and
    // size, then cancels it.
    it.runIf(runMeteredTests)(
      'places and cancels a resting order',
      async ({
        depositWalletAddress,
        depositWalletSigner,
        environment,
        onTestFinished,
      }) => {
        await expectRestingOrderRoundTrip(
          {
            environment,
            signer: depositWalletSigner,
            wallet: depositWalletAddress,
          },
          onTestFinished,
        );
      },
    );
  });
});

async function expectOpenOrdersRead(client: SecureClient): Promise<void> {
  const page = await client.listOpenOrders().firstPage();

  expect(Array.isArray(page.items)).toBe(true);
}

/** Places a post-only BUY at the market's minimum price and size, then cancels it. */
async function expectRestingOrderRoundTrip(
  setup: ClientSetup,
  onTestFinished: (handler: OnTestFinishedHandler) => void,
): Promise<void> {
  const client = await createSecureClient(setup);
  const tokenId = expectPresent(market.outcomes.yes.tokenId);
  let restingOrderId: string | undefined;
  onTestFinished(async () => {
    if (restingOrderId !== undefined) {
      await client.cancelOrder({ orderId: restingOrderId });
    }
  });

  const placed = expectAcceptedOrderResponse(
    await client.placeLimitOrder({
      postOnly: true,
      price: expectPresent(market.trading.minimumTickSize),
      side: OrderSide.BUY,
      size: expectPresent(market.trading.minimumOrderSize),
      tokenId,
    }),
  );
  restingOrderId = placed.orderId;
  expect(placed.status).toBe(OrderPostStatus.LIVE);

  const cancellation = await client.cancelOrder({ orderId: placed.orderId });
  expect(cancellation.canceled).toContain(placed.orderId);
  restingOrderId = undefined;
}
