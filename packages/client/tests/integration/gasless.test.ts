// biome-ignore-all lint/style/noRestrictedImports: msw's Node test server lives at this entrypoint.

import {
  type ApiKeyAuthorization,
  createPublicClient,
  createSecureClient,
  type EnvironmentConfig,
  remotePlatformApiKey,
  type SecureClient,
  type Signer,
  type TransactionOutcome,
  WalletType,
} from '@polymarket/client';
import {
  type CreateOwnershipChallengeRequest,
  createOwnershipChallenge,
} from '@polymarket/client/actions';
import { platformApiKey } from '@polymarket/client/node';
import type { EvmAddress } from '@polymarket/types';
import { HttpResponse, http } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, vi } from 'vitest';
import { describe, expect, it, runMeteredTests } from './fixtures';
import { builderCodeOf, type SentRequest, sentRequests } from './session';

const challengeUrl = 'http://localhost:4010/api/auth/challenge';
const server = setupServer();

beforeAll(() => {
  server.listen({ onUnhandledRequest: 'bypass' });
});

afterEach(() => {
  server.resetHandlers();
  vi.restoreAllMocks();
});

afterAll(() => {
  server.close();
});

describe('Gasless', () => {
  describe('legacy wallet execution', () => {
    it('executes a gasless transaction for a Proxy wallet', async ({
      builderAuthentication,
      environment,
      proxyWalletAddress,
      proxyWalletSigner,
    }) => {
      const secureClient = await createSecureClient({
        apiKey: builderAuthentication,
        environment,
        signer: proxyWalletSigner,
        wallet: proxyWalletAddress,
      });

      expect(secureClient.account.walletType).toBe(WalletType.POLY_PROXY);

      await expect(
        executeRepresentativeGaslessTransaction(
          secureClient,
          'Test legacy Proxy wallet gasless execution',
        ),
      ).resolves.toBeTruthy();
    });

    it('executes a gasless transaction for a Safe wallet', async ({
      builderAuthentication,
      environment,
      safeWalletAddress,
      safeWalletSigner,
    }) => {
      const secureClient = await createSecureClient({
        apiKey: builderAuthentication,
        environment,
        signer: safeWalletSigner,
        wallet: safeWalletAddress,
      });

      expect(secureClient.account.walletType).toBe(WalletType.GNOSIS_SAFE);

      await expect(
        executeRepresentativeGaslessTransaction(
          secureClient,
          'Test legacy Safe wallet gasless execution',
        ),
      ).resolves.toBeTruthy();
    });

    it('executes a gasless transaction for a Proxy wallet on the Session alone', async ({
      environment,
      proxyWalletAddress,
      proxyWalletSigner,
    }) => {
      const submission = await executeLegacyGaslessWith({
        environment,
        signer: proxyWalletSigner,
        wallet: proxyWalletAddress,
        walletType: WalletType.POLY_PROXY,
      });

      expectSession(submission);
      expect(applicationKeyHeaders(submission)).toEqual([]);
    });

    it('executes a gasless transaction for a Safe wallet on the Session alone', async ({
      environment,
      safeWalletAddress,
      safeWalletSigner,
    }) => {
      const submission = await executeLegacyGaslessWith({
        environment,
        signer: safeWalletSigner,
        wallet: safeWalletAddress,
        walletType: WalletType.GNOSIS_SAFE,
      });

      expectSession(submission);
      expect(applicationKeyHeaders(submission)).toEqual([]);
    });

    it('executes a gasless transaction for a Proxy wallet with a deprecated Relayer API Key configured', async ({
      environment,
      proxyWalletAddress,
      proxyWalletSigner,
      relayerAuthentication,
    }) => {
      const submission = await executeLegacyGaslessWith({
        apiKey: relayerAuthentication,
        environment,
        signer: proxyWalletSigner,
        wallet: proxyWalletAddress,
        walletType: WalletType.POLY_PROXY,
      });

      expectSession(submission);
      expect(applicationKeyHeaders(submission)).toEqual([]);
    });

    it('executes a gasless transaction for a Safe wallet with a deprecated Relayer API Key configured', async ({
      environment,
      relayerAuthentication,
      safeWalletAddress,
      safeWalletSigner,
    }) => {
      const submission = await executeLegacyGaslessWith({
        apiKey: relayerAuthentication,
        environment,
        signer: safeWalletSigner,
        wallet: safeWalletAddress,
        walletType: WalletType.GNOSIS_SAFE,
      });

      expectSession(submission);
      expect(applicationKeyHeaders(submission)).toEqual([]);
    });
  });
});

describe('Gasless authentication setups', () => {
  // Side effect for each test: moves 10 base units of collateral
  // (0.00001 pUSD) from the shared Deposit Wallet to its own signer.
  it.runIf(runMeteredTests)(
    'sends a gasless transaction under a Platform API Key with application attribution and no application key headers',
    async ({
      depositWalletAddress,
      depositWalletSigner,
      environment,
      platformKey,
    }) => {
      const { submission, accessToken } = await transferWith({
        apiKey: platformApiKey(platformKey),
        environment,
        signer: depositWalletSigner,
        wallet: depositWalletAddress,
      });

      expectSession(submission);
      expect(applicationKeyHeaders(submission)).toEqual([]);
      expect(builderCodeOf(accessToken)).toEqual(expect.any(String));
    },
    120_000,
  );

  it.runIf(runMeteredTests)(
    'sends a gasless transaction from a browser session signed in through the challenge proxy',
    async ({
      depositWalletAddress,
      depositWalletSigner,
      environment,
      platformKey,
    }) => {
      const backend = createPublicClient({
        apiKey: platformApiKey(platformKey),
        environment,
      });
      server.use(
        http.post(challengeUrl, async ({ request }) =>
          HttpResponse.json(
            await createOwnershipChallenge(
              backend,
              (await request.json()) as CreateOwnershipChallengeRequest,
            ),
          ),
        ),
      );
      const { submission, accessToken } = await transferWith({
        apiKey: remotePlatformApiKey({ url: challengeUrl }),
        environment,
        signer: depositWalletSigner,
        wallet: depositWalletAddress,
      });

      expectSession(submission);
      expect(applicationKeyHeaders(submission)).toEqual([]);
      expect(builderCodeOf(accessToken)).toEqual(expect.any(String));
    },
    120_000,
  );

  it.runIf(runMeteredTests)(
    'sends a gasless transaction signed by a Builder API Key',
    async ({
      builderAuthentication,
      builderCredentials,
      depositWalletAddress,
      depositWalletSigner,
      environment,
    }) => {
      const { submission, accessToken } = await transferWith({
        apiKey: builderAuthentication,
        environment,
        signer: depositWalletSigner,
        wallet: depositWalletAddress,
      });

      expectSession(submission);
      expect(submission.headers.get('poly_builder_api_key')).toBe(
        builderCredentials.key,
      );
      expect(submission.headers.get('poly_builder_signature')).toEqual(
        expect.any(String),
      );
      expect(builderCodeOf(accessToken)).toBeUndefined();
    },
    120_000,
  );

  it.runIf(runMeteredTests)(
    'sends a gasless transaction with a deprecated Relayer API Key configured and no application key headers',
    async ({
      depositWalletAddress,
      depositWalletSigner,
      environment,
      relayerAuthentication,
    }) => {
      const { submission, accessToken } = await transferWith({
        apiKey: relayerAuthentication,
        environment,
        signer: depositWalletSigner,
        wallet: depositWalletAddress,
      });

      expectSession(submission);
      expect(applicationKeyHeaders(submission)).toEqual([]);
      expect(builderCodeOf(accessToken)).toBeUndefined();
    },
    120_000,
  );
});

/** Sends 10 base units of collateral to the signer and returns the gasless submission as sent. */
async function transferWith(setup: {
  apiKey: ApiKeyAuthorization;
  environment: EnvironmentConfig;
  signer: Signer;
  wallet: EvmAddress;
}): Promise<{ accessToken: string; submission: SentRequest }> {
  const secureClient = await createSecureClient(setup);
  const fetchSpy = vi.spyOn(globalThis, 'fetch');
  try {
    const handle = await secureClient.transferErc20({
      amount: 10n,
      recipientAddress: secureClient.account.signer,
      tokenAddress: secureClient.environment.contracts.collateralToken,
    });
    await expect(handle.wait()).resolves.toBeTruthy();
    const submission = sentRequests(fetchSpy).find((request) =>
      request.url.pathname.endsWith('/v1/wallets/transactions'),
    );
    if (submission === undefined)
      throw new Error('Expected a gasless submission.');
    return { accessToken: secureClient.credentials.accessToken, submission };
  } finally {
    fetchSpy.mockRestore();
    await secureClient.endAuthentication();
  }
}

/** Approves collateral from a legacy wallet and returns the gasless submission as sent. */
async function executeLegacyGaslessWith(setup: {
  apiKey?: ApiKeyAuthorization;
  environment: EnvironmentConfig;
  signer: Signer;
  wallet: EvmAddress;
  walletType: WalletType;
}): Promise<SentRequest> {
  const { walletType, ...config } = setup;
  const secureClient = await createSecureClient(config);
  const fetchSpy = vi.spyOn(globalThis, 'fetch');
  try {
    expect(secureClient.account.walletType).toBe(walletType);
    await expect(
      executeRepresentativeGaslessTransaction(
        secureClient,
        'Test legacy wallet gasless execution without a Builder API Key',
      ),
    ).resolves.toBeTruthy();
    const submission = sentRequests(fetchSpy).find((request) =>
      request.url.pathname.endsWith('/v1/wallets/transactions'),
    );
    if (submission === undefined)
      throw new Error('Expected a gasless submission.');
    return submission;
  } finally {
    fetchSpy.mockRestore();
    await secureClient.endAuthentication();
  }
}

function expectSession(submission: SentRequest) {
  expect(submission.headers.get('authorization')).toMatch(/^Bearer /);
  expect(submission.headers.get('x-api-key')).toBeNull();
  expect(relayerKeyHeaders(submission)).toEqual([]);
}

function relayerKeyHeaders(request: SentRequest): string[] {
  return [...request.headers.keys()].filter((name) =>
    name.startsWith('relayer_'),
  );
}

function applicationKeyHeaders(request: SentRequest): string[] {
  return [...request.headers.keys()].filter(
    (name) => name.startsWith('poly_builder_') || name.startsWith('relayer_'),
  );
}

async function executeRepresentativeGaslessTransaction(
  secureClient: SecureClient,
  metadata: string,
): Promise<TransactionOutcome> {
  const handle = await secureClient.approveErc20({
    amount: 'max',
    metadata,
    spenderAddress: secureClient.environment.contracts.standardExchange,
    tokenAddress: secureClient.environment.contracts.collateralToken,
  });

  return handle.wait();
}
