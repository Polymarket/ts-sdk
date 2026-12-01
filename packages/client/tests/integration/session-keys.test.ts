import { OrderSide } from '@polymarket/bindings';
import { RelayerRevokeSessionSignerResponseSchema } from '@polymarket/bindings/relayer';
import {
  createSecureClient,
  type EnvironmentConfig,
  OrderPostStatus,
  RequestRejectedError,
  type SecureClient,
  SessionKeyKnownScope,
  SignerType,
  TransferPerpsCollateralError,
  UserInputError,
} from '@polymarket/client';
import { GaslessTransactionHandle } from '@polymarket/client/actions';
import { privateKey } from '@polymarket/client/viem';
import { delay, expectPresent } from '@polymarket/types';
import { http } from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { vi } from 'vitest';
import { describe, expect, it } from './fixtures';
import { expectAcceptedOrderResponse } from './helpers';
import { findHighVolumeLowPriceMarket } from './markets';

const SESSION_KEY_LIFETIME_SECONDS = 4_315 * 60 * 60;

describe('Session keys', { timeout: 600_000 }, () => {
  it('accepts relayer authentication for session-key authorization', async ({
    secureClientWithDepositWallet,
  }) => {
    expect(secureClientWithDepositWallet.hasBuilderApiKey).toBe(false);
    // Past the auth guard, so input validation is what rejects.
    await expect(
      secureClientWithDepositWallet.authorizeSessionKey({
        address: '0x0000000000000000000000000000000000000000',
      }),
    ).rejects.toThrow('Session key address must not be the zero address.');
  });

  it('authorizes, lists, uses, and revokes a default-scoped session key', async ({
    annotate,
    depositWalletAddress,
    depositWalletSigner,
    environment,
    onTestFinished,
    publicClient,
  }) => {
    const market = await findHighVolumeLowPriceMarket(publicClient, {
      sportsOnly: false,
    });
    const secureClientWithDepositWallet = await createSecureClient({
      environment,
      signer: depositWalletSigner,
      wallet: depositWalletAddress,
    });
    const sessionSigner = privateKey(generatePrivateKey(), {
      transport: http(environment.rpc),
    });
    const sessionAddress = await sessionSigner.getAddress();
    let cancelSessionOrder: (() => Promise<void>) | undefined;

    // Register before authorization: it can create the grant before failing.
    onTestFinished(async () => {
      const cleanupErrors: unknown[] = [];
      let cancellationTimeout: ReturnType<typeof setTimeout> | undefined;
      try {
        // Cancellation must finish or time out before revocation is attempted.
        await Promise.race([
          cancelSessionOrder?.(),
          new Promise<never>((_, reject) => {
            cancellationTimeout = setTimeout(() => {
              reject(new Error('Session-key order cancellation timed out.'));
            }, 60_000);
          }),
        ]);
      } catch (error) {
        cleanupErrors.push(error);
      } finally {
        clearTimeout(cancellationTimeout);
      }

      cleanupErrors.push(
        ...(await revokeSessionKeyAndWait(
          secureClientWithDepositWallet,
          environment,
          sessionAddress,
        )),
      );
      if (cleanupErrors.length > 0) {
        throw new AggregateError(cleanupErrors, 'Session-key cleanup failed.');
      }

      const remainingSessionKeys =
        await secureClientWithDepositWallet.fetchSessionKeys();
      expect(
        remainingSessionKeys.some(
          (sessionKey) =>
            sessionKey.address.toLowerCase() === sessionAddress.toLowerCase(),
        ),
      ).toBe(false);
    }, 600_000);

    const earliestExpiry =
      Math.floor(Date.now() / 1_000) + SESSION_KEY_LIFETIME_SECONDS;
    const authorization =
      await secureClientWithDepositWallet.authorizeSessionKey({
        address: sessionAddress,
      });
    const latestExpiry =
      Math.floor(Date.now() / 1_000) + SESSION_KEY_LIFETIME_SECONDS;

    annotate(`Session address: ${sessionAddress}`);
    annotate(
      `Authorization transaction: ${authorization.transaction.transactionHash}`,
    );
    expect(authorization.transaction.transactionHash).toMatch(
      /^0x[0-9a-f]{64}$/i,
    );
    expect(authorization.transaction.transactionId).not.toBeNull();
    const { validUntil } = authorization.sessionKey;
    expect(validUntil).toBeGreaterThanOrEqual(earliestExpiry);
    expect(validUntil).toBeLessThanOrEqual(latestExpiry);
    expect(authorization.sessionKey).toEqual({
      address: sessionAddress.toLowerCase(),
      scopes: [SessionKeyKnownScope.ALL],
      validUntil,
    });

    const activeSessionKeys =
      await secureClientWithDepositWallet.fetchSessionKeys();
    expect(activeSessionKeys).toContainEqual(authorization.sessionKey);

    const sessionClient = await createSecureClient({
      environment,
      signer: sessionSigner,
      wallet: secureClientWithDepositWallet.account.wallet,
    });
    expect(sessionClient.account.signerType).toBe(SignerType.SESSION_KEY);
    const sessionOrders = await sessionClient.listOpenOrders().firstPage();
    expect(Array.isArray(sessionOrders.items)).toBe(true);
    await expect(
      sessionClient.requestComboQuote({
        amount: 1,
        direction: OrderSide.BUY,
        legPositionIds: ['1', '2'],
      }),
    ).rejects.toThrow('Combos is not supported with Session Keys');

    const tokenId = expectPresent(market.outcomes.yes.tokenId);
    let orderId: string | undefined;

    cancelSessionOrder = async () => {
      if (orderId !== undefined) {
        const cancellation = await sessionClient.cancelOrder({ orderId });
        expect(cancellation.canceled).toContain(orderId);
      }
    };

    annotate(`Market ID: ${market.id}`);
    annotate(`Token ID: ${tokenId}`);

    const signing = vi.spyOn(sessionClient.signer, 'signTypedData');
    const sending = vi.spyOn(globalThis, 'fetch');
    try {
      await expect(
        sessionClient.transferPerpsCollateral({
          // Stay non-transferable even if the owner check regresses.
          amount: '0',
          recipient: secureClientWithDepositWallet.account.signer,
        }),
      ).rejects.toSatisfy(
        (error: unknown) =>
          error instanceof UserInputError &&
          TransferPerpsCollateralError.isError(error) &&
          error.message ===
            'Perps collateral transfers must be signed by the account owner.',
      );
      expect(signing).not.toHaveBeenCalled();
      expect(sending).not.toHaveBeenCalled();
    } finally {
      signing.mockRestore();
      sending.mockRestore();
    }

    // Different registry instances may retain the previous signer set for 65s.
    const readinessDeadline = Date.now() + 75_000;
    let readinessRetries = 0;
    for (;;) {
      try {
        const response = await sessionClient.placeLimitOrder({
          postOnly: true,
          price: expectPresent(market.trading.minimumTickSize),
          side: OrderSide.BUY,
          size: expectPresent(market.trading.minimumOrderSize),
          tokenId,
        });
        const accepted = expectAcceptedOrderResponse(response);
        orderId = accepted.orderId;

        expect(accepted.status).toBe(OrderPostStatus.LIVE);
        break;
      } catch (error) {
        if (
          !(error instanceof RequestRejectedError) ||
          error.status !== 400 ||
          !error.message.startsWith(
            'the order signer address has to be the address of the API KEY',
          ) ||
          Date.now() + 2_000 > readinessDeadline
        ) {
          throw error;
        }

        readinessRetries += 1;
        await annotate(
          `Session-key order readiness retry: ${readinessRetries}`,
        );
        await delay(2_000);
        if (Date.now() >= readinessDeadline) {
          throw error;
        }
      }
    }

    const cancellation = await sessionClient.cancelOrder({ orderId });
    expect(cancellation.canceled).toContain(orderId);
    orderId = undefined;
  });

  it('authorizes and revokes a session key from a restored session without an API key', async ({
    depositWalletAddress,
    depositWalletSigner,
    environment,
    onTestFinished,
  }) => {
    const initialClient = await createSecureClient({
      environment,
      signer: depositWalletSigner,
      wallet: depositWalletAddress,
    });
    onTestFinished(async () => {
      await initialClient.endAuthentication();
    });

    const signTypedData = vi.spyOn(depositWalletSigner, 'signTypedData');
    let restoredClient: SecureClient;
    try {
      restoredClient = await createSecureClient({
        environment,
        signer: depositWalletSigner,
        wallet: depositWalletAddress,
        credentials: initialClient.credentials,
      });
      // The saved session is reused, so the wallet is not asked to sign in again.
      expect(signTypedData).not.toHaveBeenCalled();
    } finally {
      signTypedData.mockRestore();
    }
    expect(restoredClient.hasBuilderApiKey).toBe(false);

    const sessionAddress = privateKeyToAccount(generatePrivateKey()).address;
    let revocationPending = false;
    // Register before authorization: it can create the grant before failing.
    onTestFinished(async () => {
      try {
        if (revocationPending) {
          const errors = await revokeSessionKeyAndWait(
            restoredClient,
            environment,
            sessionAddress,
          );
          if (errors.length > 0) {
            throw new AggregateError(errors, 'Session-key cleanup failed.');
          }
        }
      } finally {
        await restoredClient.endAuthentication();
      }
    }, 600_000);

    revocationPending = true;
    const authorization = await restoredClient.authorizeSessionKey({
      address: sessionAddress,
    });
    expect(authorization.sessionKey.address).toBe(sessionAddress.toLowerCase());
    expect(authorization.sessionKey.scopes).toEqual([SessionKeyKnownScope.ALL]);
    await expect(restoredClient.fetchSessionKeys()).resolves.toContainEqual(
      authorization.sessionKey,
    );

    revocationPending = false;
    expect(
      await revokeSessionKeyAndWait(
        restoredClient,
        environment,
        sessionAddress,
      ),
    ).toEqual([]);
    const remainingSessionKeys = await restoredClient.fetchSessionKeys();
    expect(
      remainingSessionKeys.some(
        (sessionKey) =>
          sessionKey.address.toLowerCase() === sessionAddress.toLowerCase(),
      ),
    ).toBe(false);
  });
});

/**
 * Revokes `address` and waits for the revocation transaction. Registry
 * removal returns before the shared wallet is released, and the next wallet
 * action would be rejected while the transaction is in flight. Returns the
 * errors seen, so cleanup can report them together.
 */
async function revokeSessionKeyAndWait(
  client: SecureClient,
  environment: EnvironmentConfig,
  address: string,
): Promise<unknown[]> {
  const errors: unknown[] = [];
  const originalFetch = globalThis.fetch;
  const revocationUrl = new URL(
    '/v1/wallets/session-signers/revocations',
    environment.predictions.rest,
  );
  let revocationTransaction: GaslessTransactionHandle | undefined;
  const sending = vi
    .spyOn(globalThis, 'fetch')
    .mockImplementation(async (input, init) => {
      const response = await originalFetch(input, init);
      const requestUrl = new URL(input instanceof Request ? input.url : input);
      const method =
        init?.method ?? (input instanceof Request ? input.method : 'GET');
      if (
        response.ok &&
        method === 'POST' &&
        requestUrl.origin === revocationUrl.origin &&
        requestUrl.pathname === revocationUrl.pathname
      ) {
        const revocation = RelayerRevokeSessionSignerResponseSchema.parse(
          await response.clone().json(),
        );
        revocationTransaction = new GaslessTransactionHandle(client, {
          transactionHash: null,
          transactionId: revocation.transactionId,
        });
      }
      return response;
    });

  try {
    await client.revokeSessionKey({
      address: address,
    });
  } catch (error) {
    errors.push(error);
  } finally {
    sending.mockRestore();
  }

  // Registry removal returns before the relayer releases this shared wallet.
  // Wait for the captured submission even if subsequent registry polling failed.
  if (revocationTransaction !== undefined) {
    try {
      console.info(
        `Revocation transaction: ${revocationTransaction.transactionId}`,
      );
    } catch (error) {
      errors.push(error);
    }
    try {
      await revocationTransaction.wait();
    } catch (error) {
      errors.push(error);
    }
  } else if (errors.length === 0) {
    errors.push(new Error('Revocation transaction was not observed.'));
  }
  return errors;
}
