import type {
  DecimalString,
  PerpsInstrument,
  PerpsOrderId,
  PerpsSession,
  SecureClient,
  TxHash,
  UpdatePerpsLeverageRequest,
} from '@polymarket/client';
import {
  OrderSide,
  PerpsTimeInForce,
  RequestRejectedError,
  TransferPerpsCollateralError,
  UserInputError,
} from '@polymarket/client';
import { expectNonEmptyArray } from '@polymarket/types';
import { vi } from 'vitest';
import {
  describe,
  expect,
  it,
  publicClient,
  runMeteredTests,
} from './fixtures';

const DEFAULT_PERPS_CREDENTIAL_EXPIRES_IN = 7 * 24 * 60 * 60 * 1000;
const MAX_PERPS_PRICE_SIGNIFICANT_FIGURES = 5;
// The smallest deposit the Perps account accepts, in pUSD.
const MIN_PERPS_DEPOSIT = 10;
// BUY orders rest at this fraction of the mark price: low enough not to fill
// during a test, high enough to keep the minimum quantity small.
const RESTING_PRICE_FRACTION = 0.8;
// Margin kept above what the orders need, for fees and price moves.
const MARGIN_HEADROOM = 1.25;

const instruments = await publicClient
  .fetchPerpsInstruments()
  .then(expectNonEmptyArray);
const [instrument] = instruments;
// Order tests trade at the instrument's highest leverage, so their margin is
// the smallest the venue allows.
const orderLeverage = instrument.maxLeverage;
const [ticker] = await publicClient
  .fetchPerpsTickers({ instrumentId: instrument.id })
  .then(expectNonEmptyArray);

describe('Perps integration', () => {
  it('rejects malformed and self-transfer recipients before signing or sending', async ({
    secureClientWithDepositWallet: client,
  }) => {
    const signing = vi.spyOn(client.signer, 'signTypedData');
    const sending = vi.spyOn(globalThis, 'fetch');

    try {
      for (const recipient of ['not-an-address', client.account.signer]) {
        await expect(
          client.transferPerpsCollateral({ amount: '1', recipient }),
        ).rejects.toSatisfy(
          (error: unknown) =>
            error instanceof UserInputError &&
            TransferPerpsCollateralError.isError(error),
        );
      }
      expect(signing).not.toHaveBeenCalled();
      expect(sending).not.toHaveBeenCalled();
    } finally {
      signing.mockRestore();
      sending.mockRestore();
    }
  });

  it.runIf(runMeteredTests)(
    'creates delegated Perps credentials with the default expiry',
    async ({ secureClientWithDepositWallet }) => {
      const startedAt = Date.now();
      const session = await secureClientWithDepositWallet.openPerpsSession();

      expect(session.credentials.proxy).toMatch(/^0x[0-9a-f]{40}$/i);
      expect(session.credentials.privateKey).toMatch(/^0x[0-9a-f]{64}$/i);
      expect(session.credentials.secret).toEqual(expect.any(String));
      expect(session.credentials.expiresAt).toBeGreaterThanOrEqual(
        startedAt + DEFAULT_PERPS_CREDENTIAL_EXPIRES_IN,
      );
      expect(session.credentials.expiresAt).toBeLessThanOrEqual(
        Date.now() + DEFAULT_PERPS_CREDENTIAL_EXPIRES_IN,
      );

      await session.close();
    },
  );

  it.runIf(runMeteredTests)(
    'places and cancels one Perps order',
    async ({ secureClientWithDepositWallet }) => {
      const session = await secureClientWithDepositWallet.openPerpsSession();
      const price = formatPerpsPrice(
        Number(ticker.markPrice) * RESTING_PRICE_FRACTION,
        instrument.priceDecimals,
      );
      const quantity = minimalPerpsOrderQuantity(instrument, Number(price));

      try {
        await prepareOrderMargin(secureClientWithDepositWallet, session, {
          quantity,
          orderCount: 1,
        });
        const { order } = await session.placeOrder({
          instrumentId: instrument.id,
          price,
          quantity,
          side: OrderSide.BUY,
          timeInForce: PerpsTimeInForce.GTC,
        });

        const cancelResult = await session.cancelOrder({ orderId: order.id });
        expect(cancelResult.status).toBe('ok');
      } finally {
        await session.close();
      }
    },
    6 * 60_000,
  );

  it.runIf(runMeteredTests)(
    'places and cancels all Perps orders for one instrument',
    async ({ secureClientWithDepositWallet }) => {
      const session = await secureClientWithDepositWallet.openPerpsSession();
      const orderIds: PerpsOrderId[] = [];

      try {
        const price = formatPerpsPrice(
          Number(ticker.markPrice) * RESTING_PRICE_FRACTION,
          instrument.priceDecimals,
        );
        const quantity = minimalPerpsOrderQuantity(instrument, Number(price));
        await prepareOrderMargin(secureClientWithDepositWallet, session, {
          quantity,
          orderCount: 2,
        });

        for (let index = 0; index < 2; index++) {
          const { order } = await session.placeOrder({
            instrumentId: instrument.id,
            price,
            quantity,
            side: OrderSide.BUY,
            timeInForce: PerpsTimeInForce.GTC,
          });
          orderIds.push(order.id);
        }

        await session.cancelAllOrders({ instrumentId: instrument.id });
        await vi.waitFor(
          async () => {
            const openOrderIds = (
              await session.fetchOpenOrders({
                instrumentId: instrument.id,
              })
            ).map((order) => order.id);

            for (const orderId of orderIds) {
              expect(openOrderIds).not.toContain(orderId);
            }
          },
          { interval: 1_000, timeout: 30_000 },
        );
      } finally {
        if (orderIds.length > 0) {
          await session.cancelOrders({ orderIds }).catch(() => undefined);
        }
        await session.close();
      }
    },
    6 * 60_000,
  );

  it.runIf(runMeteredTests)(
    'places and cancels one Perps order with TP/SL',
    async ({ secureClientWithDepositWallet }) => {
      const session = await secureClientWithDepositWallet.openPerpsSession();
      const markPrice = Number(ticker.markPrice);
      const price = formatPerpsPrice(
        markPrice * RESTING_PRICE_FRACTION,
        instrument.priceDecimals,
      );
      const quantity = minimalPerpsOrderQuantity(instrument, Number(price));

      try {
        await prepareOrderMargin(secureClientWithDepositWallet, session, {
          quantity,
          orderCount: 1,
        });
        const result = await session.placeOrder({
          instrumentId: instrument.id,
          price,
          quantity,
          side: OrderSide.BUY,
          timeInForce: PerpsTimeInForce.GTC,
          stopLoss: {
            triggerPrice: formatPerpsPrice(
              markPrice / 4,
              instrument.priceDecimals,
            ),
          },
          takeProfit: {
            triggerPrice: formatPerpsPrice(
              markPrice * 2,
              instrument.priceDecimals,
            ),
          },
        });

        expect(result.tpSl.takeProfit?.orderId).toEqual(expect.any(Number));
        expect(result.tpSl.stopLoss?.orderId).toEqual(expect.any(Number));

        const cancelResult = await session.cancelOrder({
          orderId: result.order.id,
        });
        expect(cancelResult.status).toBe('ok');
      } finally {
        await session.close();
      }
    },
    6 * 60_000,
  );

  it.runIf(runMeteredTests)(
    'arms, reads, and disarms the auto-cancel switch',
    async ({ secureClientWithDepositWallet }) => {
      const session = await secureClientWithDepositWallet.openPerpsSession();

      try {
        // Far enough out that the switch can never fire mid-suite.
        const cancelAt = Date.now() + 10 * 60_000;

        try {
          await session.armAutoCancel({ cancelAt });

          const armed = await session.fetchAutoCancelStatus();
          expect(armed.deadline).toBe(cancelAt);
          expect(armed.dailyLimit).toBeGreaterThan(0);
        } finally {
          await session.disarmAutoCancel();
        }

        const disarmed = await session.fetchAutoCancelStatus();
        expect(disarmed.deadline).toBeNull();
      } finally {
        await session.close();
      }
    },
  );

  it.runIf(runMeteredTests)(
    'updates and restores Perps leverage with one-item batches',
    async ({ secureClientWithDepositWallet, skip }) => {
      const session = await secureClientWithDepositWallet.openPerpsSession({
        expiresIn: 30 * 60_000,
      });
      let snapshot: UpdatePerpsLeverageRequest | undefined;

      try {
        const [configs, openOrders, portfolio] = await Promise.all([
          session.fetchAccountConfig(),
          session.fetchOpenOrders(),
          session.fetchPortfolio(),
        ]);
        const usedInstrumentIds = new Set([
          ...openOrders.map((order) => order.instrumentId),
          ...portfolio.positions.map((position) => position.instrumentId),
        ]);
        const config = configs.find(
          (config) =>
            !usedInstrumentIds.has(config.instrumentId) &&
            instruments.some(
              (candidate) =>
                candidate.id === config.instrumentId &&
                candidate.maxLeverage >= 2,
            ),
        );

        if (!config) {
          return skip(
            'Expected an unused Perps instrument with configurable leverage',
          );
        }
        snapshot = {
          crossMargin: config.cross,
          instrumentId: config.instrumentId,
          leverage: config.leverage,
        };
        const update: UpdatePerpsLeverageRequest = {
          ...snapshot,
          leverage: config.leverage === 1 ? 2 : 1,
        };

        const results = await session.updateLeverages({ updates: [update] });
        expect(results).toEqual([{ status: 'ok', ...update }]);
        await expectPerpsLeverageConfig(session, update);
      } finally {
        try {
          if (snapshot) {
            const restoration = await session.updateLeverages({
              updates: [snapshot],
            });
            expect(restoration).toEqual([{ status: 'ok', ...snapshot }]);
            await expectPerpsLeverageConfig(session, snapshot);
          }
        } finally {
          try {
            await session.close();
          } finally {
            await secureClientWithDepositWallet.revokePerpsCredentials({
              proxy: session.credentials.proxy,
            });
          }
        }
      }
    },
    6 * 60_000,
  );

  it.runIf(runMeteredTests)(
    'resumes existing delegated Perps credentials',
    async ({ secureClientWithDepositWallet }) => {
      const initialSession =
        await secureClientWithDepositWallet.openPerpsSession({
          expiresIn: 30 * 60_000,
        });

      try {
        const resumedSession =
          await secureClientWithDepositWallet.openPerpsSession({
            credentials: initialSession.credentials,
          });

        expect(resumedSession.credentials).toEqual(initialSession.credentials);

        await resumedSession.close();
      } finally {
        await initialSession.close();
      }
    },
  );

  it.runIf(runMeteredTests)(
    'revokes delegated Perps credentials',
    async ({ secureClientWithDepositWallet }) => {
      const session = await secureClientWithDepositWallet.openPerpsSession({
        expiresIn: 30 * 60_000,
      });
      const credentials = session.credentials;

      await session.close();

      await secureClientWithDepositWallet.revokePerpsCredentials({
        proxy: credentials.proxy,
      });

      await expect(
        secureClientWithDepositWallet.openPerpsSession({ credentials }),
      ).rejects.toBeInstanceOf(RequestRejectedError);
    },
  );

  it.runIf(runMeteredTests)(
    'rejects delegated Perps credentials with an invalid secret',
    async ({ secureClientWithDepositWallet }) => {
      const session = await secureClientWithDepositWallet.openPerpsSession({
        expiresIn: 30 * 60_000,
      });

      try {
        await expect(
          secureClientWithDepositWallet.openPerpsSession({
            credentials: {
              ...session.credentials,
              secret: 'invalid-secret',
            },
          }),
        ).rejects.toBeInstanceOf(RequestRejectedError);
      } finally {
        await session.close();
      }
    },
  );
});

type OrderMarginRequest = {
  quantity: string;
  orderCount: number;
};

/**
 * Trades the order instrument at its highest leverage and funds margin for
 * the orders.
 *
 * Side effects: sets the instrument's leverage to its highest,
 * keeping its margin mode, and leaves it there; deposits any shortfall (see
 * {@link ensurePerpsMargin}).
 */
async function prepareOrderMargin(
  client: SecureClient,
  session: PerpsSession,
  { quantity, orderCount }: OrderMarginRequest,
): Promise<void> {
  const configs = await session.fetchAccountConfig({
    instrumentId: instrument.id,
  });
  const config = configs.find((item) => item.instrumentId === instrument.id);
  if (config?.leverage !== orderLeverage) {
    await session.updateLeverage({
      crossMargin: config?.cross ?? true,
      instrumentId: instrument.id,
      leverage: orderLeverage,
    });
  }
  const needed =
    ((Number(quantity) * Number(ticker.markPrice) * orderCount) /
      orderLeverage) *
    MARGIN_HEADROOM;
  await ensurePerpsMargin(client, session, needed);
}

/**
 * Tops the Perps account up to `minimum` pUSD when its balance is below it, so
 * the order tests never depend on what earlier tests or runs left behind.
 *
 * Side effect, only when short: approves the Perps deposit contract and
 * deposits the shortfall, in whole pUSD and at least
 * {@link MIN_PERPS_DEPOSIT}, from the Deposit Wallet into its own Perps
 * account, where it stays for later runs.
 */
async function ensurePerpsMargin(
  client: SecureClient,
  session: PerpsSession,
  minimum: number,
): Promise<void> {
  const balances = await session.fetchBalances();
  const margin = balances.reduce((sum, item) => sum + Number(item.value), 0);
  if (margin >= minimum) return;

  const shortfall = Math.max(Math.ceil(minimum - margin), MIN_PERPS_DEPOSIT);
  const approval = await client.approveErc20({
    amount: 'max',
    spenderAddress: client.environment.contracts.perpsDepositContract,
    tokenAddress: client.environment.contracts.collateralToken,
  });
  await approval.wait();
  const deposit = await client.depositToPerps({
    amount: BigInt(shortfall) * 1_000_000n,
  });
  const outcome = await deposit.wait();
  await waitForConfirmedDeposit(
    session,
    outcome.transactionHash,
    `${shortfall}`,
  );
}

async function waitForConfirmedDeposit(
  session: PerpsSession,
  hash: TxHash,
  amount: string,
): Promise<void> {
  const startedAt = Date.now();

  while (Date.now() - startedAt < 5 * 60_000) {
    const page = await session.listDeposits({ hash }).firstPage();
    const deposit = page.items.find((item) => item.hash === hash);

    if (deposit?.status === 'confirmed') {
      expect(deposit.amount).toBe(amount);
      return;
    }

    await delay(5_000);
  }

  throw new Error(`Timed out waiting for Perps deposit ${hash} to confirm`);
}

async function expectPerpsLeverageConfig(
  session: PerpsSession,
  expected: UpdatePerpsLeverageRequest,
): Promise<void> {
  await vi.waitFor(
    async () => {
      const configs = await session.fetchAccountConfig();
      expect(
        configs.find((config) => config.instrumentId === expected.instrumentId),
      ).toMatchObject({
        instrumentId: expected.instrumentId,
        leverage: expected.leverage,
        cross: expected.crossMargin,
      });
    },
    { interval: 1_000, timeout: 30_000 },
  );
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function formatPerpsPrice(price: number, priceDecimals: number): DecimalString {
  const roundedPrice = Number(
    price.toPrecision(MAX_PERPS_PRICE_SIGNIFICANT_FIGURES),
  );

  if (Number.isInteger(roundedPrice)) {
    return roundedPrice.toFixed(0) as DecimalString;
  }

  return roundedPrice
    .toFixed(priceDecimals)
    .replace(/(\.\d*?)0+$/, '$1')
    .replace(/\.$/, '') as DecimalString;
}

function minimalPerpsOrderQuantity(
  instrument: PerpsInstrument,
  price: number,
): DecimalString {
  const quantity =
    Math.ceil(
      (Number(instrument.minNotional) / Number(price)) *
        10 ** instrument.quantityDecimals,
    ) /
    10 ** instrument.quantityDecimals;

  return quantity.toFixed(instrument.quantityDecimals) as DecimalString;
}
