import { OrderSide } from '@polymarket/bindings';
import { RelayerRevokeSessionSignerResponseSchema } from '@polymarket/bindings/relayer';
import {
  createSecureClient,
  type EnvironmentConfig,
  type SecureClient,
  SessionKeyKnownScope,
  SignerType,
  TransferPerpsCollateralError,
  UserInputError,
} from '@polymarket/client';
import { GaslessTransactionHandle } from '@polymarket/client/actions';
import { platformApiKey } from '@polymarket/client/node';
import { privateKey } from '@polymarket/client/viem';
import { http } from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { vi } from 'vitest';
import { describe, expect, it, runMeteredTests } from './fixtures';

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

  // Live side effects: authorizes and revokes an on-chain session-key grant on
  // the shared Deposit Wallet. Places no orders.
  it.runIf(runMeteredTests)(
    'authorizes a session key, signs in with it, and revokes it',
    async ({
      annotate,
      environment,
      onTestFinished,
      secureClientWithDepositWallet: owner,
    }) => {
      const sessionSigner = privateKey(generatePrivateKey(), {
        transport: http(environment.rpc),
      });
      const sessionAddress = await sessionSigner.getAddress();
      let revocationPending = true;

      // Register before authorization: it can create the grant before failing.
      onTestFinished(async () => {
        if (!revocationPending) return;
        const errors = await revokeSessionKeyAndWait(
          owner,
          environment,
          sessionAddress,
        );
        if (errors.length > 0) {
          throw new AggregateError(errors, 'Session-key cleanup failed.');
        }
      }, 600_000);

      const earliestExpiry =
        Math.floor(Date.now() / 1_000) + SESSION_KEY_LIFETIME_SECONDS;
      const authorization = await owner.authorizeSessionKey({
        address: sessionAddress,
      });
      const latestExpiry =
        Math.floor(Date.now() / 1_000) + SESSION_KEY_LIFETIME_SECONDS;

      annotate(`Session address: ${sessionAddress}`);
      expect(authorization.transaction.transactionHash).toMatch(
        /^0x[0-9a-f]{64}$/i,
      );
      const { validUntil } = authorization.sessionKey;
      expect(validUntil).toBeGreaterThanOrEqual(earliestExpiry);
      expect(validUntil).toBeLessThanOrEqual(latestExpiry);
      expect(authorization.sessionKey).toEqual({
        address: sessionAddress.toLowerCase(),
        scopes: [SessionKeyKnownScope.ALL],
        validUntil,
      });
      await expect(owner.fetchSessionKeys()).resolves.toContainEqual(
        authorization.sessionKey,
      );

      // The session key signs in to the owner's wallet and reads its orders.
      const sessionClient = await createSecureClient({
        environment,
        signer: sessionSigner,
        wallet: owner.account.wallet,
      });
      expect(sessionClient.account.signerType).toBe(SignerType.SESSION_KEY);
      const sessionOrders = await sessionClient.listOpenOrders().firstPage();
      expect(Array.isArray(sessionOrders.items)).toBe(true);

      // Owner-only actions are refused before anything is signed or sent.
      const signing = vi.spyOn(sessionClient.signer, 'signTypedData');
      const sending = vi.spyOn(globalThis, 'fetch');
      try {
        await expect(
          sessionClient.requestComboQuote({
            amount: 1,
            direction: OrderSide.BUY,
            legPositionIds: ['1', '2'],
          }),
        ).rejects.toThrow('Combos is not supported with Session Keys');
        await expect(
          sessionClient.transferPerpsCollateral({
            // Stay non-transferable even if the owner check regresses.
            amount: '0',
            recipient: owner.account.signer,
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

      revocationPending = false;
      expect(
        await revokeSessionKeyAndWait(owner, environment, sessionAddress),
      ).toEqual([]);
      const remainingSessionKeys = await owner.fetchSessionKeys();
      expect(
        remainingSessionKeys.some(
          (sessionKey) =>
            sessionKey.address.toLowerCase() === sessionAddress.toLowerCase(),
        ),
      ).toBe(false);
    },
  );

  // Live side effects: authorizes and revokes an on-chain session-key grant on
  // the shared Deposit Wallet.
  it.runIf(runMeteredTests)(
    'authorizes and revokes a session key from a restored session',
    async ({
      depositWalletAddress,
      depositWalletSigner,
      environment,
      onTestFinished,
      platformKey,
    }) => {
      const apiKey = platformApiKey(platformKey);
      const initialClient = await createSecureClient({
        apiKey,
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
          apiKey,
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
      expect(authorization.sessionKey.address).toBe(
        sessionAddress.toLowerCase(),
      );
      expect(authorization.sessionKey.scopes).toEqual([
        SessionKeyKnownScope.ALL,
      ]);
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
    },
  );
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
