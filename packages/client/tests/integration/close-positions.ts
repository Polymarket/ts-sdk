/**
 * Test-only global setup that returns the Deposit Wallet's leftover positions
 * to collateral before and after a metered run.
 *
 * Metered tests buy real outcomes, and a test that fails or times out can
 * leave them held. Held outcomes then ride to resolution, and every one that
 * loses drains the test wallet. Before the first test file and after the last
 * one, this:
 *
 * - redeems every resolved position that pays out, and
 * - sells every live position at market.
 *
 * It skips lost positions, which pay nothing and would only spend a wallet
 * transaction, and combo positions, which sell only against a maker quote.
 * A position it cannot close, for example one below the market's minimum order
 * size or in a market that stopped trading, is logged and left in place. It
 * never fails the run.
 *
 * Runs only when `POLYMARKET_RUN_METERED_TESTS=1`.
 */
import { OrderSide } from '@polymarket/bindings';
import {
  createSecureClient,
  type EnvironmentConfigFork,
  forkEnvironmentConfig,
  type Position,
  production,
  type SecureClient,
} from '@polymarket/client';
import { signerFrom } from '@polymarket/client/viem';
import { expectEvmAddress, expectPrivateKey } from '@polymarket/types';
import { createWalletClient, http } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { polygon } from 'viem/chains';

export default async function setup(): Promise<() => Promise<void>> {
  await closeLeftoverPositions('before the run');
  return () => closeLeftoverPositions('after the run');
}

async function closeLeftoverPositions(moment: string): Promise<void> {
  if (process.env.POLYMARKET_RUN_METERED_TESTS !== '1') return;

  const client = await createDepositWalletClient();
  if (client === undefined) {
    log(`${moment}: skipped, the Deposit Wallet env is not set`);
    return;
  }

  const positions = await listHeldPositions(client);
  const redeemable = positions.filter(
    (position) => position.redeemable && Number(position.currentValue) > 0,
  );
  const sellable = positions.filter(
    (position) => !position.redeemable && Number(position.currentPrice) > 0,
  );
  log(
    `${moment}: ${positions.length} held, ${redeemable.length} to redeem, ` +
      `${sellable.length} to sell`,
  );

  // One redemption covers every outcome the wallet holds in a market.
  const conditionIds = new Set(redeemable.map((p) => p.conditionId));
  for (const conditionId of conditionIds) {
    await attempt(`redeem ${conditionId}`, async () => {
      const handle = await client.redeemPositions({ conditionId });
      await handle.wait();
    });
  }

  for (const position of sellable) {
    await attempt(
      `sell ${position.currentSize} of ${describe(position)}`,
      async () => {
        await client.placeMarketOrder({
          side: OrderSide.SELL,
          shares: position.currentSize,
          tokenId: position.tokenId,
        });
      },
    );
  }
}

async function listHeldPositions(client: SecureClient): Promise<Position[]> {
  const positions: Position[] = [];
  for await (const page of client.listPositions({
    user: client.account.wallet,
    pageSize: 500,
  })) {
    positions.push(
      ...page.items.filter((position) => Number(position.currentSize) > 0),
    );
  }
  return positions;
}

async function createDepositWalletClient(): Promise<SecureClient | undefined> {
  if (process.env.CI !== 'true') {
    try {
      process.loadEnvFile();
    } catch {
      // Without an env file, the variables below decide whether to skip.
    }
  }

  const privateKey = process.env.POLYMARKET_PRIVATE_KEY?.trim();
  const wallet = process.env.POLYMARKET_DEPOSIT_WALLET?.trim();
  if (!privateKey || !wallet) return undefined;

  const environment = forkEnvironmentConfig({
    name: production.name,
    ...(JSON.parse(
      process.env.POLYMARKET_INTEGRATION_ENVIRONMENT_CONFIG?.trim() || '{}',
    ) as Partial<EnvironmentConfigFork>),
  });
  const signer = signerFrom(
    createWalletClient({
      account: privateKeyToAccount(expectPrivateKey(privateKey)),
      chain: polygon,
      transport: http(environment.rpc),
    }),
  );

  return createSecureClient({
    environment,
    signer,
    wallet: expectEvmAddress(wallet),
  });
}

async function attempt(action: string, run: () => Promise<void>) {
  try {
    await run();
    log(`${action}: done`);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    log(`${action}: left in place (${reason})`);
  }
}

function describe(position: Position): string {
  const outcome = position.outcome ? ` (${position.outcome})` : '';
  return `${position.title ?? position.tokenId}${outcome}`;
}

function log(message: string): void {
  console.info(`[close-positions] ${message}`);
}
