// biome-ignore-all lint/style/noRestrictedImports: msw's Node test server lives at this entrypoint.

import { OrderSide } from '@polymarket/bindings';
import { RelayerTransactionType } from '@polymarket/bindings/relayer';
import {
  buildHmacSignature,
  createPublicClient,
  createSecureClient,
  type Market,
  OrderPostStatus,
  type PublicClient,
  remoteBuilderSigning,
  remotePlatformApiKey,
  type SecureClient,
  SigningError,
} from '@polymarket/client';
import {
  type CreateOwnershipChallengeRequest,
  createOwnershipChallenge,
  fetchExecuteParams,
} from '@polymarket/client/actions';
import {
  type BuilderApiKeyCreds,
  platformApiKey,
} from '@polymarket/client/node';
import { expectPresent } from '@polymarket/types';
import { HttpResponse, http } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, assert, beforeAll, vi } from 'vitest';
import { describe, expect, it, runMeteredTests } from './fixtures';
import { expectAcceptedOrderResponse } from './helpers';
import { findHighVolumeLowPriceMarket } from './markets';
import {
  clientIdOf,
  endAuthenticationAfterTest,
  headerValues,
  obtainL2Credentials,
  type SentRequest,
  sentRequests,
  walletClaim,
} from './session';

const signerUrl = 'http://localhost:4010/api/builder/sign';
const challengeUrl = 'http://localhost:4010/api/auth/challenge';
// Optional: when set, attributed sessions must carry exactly this application ID.
const expectedApplicationId =
  process.env.POLYMARKET_PLATFORM_APPLICATION_ID?.trim() || undefined;

const server = setupServer();

describe('authorization', () => {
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

  describe('remoteBuilderSigning', () => {
    it('authorizes live builder-authenticated requests with remotely signed headers', async ({
      builderCredentials,
      depositWalletAddress,
      environment,
    }) => {
      server.use(
        http.post(signerUrl, async ({ request }) => {
          expect(request.headers.get('content-type')).toBe('application/json');
          expect(request.headers.get('x-remote-auth')).toBe('test-auth');

          const payload = (await request.json()) as {
            body?: string;
            method: 'DELETE' | 'GET' | 'POST';
            path: string;
          };

          expect(payload).toEqual({
            body: undefined,
            method: 'GET',
            path: '/v1/account/transactions/params',
          });

          const timestamp = Math.floor(Date.now() / 1000);

          return HttpResponse.json({
            POLY_BUILDER_API_KEY: builderCredentials.key,
            POLY_BUILDER_PASSPHRASE: builderCredentials.passphrase,
            POLY_BUILDER_SIGNATURE: await buildHmacSignature(
              builderCredentials.secret,
              timestamp,
              payload.method,
              payload.path,
              payload.body,
            ),
            POLY_BUILDER_TIMESTAMP: `${timestamp}`,
          });
        }),
      );
      const client = createPublicClient({
        apiKey: remoteBuilderSigning({
          headers: async () => ({
            'x-remote-auth': 'test-auth',
          }),
          url: signerUrl,
        }),
        environment,
      });

      await expect(
        fetchExecuteParams(client, {
          address: depositWalletAddress,
          type: RelayerTransactionType.SAFE,
        }),
      ).resolves.toBeDefined();
    });

    it('throws SigningError when the remote signer rejects the request', async () => {
      server.use(
        http.post(
          signerUrl,
          () => new HttpResponse('forbidden', { status: 403 }),
        ),
      );
      const authorization = remoteBuilderSigning({ url: signerUrl });
      assert.isDefined(authorization.authorize);

      await expect(
        authorization.authorize(
          { method: 'GET', path: '/v1/builders/trades' },
          { authenticated: true },
        ),
      ).rejects.toBeInstanceOf(SigningError);
    });

    it('throws SigningError when the remote signer returns an invalid payload', async () => {
      server.use(
        http.post(signerUrl, () =>
          HttpResponse.json({ POLY_BUILDER_API_KEY: 'builder-key' }),
        ),
      );
      const authorization = remoteBuilderSigning({ url: signerUrl });
      assert.isDefined(authorization.authorize);

      await expect(
        authorization.authorize(
          { method: 'GET', path: '/v1/builders/trades' },
          { authenticated: true },
        ),
      ).rejects.toBeInstanceOf(SigningError);
    });
  });

  describe('platformApiKey', () => {
    it('attributes login and account requests to the key and renews and logs out without it', async ({
      depositWalletAddress,
      depositWalletSigner,
      environment,
      platformKey,
    }) => {
      const apiKey = platformApiKey(platformKey);
      const fetchSpy = vi.spyOn(globalThis, 'fetch');
      const loggedIn = await createSecureClient({
        apiKey,
        environment,
        signer: depositWalletSigner,
        wallet: depositWalletAddress,
      });
      // Restoring saved credentials renews them before the client returns.
      const restored = await createSecureClient({
        apiKey,
        credentials: loggedIn.credentials,
        environment,
        signer: depositWalletSigner,
        wallet: depositWalletAddress,
      });

      try {
        await restored.listOpenOrders().firstPage();
        expect(clientIdOf(restored.credentials.accessToken)).toEqual(
          expect.any(String),
        );
      } finally {
        await Promise.allSettled([
          restored.endAuthentication(),
          loggedIn.endAuthentication(),
        ]);
      }

      const requests = sentRequests(fetchSpy);
      for (const path of ['/v1/auth/challenge', '/v1/auth/login']) {
        expect(headerValues(requests, path, 'x-api-key')).toEqual([
          platformKey,
        ]);
      }
      for (const path of ['/v1/auth/refresh', '/v1/auth/logout']) {
        expect(headerValues(requests, path, 'x-api-key')).not.toHaveLength(0);
        expect(
          headerValues(requests, path, 'x-api-key').every(
            (value) => value === null,
          ),
        ).toBe(true);
      }
      // The account read carries only the session: no key and no builder signing.
      const [orders] = requests.filter((request) =>
        request.url.pathname.endsWith('/v1/me/orders'),
      );
      expect(orders?.headers.get('x-api-key')).toBeNull();
      expect(orders?.headers.get('authorization')).toMatch(/^Bearer /);
      expect(orders && submissionHeaders(orders)).toEqual([]);
    });

    it('signs in through a backend challenge proxy and logs in directly', async ({
      depositWalletAddress,
      depositWalletSigner,
      environment,
      platformKey,
    }) => {
      const backend = createPublicClient({
        apiKey: platformApiKey(platformKey),
        environment,
      });
      const proxied: CreateOwnershipChallengeRequest[] = [];
      server.use(
        http.post(challengeUrl, async ({ request }) => {
          expect(request.headers.get('x-app-auth')).toBe('test-session');
          expect(request.headers.has('x-api-key')).toBe(false);
          const body =
            (await request.json()) as CreateOwnershipChallengeRequest;
          proxied.push(body);

          return HttpResponse.json(
            await createOwnershipChallenge(backend, body),
          );
        }),
      );
      const fetchSpy = vi.spyOn(globalThis, 'fetch');
      const secureClient = await createSecureClient({
        apiKey: remotePlatformApiKey({
          headers: { 'x-app-auth': 'test-session' },
          url: challengeUrl,
        }),
        environment,
        signer: depositWalletSigner,
        wallet: depositWalletAddress,
      });

      try {
        await secureClient.listOpenOrders().firstPage();
        expect(clientIdOf(secureClient.credentials.accessToken)).toEqual(
          expect.any(String),
        );
      } finally {
        await secureClient.endAuthentication();
      }

      expect(proxied).toHaveLength(1);
      expect(Object.keys(proxied[0] ?? {}).sort()).toEqual([
        'signerAddress',
        'wallet',
      ]);
      const requests = sentRequests(fetchSpy);
      // Only the backend holds the key; the browser logs in without it.
      expect(headerValues(requests, '/v1/auth/challenge', 'x-api-key')).toEqual(
        [platformKey],
      );
      expect(headerValues(requests, '/v1/auth/login', 'x-api-key')).toEqual([
        null,
      ]);
    });

    it('attributes sessions to the application and keeps the application ID across restore, renewal and bind', async ({
      environment,
      platformKey,
      randomEoaSigner,
    }) => {
      const signerAddress = await randomEoaSigner.getAddress();
      const apiKey = platformApiKey(platformKey);
      const attributed = await createSecureClient({
        apiKey,
        environment,
        signer: randomEoaSigner,
        walletSetup: false,
      });
      endAuthenticationAfterTest(attributed);
      const unattributed = await createSecureClient({
        environment,
        signer: randomEoaSigner,
        nonce: 1,
        walletSetup: false,
      });
      endAuthenticationAfterTest(unattributed);
      const applicationId = clientIdOf(attributed.credentials.accessToken);

      expect(applicationId).toEqual(expect.any(String));
      if (expectedApplicationId !== undefined)
        expect(applicationId).toBe(expectedApplicationId);
      expect(clientIdOf(unattributed.credentials.accessToken)).not.toEqual(
        applicationId,
      );

      const restored = await createSecureClient({
        apiKey,
        credentials: attributed.credentials,
        environment,
        signer: randomEoaSigner,
        walletSetup: false,
      });

      endAuthenticationAfterTest(restored);
      expect(clientIdOf(restored.credentials.accessToken)).toBe(applicationId);
      const renewed = await restored.refreshCredentials();
      expect(clientIdOf(renewed.accessToken)).toBe(applicationId);

      await restored.bindCredentials({ wallet: signerAddress });
      expect(walletClaim(restored.credentials.accessToken)).toBe(
        signerAddress.toLowerCase(),
      );
      expect(clientIdOf(restored.credentials.accessToken)).toBe(applicationId);
    });

    it('attributes account reads and wallet reads to the key without application key headers', async ({
      depositWalletAddress,
      depositWalletSigner,
      environment,
      platformKey,
    }) => {
      const secureClient = await createSecureClient({
        apiKey: platformApiKey(platformKey),
        environment,
        signer: depositWalletSigner,
        wallet: depositWalletAddress,
      });
      const fetchSpy = vi.spyOn(globalThis, 'fetch');

      try {
        await secureClient.listOpenOrders().firstPage();
        // Reading execution parameters has no side effect.
        await fetchExecuteParams(secureClient, {
          address: depositWalletAddress,
          type: RelayerTransactionType.WALLET,
        });
      } finally {
        vi.restoreAllMocks();
        await secureClient.endAuthentication();
      }

      const requests = sentRequests(fetchSpy);
      const [orders] = requests.filter((request) =>
        request.url.pathname.endsWith('/v1/me/orders'),
      );
      expect(orders?.headers.get('x-api-key')).toBeNull();
      expect(orders?.headers.get('authorization')).toMatch(/^Bearer /);
      const [executeParams] = requests.filter((request) =>
        request.url.pathname.endsWith('/execute-params'),
      );
      expect(executeParams?.headers.get('authorization')).toMatch(/^Bearer /);
      expect(executeParams && submissionHeaders(executeParams)).toEqual([]);
    });

    it('restores a signer-only session without wallet setup, then binds the deployed Deposit Wallet under the key', async ({
      depositWalletAddress,
      depositWalletSigner,
      environment,
      platformKey,
    }) => {
      const apiKey = platformApiKey(platformKey);
      const initialClient = await createSecureClient({
        apiKey,
        environment,
        signer: depositWalletSigner,
        walletSetup: false,
      });
      endAuthenticationAfterTest(initialClient);
      const signTypedData = vi.spyOn(depositWalletSigner, 'signTypedData');
      const fetchSpy = vi.spyOn(globalThis, 'fetch');
      const onboardingClient = await createSecureClient({
        apiKey,
        credentials: initialClient.credentials,
        environment,
        signer: depositWalletSigner,
        walletSetup: false,
      });

      try {
        const applicationId = clientIdOf(
          onboardingClient.credentials.accessToken,
        );
        expect(applicationId).toEqual(expect.any(String));
        expect(
          walletClaim(onboardingClient.credentials.accessToken),
        ).toBeUndefined();

        await onboardingClient.bindCredentials({
          wallet: depositWalletAddress,
        });

        expect(walletClaim(onboardingClient.credentials.accessToken)).toBe(
          depositWalletAddress.toLowerCase(),
        );
        expect(clientIdOf(onboardingClient.credentials.accessToken)).toBe(
          applicationId,
        );
        await onboardingClient.listOpenOrders().firstPage();
        expect(signTypedData).not.toHaveBeenCalled();
      } finally {
        vi.restoreAllMocks();
        await onboardingClient.endAuthentication();
      }

      const binds = sentRequests(fetchSpy).filter(
        (request) => request.url.pathname === '/v1/auth/bind',
      );
      expect(binds).toHaveLength(1);
      const headers = expectPresent(binds[0]).headers;
      expect(headers.get('authorization')?.startsWith('Bearer ')).toBe(true);
      expect(headers.has('x-api-key')).toBe(false);
    });

    it('signs in through a backend challenge proxy without wallet setup, then binds the deployed Deposit Wallet directly', async ({
      depositWalletAddress,
      depositWalletSigner,
      environment,
      platformKey,
    }) => {
      const backend = createPublicClient({
        apiKey: platformApiKey(platformKey),
        environment,
      });
      const proxied: CreateOwnershipChallengeRequest[] = [];
      server.use(
        http.post(challengeUrl, async ({ request }) => {
          const body =
            (await request.json()) as CreateOwnershipChallengeRequest;
          proxied.push(body);

          return HttpResponse.json(
            await createOwnershipChallenge(backend, body),
          );
        }),
      );
      const apiKey = remotePlatformApiKey({ url: challengeUrl });
      const fetchSpy = vi.spyOn(globalThis, 'fetch');
      const onboardingClient = await createSecureClient({
        apiKey,
        environment,
        signer: depositWalletSigner,
        walletSetup: false,
      });

      try {
        const applicationId = clientIdOf(
          onboardingClient.credentials.accessToken,
        );
        expect(applicationId).toEqual(expect.any(String));
        expect(
          walletClaim(onboardingClient.credentials.accessToken),
        ).toBeUndefined();

        await onboardingClient.bindCredentials({
          wallet: depositWalletAddress,
        });

        expect(walletClaim(onboardingClient.credentials.accessToken)).toBe(
          depositWalletAddress.toLowerCase(),
        );
        expect(clientIdOf(onboardingClient.credentials.accessToken)).toBe(
          applicationId,
        );
        await onboardingClient.listOpenOrders().firstPage();
      } finally {
        vi.restoreAllMocks();
        await onboardingClient.endAuthentication();
      }

      expect(proxied).toHaveLength(1);
      expect(Object.keys(proxied[0] ?? {})).toEqual(['signerAddress']);
      const requests = sentRequests(fetchSpy);
      // Only the backend's challenge carries the key. The browser sends
      // everything else directly to the API without it.
      expect(headerValues(requests, '/v1/auth/challenge', 'x-api-key')).toEqual(
        [platformKey],
      );
      const direct = requests.filter((request) =>
        ['/v1/auth/login', '/v1/auth/bind', '/v1/me/orders'].some((path) =>
          request.url.pathname.endsWith(path),
        ),
      );
      expect(direct).toHaveLength(3);
      for (const request of direct) {
        expect(request.url.origin).toBe(
          new URL(environment.predictions.rest).origin,
        );
        expect(request.headers.get('x-api-key')).toBeNull();
      }
    });

    it('migrates L2 credentials without a wallet under the key, then binds the deployed Deposit Wallet without signing', async ({
      depositWalletAddress,
      depositWalletSigner,
      environment,
      platformKey,
    }) => {
      const saved = await obtainL2Credentials(
        environment,
        depositWalletSigner,
        3,
      );
      const signTypedData = vi.spyOn(depositWalletSigner, 'signTypedData');
      const backend = createPublicClient({
        apiKey: platformApiKey(platformKey),
        environment,
      });
      const migrated = await backend.migrateCredentials({
        credentials: saved,
        signerAddress: await depositWalletSigner.getAddress(),
      });
      const applicationId = clientIdOf(migrated.accessToken);
      const onboardingClient = await createSecureClient({
        credentials: migrated,
        environment,
        signer: depositWalletSigner,
        walletSetup: false,
      });

      try {
        expect(applicationId).toEqual(expect.any(String));
        expect(
          walletClaim(onboardingClient.credentials.accessToken),
        ).toBeUndefined();
        expect(clientIdOf(onboardingClient.credentials.accessToken)).toBe(
          applicationId,
        );

        await onboardingClient.bindCredentials({
          wallet: depositWalletAddress,
        });

        expect(walletClaim(onboardingClient.credentials.accessToken)).toBe(
          depositWalletAddress.toLowerCase(),
        );
        expect(clientIdOf(onboardingClient.credentials.accessToken)).toBe(
          applicationId,
        );
        await onboardingClient.listOpenOrders().firstPage();
        expect(signTypedData).not.toHaveBeenCalled();
      } finally {
        vi.restoreAllMocks();
        await onboardingClient.endAuthentication();
      }
    });

    it('sends the key on every public request, including from the client a session ends into', async ({
      depositWalletAddress,
      depositWalletSigner,
      environment,
      platformKey,
    }) => {
      const apiKey = platformApiKey(platformKey);
      const publicClient = createPublicClient({ apiKey, environment });
      const secureClient = await createSecureClient({
        apiKey,
        environment,
        signer: depositWalletSigner,
        wallet: depositWalletAddress,
      });
      const fetchSpy = vi.spyOn(globalThis, 'fetch');
      try {
        await publicClient.listTags({ pageSize: 1 }).firstPage();
        await secureClient.listOpenOrders().firstPage();
        const ended = await secureClient.endAuthentication();
        await ended.listTags({ pageSize: 1 }).firstPage();
      } finally {
        vi.restoreAllMocks();
      }

      const requests = sentRequests(fetchSpy);
      // A PublicClient has no session, so the key attributes each request.
      expect(headerValues(requests, '/v1/tags', 'x-api-key')).toEqual([
        platformKey,
        platformKey,
      ]);
      // The session in between carries the attribution itself.
      expect(headerValues(requests, '/v1/me/orders', 'x-api-key')).toEqual([
        null,
      ]);
    });

    it.runIf(runMeteredTests)(
      'places and cancels an order on the bearer session under the key',
      // Side effect: places one post-only BUY at the market's minimum price and
      // size, which rests without filling, then cancels it.
      async ({
        depositWalletAddress,
        depositWalletSigner,
        environment,
        onTestFinished,
        platformKey,
        publicClient,
      }) => {
        const market = await findHighVolumeLowPriceMarket(publicClient);
        const secureClient = await createSecureClient({
          apiKey: platformApiKey(platformKey),
          environment,
          signer: depositWalletSigner,
          wallet: depositWalletAddress,
        });
        let restingOrderId: string | undefined;
        onTestFinished(async () => {
          if (restingOrderId !== undefined)
            await secureClient
              .cancelOrder({ orderId: restingOrderId })
              .catch(() => undefined);
          await secureClient.endAuthentication();
        });
        const fetchSpy = vi.spyOn(globalThis, 'fetch');

        const response = await secureClient.placeLimitOrder({
          postOnly: true,
          price: expectPresent(market.trading.minimumTickSize),
          side: OrderSide.BUY,
          size: expectPresent(market.trading.minimumOrderSize),
          tokenId: expectPresent(market.outcomes.yes.tokenId),
        });
        const { orderId, status } = expectAcceptedOrderResponse(response);
        restingOrderId = orderId;
        expect(status).toBe(OrderPostStatus.LIVE);

        const result = await secureClient.cancelOrder({ orderId });
        expect(result.canceled).toContain(orderId);
        restingOrderId = undefined;
        vi.restoreAllMocks();

        // Placement and cancellation both ride on the bearer session alone,
        // with no application key and no builder signing.
        const orderRequests = sentRequests(fetchSpy).filter((request) =>
          request.url.pathname.endsWith('/v1/orders'),
        );
        expect(orderRequests).toHaveLength(2);
        for (const request of orderRequests) {
          expect(request.headers.get('authorization')).toMatch(/^Bearer /);
          expect(request.headers.get('x-api-key')).toBeNull();
          expect(submissionHeaders(request)).toEqual([]);
        }
        expect(clientIdOf(secureClient.credentials.accessToken)).toEqual(
          expect.any(String),
        );
      },
      120_000,
    );

    it.runIf(runMeteredTests)(
      'places and cancels an order from a browser session signed in through the challenge proxy',
      // Side effect: places one post-only BUY at the market's minimum price and
      // size, which rests without filling, then cancels it.
      async ({
        depositWalletAddress,
        depositWalletSigner,
        environment,
        onTestFinished,
        platformKey,
        publicClient,
      }) => {
        const market = await findHighVolumeLowPriceMarket(publicClient);
        const backend = createPublicClient({
          apiKey: platformApiKey(platformKey),
          environment,
        });
        server.use(challengeProxy(backend));
        // The browser does not hold the platform key.
        const secureClient = await createSecureClient({
          apiKey: remotePlatformApiKey({ url: challengeUrl }),
          environment,
          signer: depositWalletSigner,
          wallet: depositWalletAddress,
        });
        let restingOrderId: string | undefined;
        onTestFinished(async () => {
          if (restingOrderId !== undefined)
            await secureClient
              .cancelOrder({ orderId: restingOrderId })
              .catch(() => undefined);
          await secureClient.endAuthentication();
        });
        expect(clientIdOf(secureClient.credentials.accessToken)).toEqual(
          expect.any(String),
        );
        const fetchSpy = vi.spyOn(globalThis, 'fetch');

        const response = await secureClient.placeLimitOrder({
          postOnly: true,
          price: expectPresent(market.trading.minimumTickSize),
          side: OrderSide.BUY,
          size: expectPresent(market.trading.minimumOrderSize),
          tokenId: expectPresent(market.outcomes.yes.tokenId),
        });
        const { orderId, status } = expectAcceptedOrderResponse(response);
        restingOrderId = orderId;
        expect(status).toBe(OrderPostStatus.LIVE);

        const result = await secureClient.cancelOrder({ orderId });
        expect(result.canceled).toContain(orderId);
        restingOrderId = undefined;
        vi.restoreAllMocks();

        // Orders go directly to the API on the bearer session, without the
        // application key and without builder signing.
        const orderRequests = sentRequests(fetchSpy).filter((request) =>
          request.url.pathname.endsWith('/v1/orders'),
        );
        expect(orderRequests).toHaveLength(2);
        for (const request of orderRequests) {
          expect(request.url.origin).toBe(
            new URL(environment.predictions.rest).origin,
          );
          expect(request.headers.get('authorization')).toMatch(/^Bearer /);
          expect(request.headers.get('x-api-key')).toBeNull();
          expect(submissionHeaders(request)).toEqual([]);
        }
      },
      120_000,
    );
  });

  describe('builder-signed orders', () => {
    // Side effect for each test: places one post-only BUY at the market's
    // minimum price and size, which rests without filling, then cancels it.
    it.runIf(runMeteredTests)(
      'places and cancels an order signed by a Builder API Key on the bearer session',
      async ({
        builderAuthentication,
        builderCredentials,
        depositWalletAddress,
        depositWalletSigner,
        environment,
        publicClient,
      }) => {
        const market = await findHighVolumeLowPriceMarket(publicClient);
        const secureClient = await createSecureClient({
          apiKey: builderAuthentication,
          environment,
          signer: depositWalletSigner,
          wallet: depositWalletAddress,
        });

        try {
          const orderRequests = await placeAndCancelRestingOrder(
            secureClient,
            market,
          );
          expect(orderRequests).toHaveLength(2);
          for (const request of orderRequests) {
            expect(request.headers.get('authorization')).toMatch(/^Bearer /);
            expect(request.headers.get('poly_builder_api_key')).toBe(
              builderCredentials.key,
            );
            expect(request.headers.get('poly_builder_signature')).toEqual(
              expect.any(String),
            );
            expect(request.headers.get('x-api-key')).toBeNull();
          }
        } finally {
          await secureClient.endAuthentication();
        }
      },
      120_000,
    );

    it.runIf(runMeteredTests)(
      'places and cancels an order with remote builder signing on the bearer session',
      async ({
        builderCredentials,
        depositWalletAddress,
        depositWalletSigner,
        environment,
        publicClient,
      }) => {
        const market = await findHighVolumeLowPriceMarket(publicClient);
        const signed: string[] = [];
        server.use(remoteBuilderSigner(builderCredentials, signed));
        const secureClient = await createSecureClient({
          apiKey: remoteBuilderSigning({ url: signerUrl }),
          environment,
          signer: depositWalletSigner,
          wallet: depositWalletAddress,
        });

        try {
          const orderRequests = await placeAndCancelRestingOrder(
            secureClient,
            market,
          );
          expect(orderRequests).toHaveLength(2);
          for (const request of orderRequests) {
            expect(request.headers.get('authorization')).toMatch(/^Bearer /);
            expect(request.headers.get('poly_builder_api_key')).toBe(
              builderCredentials.key,
            );
            expect(request.headers.get('x-api-key')).toBeNull();
          }
          // The builder secret stays with the remote signer.
          expect(signed).toEqual(
            expect.arrayContaining(['POST /order', 'DELETE /order']),
          );
        } finally {
          await secureClient.endAuthentication();
        }
      },
      120_000,
    );
  });

  describe('submission keys', () => {
    // Side effect for each test: transfers 1 base unit of collateral
    // (0.000001 pUSD) from the shared Deposit Wallet to its own signer.
    it.runIf(runMeteredTests)(
      'reads and transfers with only the bearer session',
      async ({ depositWalletAddress, depositWalletSigner, environment }) => {
        const secureClient = await createSecureClient({
          environment,
          signer: depositWalletSigner,
          wallet: depositWalletAddress,
        });

        try {
          const { read, transfer } = await readAndTransfer(secureClient);
          for (const request of [read, transfer]) {
            expect(request.headers.get('authorization')).toMatch(/^Bearer /);
            expect(submissionHeaders(request)).toEqual([]);
            expect(request.headers.get('x-api-key')).toBeNull();
          }
        } finally {
          await secureClient.endAuthentication();
        }
      },
      120_000,
    );

    it.runIf(runMeteredTests)(
      'reads and transfers under a platform key without a submission key',
      async ({
        depositWalletAddress,
        depositWalletSigner,
        environment,
        platformKey,
      }) => {
        const secureClient = await createSecureClient({
          apiKey: platformApiKey(platformKey),
          environment,
          signer: depositWalletSigner,
          wallet: depositWalletAddress,
        });

        try {
          const { read, transfer } = await readAndTransfer(secureClient);
          for (const request of [read, transfer]) {
            expect(request.headers.get('authorization')).toMatch(/^Bearer /);
            expect(submissionHeaders(request)).toEqual([]);
            expect(request.headers.get('x-api-key')).toBeNull();
          }
        } finally {
          await secureClient.endAuthentication();
        }
      },
      120_000,
    );

    it.runIf(runMeteredTests)(
      'reads and transfers with remote builder signing and no platform key',
      async ({
        builderCredentials,
        depositWalletAddress,
        depositWalletSigner,
        environment,
      }) => {
        const signed: string[] = [];
        server.use(remoteBuilderSigner(builderCredentials, signed));
        const secureClient = await createSecureClient({
          apiKey: remoteBuilderSigning({ url: signerUrl }),
          environment,
          signer: depositWalletSigner,
          wallet: depositWalletAddress,
        });

        try {
          const { read, transfer } = await readAndTransfer(secureClient);
          for (const request of [read, transfer]) {
            expect(request.headers.get('authorization')).toMatch(/^Bearer /);
            expect(request.headers.get('poly_builder_api_key')).toBe(
              builderCredentials.key,
            );
            expect(request.headers.get('x-api-key')).toBeNull();
          }
          // The builder secret stays with the remote signer.
          expect(signed).toEqual(
            expect.arrayContaining(['GET /data/orders', 'POST /submit']),
          );
        } finally {
          await secureClient.endAuthentication();
        }
      },
      120_000,
    );

    it.runIf(runMeteredTests)(
      'reads and transfers from a browser session signed in through the challenge proxy',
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
        server.use(challengeProxy(backend));
        // The browser does not hold the platform key.
        const secureClient = await createSecureClient({
          apiKey: remotePlatformApiKey({ url: challengeUrl }),
          environment,
          signer: depositWalletSigner,
          wallet: depositWalletAddress,
        });

        try {
          expect(clientIdOf(secureClient.credentials.accessToken)).toEqual(
            expect.any(String),
          );
          const { read, transfer } = await readAndTransfer(secureClient);
          for (const request of [read, transfer]) {
            expect(request.url.origin).toBe(
              new URL(environment.predictions.rest).origin,
            );
            expect(request.headers.get('authorization')).toMatch(/^Bearer /);
            expect(submissionHeaders(request)).toEqual([]);
            expect(request.headers.get('x-api-key')).toBeNull();
          }
        } finally {
          await secureClient.endAuthentication();
        }
      },
      120_000,
    );
  });
});

/** Serves the backend's challenge proxy, which holds the platform key. */
function challengeProxy(backend: PublicClient) {
  return http.post(challengeUrl, async ({ request }) =>
    HttpResponse.json(
      await createOwnershipChallenge(
        backend,
        (await request.json()) as CreateOwnershipChallengeRequest,
      ),
    ),
  );
}

/** Serves a remote builder signer and records each method and path it signs. */
function remoteBuilderSigner(
  credentials: BuilderApiKeyCreds,
  signed: string[],
) {
  return http.post(signerUrl, async ({ request }) => {
    const payload = (await request.json()) as {
      body?: string;
      method: 'DELETE' | 'GET' | 'POST';
      path: string;
    };
    signed.push(`${payload.method} ${payload.path}`);
    const timestamp = Math.floor(Date.now() / 1000);

    return HttpResponse.json({
      POLY_BUILDER_API_KEY: credentials.key,
      POLY_BUILDER_PASSPHRASE: credentials.passphrase,
      POLY_BUILDER_SIGNATURE: await buildHmacSignature(
        credentials.secret,
        timestamp,
        payload.method,
        payload.path,
        payload.body,
      ),
      POLY_BUILDER_TIMESTAMP: `${timestamp}`,
    });
  });
}

/**
 * Reads open orders, then sends 1 base unit of collateral from the account
 * wallet to its signer through a gasless transaction and waits for it.
 * Returns the read request and the gasless submission as sent.
 */
/** Lists the builder and relayer key headers on a request. */
function submissionHeaders(request: SentRequest): string[] {
  return [...request.headers.keys()].filter(
    (name) => name.startsWith('poly_builder_') || name.startsWith('relayer_'),
  );
}

/** Places a resting post-only BUY, cancels it, and returns the order requests as sent. */
async function placeAndCancelRestingOrder(
  secureClient: SecureClient,
  market: Market,
): Promise<SentRequest[]> {
  const fetchSpy = vi.spyOn(globalThis, 'fetch');
  let restingOrderId: string | undefined;
  try {
    const response = await secureClient.placeLimitOrder({
      postOnly: true,
      price: expectPresent(market.trading.minimumTickSize),
      side: OrderSide.BUY,
      size: expectPresent(market.trading.minimumOrderSize),
      tokenId: expectPresent(market.outcomes.yes.tokenId),
    });
    const { orderId, status } = expectAcceptedOrderResponse(response);
    restingOrderId = orderId;
    expect(status).toBe(OrderPostStatus.LIVE);

    const result = await secureClient.cancelOrder({ orderId });
    expect(result.canceled).toContain(orderId);
    restingOrderId = undefined;
  } finally {
    vi.restoreAllMocks();
    if (restingOrderId !== undefined)
      await secureClient
        .cancelOrder({ orderId: restingOrderId })
        .catch(() => undefined);
  }
  return sentRequests(fetchSpy).filter((request) =>
    request.url.pathname.endsWith('/v1/orders'),
  );
}

async function readAndTransfer(secureClient: SecureClient) {
  const fetchSpy = vi.spyOn(globalThis, 'fetch');
  try {
    await secureClient.listOpenOrders().firstPage();
    const handle = await secureClient.transferErc20({
      amount: 1n,
      recipientAddress: secureClient.account.signer,
      tokenAddress: secureClient.environment.contracts.collateralToken,
    });
    await expect(handle.wait()).resolves.toBeTruthy();
  } finally {
    vi.restoreAllMocks();
  }
  const requests = sentRequests(fetchSpy);
  const read = requests.find((request) =>
    request.url.pathname.endsWith('/v1/me/orders'),
  );
  const transfer = requests.find((request) =>
    request.url.pathname.endsWith('/v1/wallets/transactions'),
  );
  if (read === undefined || transfer === undefined)
    throw new Error('Expected a read request and a gasless submission.');
  return { read, transfer };
}
