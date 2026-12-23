import { createHmac } from 'node:crypto';
import { inspect } from 'node:util';
import {
  type BearerCredentials,
  OrderSide,
  OrderType,
  TokenIdSchema,
} from '@polymarket/bindings';
import type { SignatureType } from '@polymarket/bindings/clob';
import {
  type EvmAddress,
  expectEvmAddress,
  expectEvmSignature,
  expectHexString,
} from '@polymarket/types';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { login, migrateCredentials } from './actions/identity';
import {
  BaseSecureClient,
  CreateSecureClientError,
  createPublicClient,
  createSecureClient,
} from './clients';
import type { ClientCredentials } from './credentials';
import { forkEnvironmentConfig } from './environments';
import {
  RequestRejectedError,
  SignerMismatchError,
  TransportError,
} from './errors';
// biome-ignore lint/style/noRestrictedImports: This test sends requests through the server-only platform key adapter.
import { builderApiKey, platformApiKey } from './node';
import { protectRequestErrors } from './request-errors';
import type { Signer } from './types';
import { deriveBeaconDepositWalletAddress } from './wallet';
import { TestWebSocket } from './websockets/testing';

const address = expectEvmAddress('0x0000000000000000000000000000000000000001');
const root = 'https://synthetic.invalid';
const environment = forkEnvironmentConfig({
  name: 'controlled-auth-boundary',
  predictions: { rest: `${root}/` },
});
const l2Credentials = {
  key: 'synthetic-l2-key',
  secret: btoa('synthetic-hmac-secret'),
  passphrase: 'synthetic-passphrase',
};
const signature = expectEvmSignature(`0x${'1'.repeat(130)}`);
function clobAuthTypedData(signerAddress: string, chainId: number) {
  return {
    domain: { name: 'ClobAuthDomain', version: '1', chainId },
    types: {
      EIP712Domain: [
        { name: 'name', type: 'string' },
        { name: 'version', type: 'string' },
        { name: 'chainId', type: 'uint256' },
      ],
      ClobAuth: [
        { name: 'address', type: 'address' },
        { name: 'timestamp', type: 'string' },
        { name: 'nonce', type: 'uint256' },
        { name: 'message', type: 'string' },
      ],
    },
    primaryType: 'ClobAuth',
    message: {
      address: signerAddress.toLowerCase(),
      timestamp: '1700000000',
      nonce: '0',
      message: 'This message attests that I control the given wallet',
    },
  };
}
const typedData = clobAuthTypedData(address, environment.chainId);
function tokens(
  sequence = 0,
  seconds = 900,
  identity: {
    signer: EvmAddress;
    wallet?: EvmAddress;
    signatureType?: SignatureType;
    clobApiKey?: string;
  } = {
    signer: address,
    wallet: address,
    signatureType: 0,
    clobApiKey: l2Credentials.key,
  },
) {
  return {
    identity,
    accessToken: `access-${sequence}`,
    refreshToken: `synthetic-refresh-${sequence}`,
    expiresIn: seconds,
    refreshExpiresIn: 3600,
  };
}
function sessionMetadata<T>({
  identity,
  expiresIn,
}: {
  identity: T;
  expiresIn: number;
}) {
  return Response.json({ identity, expiresIn });
}
function expiredAccessToken() {
  return Response.json({ code: 'expired_access_token' }, { status: 401 });
}
function saved(pair: BearerCredentials): ClientCredentials {
  return {
    accessToken: pair.accessToken,
    refreshToken: pair.refreshToken,
  };
}
function signer(): Signer {
  return {
    getAddress: vi.fn(async () => address),
    signTypedData: vi.fn(async () => signature),
    signMessage: vi.fn(),
    sendTransaction: vi.fn(),
  };
}
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('gateway public authentication boundary', () => {
  it('signs the served challenge, sends wallet on challenge only and logs in directly', async () => {
    const walletSigner = signer();
    const loginTokens = tokens();
    const requests: Request[] = [];
    const fetch = vi.fn<typeof globalThis.fetch>(async (input, init) => {
      const request = new Request(input, init);
      requests.push(request.clone());
      if (request.url.endsWith('/challenge'))
        return Response.json(
          {
            challengeId: '00000000-0000-4000-8000-000000000001',
            typedData,
            expiresAt: new Date(Date.now() + 90_000).toISOString(),
          },
          { status: 201 },
        );
      return Response.json(loginTokens);
    });
    const pair = await login(createPublicClient({ environment, fetch }), {
      signer: walletSigner,
      wallet: address,
    });
    expect(pair).toEqual({
      accessToken: loginTokens.accessToken,
      refreshToken: loginTokens.refreshToken,
    });
    expect(walletSigner.signTypedData).toHaveBeenCalledExactlyOnceWith(
      typedData,
    );
    expect(await requests[0]?.json()).toEqual({
      signer: address,
      wallet: address,
    });
    expect(await requests[1]?.json()).toEqual({
      ownership: {
        challenge_id: '00000000-0000-4000-8000-000000000001',
        signature,
      },
    });
    expect(requests.map((r) => r.url)).toEqual([
      `${root}/v1/auth/challenge`,
      `${root}/v1/auth/login`,
    ]);
  });

  it('delivers cookie login, migration and wallet binding without exposing a credential pair', async () => {
    vi.useFakeTimers();
    const walletSigner = signer();
    let revoked = false;
    let accessExpired = false;
    const calls: string[] = [];
    const signerOnly = { identity: { signer: address }, expiresIn: 300 };
    let metadata = signerOnly;
    const wallet = deriveBeaconDepositWalletAddress(
      address,
      environment.walletDerivation,
    );
    const bound = {
      identity: { signer: address, wallet, signatureType: 3 },
      expiresIn: 300,
    };
    const fetch: typeof globalThis.fetch = async (input, init) => {
      const request = new Request(input, init);
      expect(request.credentials).toBe('include');
      expect(request.headers.has('authorization')).toBe(false);
      expect(request.headers.has('x-api-key')).toBe(false);
      const path = new URL(request.url).pathname;
      calls.push(path);
      if (request.body !== null) {
        const body = await request.json();
        expect(body).not.toHaveProperty('authMode');
        if (path === '/v1/auth/challenge')
          expect(body).toEqual({ signer: address });
      }
      switch (path) {
        case '/v1/events':
          return Response.json({ events: [] });
        case '/v1/auth/challenge':
          return Response.json({
            challengeId: '00000000-0000-4000-8000-000000000001',
            typedData,
            expiresAt: new Date(Date.now() + 90000).toISOString(),
          });
        case '/v1/auth/migrate':
        case '/v1/auth/login':
          return Response.json(signerOnly);
        case '/v1/auth/session':
          return accessExpired
            ? Response.json({ code: 'invalid_access_token' }, { status: 401 })
            : Response.json(metadata);
        case '/v1/auth/refresh':
          expect(request.method).toBe('POST');
          expect(request.body).toBeNull();
          expect(request.headers.has('content-type')).toBe(false);
          if (revoked)
            return Response.json(
              { code: 'invalid_refresh_token' },
              { status: 401 },
            );
          accessExpired = false;
          return Response.json(metadata);
        case '/v1/auth/bind':
          metadata = bound;
          return Response.json(metadata);
        case '/v1/orders':
          return Response.json([]);
        case '/v1/auth/logout':
          return new Response(null, { status: 204 });
        default:
          throw new Error(`Unexpected route ${path}`);
      }
    };
    const options = { authMode: 'cookie' as const, environment, fetch };
    const web = createPublicClient(options);
    await expect(web.predictions.get('/v1/events')).resolves.toEqual({
      events: [],
    });
    await expect(web.login({ signer: walletSigner })).resolves.toBeNull();
    await expect(
      web.migrateCredentials({
        signerAddress: address,
        credentials: l2Credentials,
      }),
    ).resolves.toBeNull();
    accessExpired = true;
    const onCredentialsChanged = vi.fn();
    const onRefreshFailed = vi.fn();
    const secure = await createSecureClient({
      ...options,
      apiKey: platformApiKey('synthetic-platform-key'),
      onCredentialsChanged,
      onRefreshFailed,
      signer: walletSigner,
      walletSetup: false,
    });
    expect(secure.credentials).toBeNull();
    expect(secure.account.wallet).toBe(wallet);
    await expect(secure.bindCredentials({ wallet })).resolves.toBeNull();
    await expect(secure.bindCredentials({ wallet })).resolves.toBeNull();
    await expect(secure.predictions.get('/v1/orders')).resolves.toEqual([]);
    expect(onRefreshFailed).not.toHaveBeenCalled();
    revoked = true;
    await vi.advanceTimersByTimeAsync(270_000);
    expect(onRefreshFailed).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ code: 'invalid_refresh_token' }),
    );
    await expect(secure.predictions.get('/v1/orders')).rejects.toMatchObject({
      code: 'invalid_refresh_token',
    });
    const predictions = secure.predictions;
    const loggedOut = await secure.endAuthentication();
    await expect(predictions.get('/v1/auth/session')).rejects.toThrow();
    expect(loggedOut.login).toBeTypeOf('function');
    expect(onCredentialsChanged).not.toHaveBeenCalled();
    expect(calls).toEqual([
      '/v1/events',
      '/v1/auth/challenge',
      '/v1/auth/login',
      '/v1/auth/migrate',
      '/v1/auth/session',
      '/v1/auth/refresh',
      '/v1/auth/session',
      '/v1/auth/bind',
      '/v1/orders',
      '/v1/auth/refresh',
      '/v1/auth/logout',
    ]);
  });

  it.each([
    'cookie',
    'bearer',
  ] as const)('uses the %s session’s current CLOB key ID for single and batch orders', async (mode) => {
    vi.useFakeTimers();
    const identity = {
      signer: address,
      wallet: address,
      signatureType: 0,
    } as const;
    let clobApiKey: string | undefined;
    const owners: string[] = [];
    const fetch: typeof globalThis.fetch = async (input, init) => {
      const request = new Request(input, init);
      const path = new URL(request.url).pathname;
      const metadata = {
        identity: { ...identity, clobApiKey },
        expiresIn: 900,
      };
      if (path === '/v1/auth/session') return Response.json(metadata);
      if (path === '/v1/auth/refresh')
        return Response.json(
          mode === 'cookie' ? metadata : { ...tokens(), ...metadata },
        );
      if (path === '/v1/orders' || path === '/v1/orders/batch') {
        const payload = await request.json();
        for (const order of Array.isArray(payload) ? payload : [payload])
          owners.push(order.owner);
        const result = {
          success: true,
          orderID: 'order-1',
          errorMsg: '',
          status: 'live',
          makingAmount: '',
          takingAmount: '',
        };
        return Response.json(Array.isArray(payload) ? [result] : result);
      }
      throw new Error(`Unexpected route: ${path}`);
    };
    const options = {
      signer: signer(),
      walletSetup: false,
      environment,
      fetch,
    };
    const client =
      mode === 'cookie'
        ? await createSecureClient({ ...options, authMode: 'cookie' })
        : await createSecureClient({
            ...options,
            credentials: saved(tokens()),
          });
    const order = {
      builder: expectHexString('0x00'),
      expiration: 0,
      maker: address,
      makerAmount: '1',
      metadata: expectHexString('0x00'),
      orderType: OrderType.GTC,
      salt: '1',
      side: OrderSide.BUY,
      signature,
      signatureType: 0 as const,
      signer: address,
      takerAmount: '2',
      timestamp: '1',
      tokenId: TokenIdSchema.parse('1'),
    };
    try {
      await expect(client.postOrder(order)).rejects.toThrow(
        'no trading identity',
      );
      clobApiKey = 'key-one';
      await vi.advanceTimersToNextTimerAsync();
      await client.postOrder(order);
      clobApiKey = 'key-two';
      await vi.advanceTimersToNextTimerAsync();
      await client.postOrders([order]);
      expect(owners).toEqual(['key-one', 'key-two']);
    } finally {
      client.closeAuthenticationSession();
      await client.closeSubscriptions();
    }
  });

  it('rejects bearer delivery or an incomplete wallet identity in cookie mode', async () => {
    for (const response of [
      tokens(),
      { ...tokens(), identity: { signer: address } },
      { identity: { signer: address, wallet: address }, expiresIn: 300 },
    ]) {
      const web = createPublicClient({
        environment,
        authMode: 'cookie',
        fetch: async () => Response.json(response),
      });
      await expect(
        web.migrateCredentials({
          signerAddress: address,
          credentials: l2Credentials,
        }),
      ).rejects.toMatchObject({ name: 'UnexpectedResponseError' });
    }
    const bearer = createPublicClient({
      environment,
      fetch: async () =>
        Response.json({ identity: { signer: address }, expiresIn: 300 }),
    });
    await expect(
      bearer.migrateCredentials({
        signerAddress: address,
        credentials: l2Credentials,
      }),
    ).rejects.toMatchObject({ name: 'UnexpectedResponseError' });
  });

  it('migrates with canonical seconds/HMAC proof without transmitting the secret or asking for a signature', async () => {
    vi.useFakeTimers({ now: new Date('2026-10-19T12:00:00Z') });
    const fetch = vi.fn<typeof globalThis.fetch>(async (input, init) => {
      const request = new Request(input, init);
      expect(request.url).toBe(`${root}/v1/auth/migrate`);
      const body = await request.json();
      expect(body).toEqual({
        signer: address,
        wallet: address,
        timestamp: '1792411200',
        clob_api_key: l2Credentials.key,
        clob_passphrase: l2Credentials.passphrase,
        clob_signature: createHmac(
          'sha256',
          Buffer.from(l2Credentials.secret, 'base64'),
        )
          .update('1792411200GET/auth/api-keys')
          .digest('base64')
          .replaceAll('+', '-')
          .replaceAll('/', '_'),
      });
      expect(JSON.stringify(body)).not.toContain(l2Credentials.secret);
      return Response.json(tokens());
    });
    const client = createPublicClient({ environment, fetch });
    await expect(
      migrateCredentials(client, {
        signerAddress: address,
        wallet: address,
        credentials: l2Credentials,
      }),
    ).resolves.toHaveProperty('refreshToken');
  });

  it('automatically migrates supplied L2 credentials without signing or notifying persistence', async () => {
    const walletSigner = signer();
    const changed = vi.fn();
    const pair = tokens();
    const fetch = vi.fn<typeof globalThis.fetch>(async (input, init) => {
      const request = new Request(input, init);
      expect(request.url).toBe(`${root}/v1/auth/migrate`);
      expect(await request.json()).toMatchObject({
        signer: address,
        wallet: address,
      });
      return Response.json(pair);
    });
    const client = await createSecureClient({
      environment,
      fetch,
      signer: walletSigner,
      wallet: address,
      credentials: l2Credentials,
      onCredentialsChanged: changed,
    });
    expect(client.credentials).toEqual(saved(pair));
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(changed).not.toHaveBeenCalled();
    expect(walletSigner.signTypedData).not.toHaveBeenCalled();
    client.closeAuthenticationSession();
    await client.closeSubscriptions();
  });

  it('rejects failed automatic migration without signing or notifying persistence', async () => {
    const walletSigner = signer();
    const changed = vi.fn();
    const fetch = vi.fn<typeof globalThis.fetch>(async () =>
      Response.json({ code: 'invalid_credentials' }, { status: 401 }),
    );
    await expect(
      createSecureClient({
        environment,
        fetch,
        signer: walletSigner,
        wallet: address,
        credentials: l2Credentials,
        onCredentialsChanged: changed,
      }),
    ).rejects.toMatchObject({ status: 401 });
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(changed).not.toHaveBeenCalled();
    expect(walletSigner.signTypedData).not.toHaveBeenCalled();
  });

  it('binds saved credentials without a wallet to the requested wallet without signing again', async () => {
    const pair = tokens(0, 900, { signer: address });
    const bound = tokens(1);
    const paths: string[] = [];
    const changed = vi.fn();
    const walletSigner = signer();
    const apiKey = platformApiKey('synthetic-platform-key');
    const resolvePlatformKey = vi.spyOn(apiKey, 'authorize');
    const fetch = vi.fn<typeof globalThis.fetch>(async (input, init) => {
      const request = new Request(input, init);
      expect(request.headers.has('x-api-key')).toBe(false);
      expect(request.headers.get('x-test-environment')).toBe('retained');
      const path = new URL(request.url).pathname;
      paths.push(path);
      if (path === '/v1/auth/session') return sessionMetadata(pair);
      if (path === '/v1/auth/bind') {
        expect(request.headers.get('authorization')).toBe(
          `Bearer ${pair.accessToken}`,
        );
        expect(await request.json()).toEqual({ wallet: address });
        return Response.json({
          accessToken: bound.accessToken,
          identity: bound.identity,
          expiresIn: 900,
        });
      }
      throw new Error(`Unexpected route: ${path}`);
    });
    const client = await createSecureClient({
      apiKey,
      environment: forkEnvironmentConfig(
        {
          name: 'session-headers',
          predictions: {
            headers: {
              'X-API-Key': 'synthetic-default-key',
              'X-Test-Environment': 'retained',
            },
          },
        },
        environment,
      ),
      fetch,
      signer: walletSigner,
      wallet: address,
      credentials: saved(pair),
      onCredentialsChanged: changed,
    });
    try {
      expect(paths).toEqual(['/v1/auth/session', '/v1/auth/bind']);
      expect(
        resolvePlatformKey.mock.calls.map(([request, context]) => [
          request.path,
          request.body,
          context.auth,
        ]),
      ).toEqual([
        ['/v1/auth/session', undefined, 'session'],
        ['/v1/auth/bind', undefined, 'session'],
      ]);
      expect(client.account.wallet).toBe(address);
      expect(client.credentials).toEqual({
        accessToken: bound.accessToken,
        refreshToken: pair.refreshToken,
      });
      expect(changed).toHaveBeenLastCalledWith(client.credentials);
      expect(walletSigner.signTypedData).not.toHaveBeenCalled();
    } finally {
      client.closeAuthenticationSession();
      await client.closeSubscriptions();
    }
  });

  it('rejects saved credentials for a different wallet without refreshing', async () => {
    const depositWallet = deriveBeaconDepositWalletAddress(
      address,
      environment.walletDerivation,
    );
    const rebound = walletPair(depositWallet, 1);
    const changed = vi.fn();
    const fetch = vi.fn<typeof globalThis.fetch>(async (input, init) => {
      const path = new URL(new Request(input, init).url).pathname;
      if (path === '/v1/auth/session') return sessionMetadata(rebound);
      throw new Error(`Unexpected route: ${path}`);
    });
    await expect(
      createSecureClient({
        environment,
        fetch,
        signer: signer(),
        wallet: address,
        credentials: saved(rebound),
        walletSetup: false,
        onCredentialsChanged: changed,
      }),
    ).rejects.toMatchObject({
      name: 'UserInputError',
      message: expect.stringContaining(depositWallet),
    });
    expect(fetch).toHaveBeenCalledOnce();
    expect(changed).not.toHaveBeenCalled();
  });

  it.each([
    'bearer',
    'cookie',
  ] as const)('rejects a restored %s session that another client rebinds during the deployment lookup', async (mode) => {
    const depositWallet = deriveBeaconDepositWalletAddress(
      address,
      environment.walletDerivation,
    );
    const pair = walletPair(depositWallet, 0);
    const paths: string[] = [];
    const fetch = vi.fn<typeof globalThis.fetch>(async (input, init) => {
      const path = new URL(new Request(input, init).url).pathname;
      paths.push(path);
      if (path === '/v1/auth/session') return sessionMetadata(pair);
      if (path === '/v1/auth/refresh') {
        const rebound = tokens(2);
        return mode === 'cookie'
          ? sessionMetadata(rebound)
          : Response.json(rebound);
      }
      if (path === '/v1/wallets/deployed')
        return paths.length === 2
          ? Response.json({ code: 'expired_access_token' }, { status: 401 })
          : Response.json({ deployed: true });
      throw new Error(`Unexpected route: ${path}`);
    });
    await expect(
      createSecureClient({
        environment,
        fetch,
        signer: signer(),
        wallet: depositWallet,
        ...(mode === 'cookie'
          ? { authMode: mode }
          : { credentials: saved(pair) }),
      }),
    ).rejects.toMatchObject({
      name: 'UserInputError',
      message: expect.stringContaining(address),
    });
    expect(paths).toEqual([
      '/v1/auth/session',
      '/v1/wallets/deployed',
      '/v1/auth/refresh',
      '/v1/wallets/deployed',
    ]);
  });

  it('rejects an ownership challenge for another signer or network before signing', async () => {
    for (const challenge of [
      clobAuthTypedData(
        '0x0000000000000000000000000000000000000002',
        environment.chainId,
      ),
      clobAuthTypedData(address, 1),
    ]) {
      const walletSigner = signer();
      const fetch = vi.fn<typeof globalThis.fetch>(async () =>
        Response.json({
          challengeId: '00000000-0000-4000-8000-000000000001',
          expiresAt: new Date(Date.now() + 60_000).toISOString(),
          typedData: challenge,
        }),
      );
      const client = createPublicClient({ environment, fetch });
      await expect(
        login(client, { signer: walletSigner, wallet: address }),
      ).rejects.toMatchObject({ name: 'UnexpectedResponseError' });
      expect(walletSigner.signTypedData).not.toHaveBeenCalled();
      expect(fetch).toHaveBeenCalledOnce();
    }
  });

  it('refreshes expired saved credentials before returning and closes retained transports on logout', async () => {
    const restored = tokens(0, -1);
    const updated = tokens(1);
    const changed = vi.fn(async () => undefined);
    const requests: Request[] = [];
    const fetch = vi.fn<typeof globalThis.fetch>(async (input, init) => {
      const request = new Request(input, init);
      requests.push(request.clone());
      if (request.url.endsWith('/session')) {
        const access = request.headers.get('authorization');
        if (access === `Bearer ${restored.accessToken}`)
          return expiredAccessToken();
        expect(access).toBe(`Bearer ${updated.accessToken}`);
        return sessionMetadata(updated);
      }
      if (request.url.endsWith('/refresh')) {
        expect(await request.json()).toEqual({
          refresh_token: restored.refreshToken,
        });
        return Response.json(updated);
      }
      if (request.url.endsWith('/logout')) {
        expect(request.headers.get('authorization')).toBe(
          `Bearer ${updated.accessToken}`,
        );
        expect(await request.text()).toBe('');
        return new Response(null, { status: 204 });
      }
      throw new Error(`Unexpected restoration route: ${request.url}`);
    });
    const secure = await createSecureClient({
      environment,
      fetch,
      signer: signer(),
      wallet: address,
      credentials: {
        accessToken: restored.accessToken,
        refreshToken: restored.refreshToken,
      },
      onCredentialsChanged: changed,
    });
    expect(secure.credentials).toEqual({
      accessToken: updated.accessToken,
      refreshToken: updated.refreshToken,
    });
    expect(changed).toHaveBeenCalledExactlyOnceWith(secure.credentials);
    const retainedTransport = secure.predictions;
    const publicClient = await secure.endAuthentication();
    expect(publicClient.isPublicClient()).toBe(true);
    await expect(retainedTransport.get('/private')).rejects.toThrow('closed');
    expect(requests.map((r) => new URL(r.url).pathname)).toEqual([
      '/v1/auth/session',
      '/v1/auth/refresh',
      '/v1/auth/session',
      '/v1/auth/logout',
    ]);
  });

  describe.each([
    'bearer',
    'cookie',
  ] as const)('%s session restoration', (mode) => {
    it.each([
      false,
      true,
    ])('rejects a different signer without reporting a refresh failure (expired=%s)', async (expired) => {
      const paths: string[] = [];
      const other = tokens(1, 900, {
        signer: expectEvmAddress('0x0000000000000000000000000000000000000002'),
      });
      const onRefreshFailed = vi.fn();
      const onCredentialsChanged = vi.fn();
      const fetch: typeof globalThis.fetch = async (input, init) => {
        const request = new Request(input, init);
        const path = new URL(request.url).pathname;
        paths.push(path);
        if (path.endsWith('/session')) {
          if (expired && paths.length === 1) return expiredAccessToken();
          return sessionMetadata(other);
        }
        if (path.endsWith('/refresh'))
          return mode === 'cookie'
            ? sessionMetadata(other)
            : Response.json(other);
        throw new Error(`Unexpected route: ${path}`);
      };
      const options = {
        signer: signer(),
        environment,
        fetch,
        onRefreshFailed,
        onCredentialsChanged,
      };
      const creation =
        mode === 'cookie'
          ? createSecureClient({ ...options, authMode: 'cookie' })
          : createSecureClient({ ...options, credentials: saved(tokens()) });
      const error = await creation.catch((error: unknown) => error);
      expect(error).toBeInstanceOf(SignerMismatchError);
      expect(CreateSecureClientError.isError(error)).toBe(true);
      expect(error).toMatchObject({
        name: 'SignerMismatchError',
        sessionSigner: other.identity.signer,
      });
      expect(paths).toEqual(
        expired
          ? ['/v1/auth/session', '/v1/auth/refresh', '/v1/auth/session']
          : ['/v1/auth/session'],
      );
      expect(onRefreshFailed).not.toHaveBeenCalled();
      expect(onCredentialsChanged).not.toHaveBeenCalled();
    });

    it.each([
      { status: 401, code: 'invalid_refresh_token' },
      { status: 503, code: 'identity_provider_unavailable' },
    ])('reports the session lookup rejection or the refresh outage ($status)', async ({
      status,
      code,
    }) => {
      const onCredentialsChanged = vi.fn();
      const onRefreshFailed = vi.fn();
      const accessCode =
        mode === 'cookie' ? 'invalid_access_token' : 'expired_access_token';
      const fetch = vi.fn<typeof globalThis.fetch>(async (input, init) => {
        const path = new URL(new Request(input, init).url).pathname;
        if (path === '/v1/auth/session')
          return Response.json({ code: accessCode }, { status: 401 });
        expect(path).toBe('/v1/auth/refresh');
        return Response.json({ code }, { status });
      });
      const options = {
        environment,
        fetch,
        signer: signer(),
        onCredentialsChanged,
        onRefreshFailed,
      };
      await expect(
        mode === 'cookie'
          ? createSecureClient({ ...options, authMode: 'cookie' })
          : createSecureClient({ ...options, credentials: saved(tokens()) }),
      ).rejects.toMatchObject({
        name: 'RequestRejectedError',
        status,
        code: status === 401 ? accessCode : code,
      });
      expect(fetch).toHaveBeenCalledTimes(2);
      expect(onRefreshFailed).not.toHaveBeenCalled();
      expect(onCredentialsChanged).not.toHaveBeenCalled();
    });
  });

  it('stops after a recovered access token is also rejected by the session lookup', async () => {
    const paths: string[] = [];
    const fetch: typeof globalThis.fetch = async (input, init) => {
      const path = new URL(new Request(input, init).url).pathname;
      paths.push(path);
      return path.endsWith('/refresh')
        ? Response.json(tokens(1))
        : expiredAccessToken();
    };
    await expect(
      createSecureClient({
        environment,
        fetch,
        signer: signer(),
        credentials: saved(tokens()),
      }),
    ).rejects.toMatchObject({ code: 'expired_access_token' });
    expect(paths).toEqual([
      '/v1/auth/session',
      '/v1/auth/refresh',
      '/v1/auth/session',
    ]);
  });
});

it.each([
  'expired response',
  'near expiry',
] as const)('renews a cookie session on %s before completing a data request', async (trigger) => {
  const paths: string[] = [];
  const onCredentialsChanged = vi.fn();
  const metadata = { identity: { signer: address }, expiresIn: 900 };
  const client = await createSecureClient({
    environment,
    signer: signer(),
    walletSetup: false,
    authMode: 'cookie',
    onCredentialsChanged,
    fetch: async (input, init) => {
      const request = new Request(input, init);
      const path = new URL(request.url).pathname;
      paths.push(path);
      expect(request.credentials).toBe('include');
      expect(request.headers.has('authorization')).toBe(false);
      if (path.endsWith('/session'))
        return Response.json({
          ...metadata,
          expiresIn: trigger === 'near expiry' ? 20 : 900,
        });
      if (path.endsWith('/refresh')) {
        expect(await request.text()).toBe('');
        return Response.json(metadata);
      }
      if (trigger === 'expired response' && paths.length === 2)
        return Response.json({ code: 'expired_access_token' }, { status: 401 });
      return Response.json('accepted');
    },
  });
  try {
    await expect(client.predictions.get('/private')).resolves.toBe('accepted');
    expect(paths).toEqual([
      '/v1/auth/session',
      ...(trigger === 'expired response' ? ['/private'] : []),
      '/v1/auth/refresh',
      '/private',
    ]);
    expect(client.credentials).toBeNull();
    expect(onCredentialsChanged).not.toHaveBeenCalled();
  } finally {
    client.closeAuthenticationSession();
  }
});

function pendingCookieRotation() {
  vi.useFakeTimers();
  const metadata = { identity: { signer: address }, expiresIn: 60 };
  const started = Promise.withResolvers<void>();
  const rotated = Promise.withResolvers<void>();
  const paths: string[] = [];
  const options = {
    environment,
    signer: signer(),
    walletSetup: false,
    authMode: 'cookie' as const,
    fetch: async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = new Request(input, init);
      const path = new URL(request.url).pathname;
      paths.push(path);
      if (path.endsWith('/refresh')) {
        started.resolve();
        await rotated.promise;
        expect(request.signal.aborted).toBe(false);
        return Response.json({ ...metadata, expiresIn: 900 });
      }
      if (path.endsWith('/logout')) return new Response(null, { status: 204 });
      return Response.json(metadata);
    },
  };
  return { options, started, rotated, paths };
}

describe('browser session subscriptions', () => {
  function setup() {
    TestWebSocket.connections = [];
    vi.stubGlobal('WebSocket', TestWebSocket);
    return { ...pendingCookieRotation(), sockets: TestWebSocket.connections };
  }

  it('keeps public subscriptions with their owner and leaves private sockets open across refresh', async () => {
    const { options, rotated, paths, sockets } = setup();
    const publicClient = createPublicClient(options);
    const market = await publicClient.subscribe([
      { topic: 'market', assetIds: ['123'] },
    ]);
    const [original] = sockets;
    const secure = await createSecureClient(options);
    expect(sockets).toHaveLength(1);
    await expect(secure.openRfqSession()).rejects.toThrow(
      'Quoting requires bearer credentials.',
    );
    const pending = secure.subscribe([
      { topic: 'user', markets: ['abc'] },
      { topic: 'prices.equity', symbol: 'aapl' },
    ]);
    await vi.advanceTimersByTimeAsync(250);
    await pending;
    expect(sockets).toHaveLength(3);
    expect(sockets.slice(1).map((socket) => socket.frames)).toEqual(
      expect.arrayContaining([
        [{ type: 'user', markets: ['abc'] }],
        [expect.objectContaining({ op: 'subscribe' })],
      ]),
    );

    rotated.resolve();
    await vi.advanceTimersByTimeAsync(91_000);
    expect(paths).toEqual(['/v1/auth/session', '/v1/auth/refresh']);
    expect(sockets).toHaveLength(3);
    for (const socket of sockets) {
      expect(socket.readyState).toBe(TestWebSocket.OPEN);
      expect(socket.frames.filter((frame) => frame.op !== 'ping')).toHaveLength(
        1,
      );
    }
    await secure.endAuthentication();
    expect(
      sockets
        .slice(1)
        .every((socket) => socket.readyState === TestWebSocket.CLOSED),
    ).toBe(true);
    expect(original?.readyState).toBe(TestWebSocket.OPEN);
    await market.close();
  });

  it('waits for a pending refresh before either reconnect handshake and restores the subscriptions', async () => {
    const { options, rotated, paths, sockets } = setup();
    const secure = await createSecureClient(options);
    const pending = secure.subscribe([
      { topic: 'user' },
      { topic: 'prices.equity', symbol: 'aapl' },
    ]);
    await vi.advanceTimersByTimeAsync(250);
    await pending;
    await vi.advanceTimersByTimeAsync(30_000);
    expect(paths).toEqual(['/v1/auth/session', '/v1/auth/refresh']);
    for (const socket of sockets) socket.disconnect();
    await vi.advanceTimersByTimeAsync(2_000);
    expect(sockets).toHaveLength(2);
    rotated.resolve();
    await vi.advanceTimersByTimeAsync(250);
    expect(sockets).toHaveLength(4);
    expect(sockets.slice(2).map((socket) => socket.frames)).toEqual(
      expect.arrayContaining([
        [{ type: 'user' }],
        [
          expect.objectContaining({
            op: 'subscribe',
            subscriptions: [
              expect.objectContaining({ filter: { symbol: 'aapl' } }),
            ],
          }),
        ],
      ]),
    );
    expect(paths).toEqual(['/v1/auth/session', '/v1/auth/refresh']);
    await secure.endAuthentication();
  });
});

it('waits for an in-flight cookie rotation before sending logout', async () => {
  const { options, paths, started, rotated } = pendingCookieRotation();
  const client = await createSecureClient(options);
  await vi.advanceTimersToNextTimerAsync();
  await started.promise;
  const closing = client.endAuthentication();
  expect(paths).toEqual(['/v1/auth/session', '/v1/auth/refresh']);
  rotated.resolve();
  await closing;
  expect(paths).toEqual([
    '/v1/auth/session',
    '/v1/auth/refresh',
    '/v1/auth/logout',
  ]);
});

describe('logout revocation', () => {
  it.each([
    true,
    false,
  ])('refreshes a bearer for logout after suspension=%s, coalesces callers and stays closed', async (suspended) => {
    vi.useFakeTimers();
    const original = tokens();
    const pendingRefresh = Promise.withResolvers<Response>();
    const refreshStarted = Promise.withResolvers<void>();
    const changed = vi.fn();
    let logoutRequests = 0;
    let refreshRequests = 0;
    let expectedAccessToken = original.accessToken;
    const fetch = vi.fn<typeof globalThis.fetch>(async (input, init) => {
      const request = new Request(input, init);
      if (request.url.endsWith('/challenge'))
        return Response.json({
          challengeId: '00000000-0000-4000-8000-000000000001',
          typedData,
          expiresAt: new Date(Date.now() + 90_000).toISOString(),
        });
      if (request.url.endsWith('/login')) return Response.json(original);
      if (request.url.endsWith('/refresh')) {
        refreshRequests++;
        expect(await request.json()).toEqual({
          refresh_token: original.refreshToken,
        });
        refreshStarted.resolve();
        return pendingRefresh.promise;
      }
      expect(request.url).toBe(`${root}/v1/auth/logout`);
      expect(await request.text()).toBe('');
      logoutRequests++;
      if (!suspended && logoutRequests === 1)
        return Response.json({ code: 'expired_access_token' }, { status: 401 });
      expect(request.headers.get('authorization')).toBe(
        `Bearer ${expectedAccessToken}`,
      );
      return new Response(null, { status: 204 });
    });
    const secure = await createSecureClient({
      environment,
      fetch,
      signer: signer(),
      wallet: address,
      onCredentialsChanged: changed,
    });
    const session = secure.session;
    const transport = secure.predictions;
    const perpsShutdown = vi.spyOn(secure.webSockets.perpsSession, 'shutdown');
    const rfqShutdown = vi.spyOn(secure.webSockets.rfqQuoter, 'shutdown');
    if (suspended) vi.setSystemTime(Date.now() + 901_000); // Tab suspension: do not run its refresh timer.
    const first = secure.endAuthentication();
    const second = secure.endAuthentication();
    expect(first).toBe(second);
    expect(() => secure.credentials).toThrow('ended authentication');
    await expect(transport.get('/private')).rejects.toThrow('closed');
    await refreshStarted.promise;
    const renewed = tokens(1);
    expectedAccessToken = renewed.accessToken;
    pendingRefresh.resolve(Response.json(renewed));
    const [one, two] = await Promise.all([first, second]);
    expect(one).toBe(two);
    expect(one.isPublicClient()).toBe(true);
    expect(refreshRequests).toBe(1);
    expect(logoutRequests).toBe(suspended ? 1 : 2);
    expect(perpsShutdown).toHaveBeenCalledTimes(1);
    expect(rfqShutdown).toHaveBeenCalledTimes(1);
    expect(session.credentials).toEqual({
      accessToken: original.accessToken,
      refreshToken: original.refreshToken,
    });
    expect(changed).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each([
    'refresh',
    'logout',
  ])('cleans up unconditionally when %s fails, without replaying failures', async (failure) => {
    vi.useFakeTimers();
    const original = tokens();
    let refreshRequests = 0;
    let logoutRequests = 0;
    const fetch = vi.fn<typeof globalThis.fetch>(async (input, init) => {
      const request = new Request(input, init);
      if (request.url.endsWith('/challenge'))
        return Response.json({
          challengeId: '00000000-0000-4000-8000-000000000001',
          typedData,
          expiresAt: new Date(Date.now() + 90_000).toISOString(),
        });
      if (request.url.endsWith('/login')) return Response.json(original);
      if (request.url.endsWith('/refresh')) {
        refreshRequests++;
        return failure === 'refresh'
          ? Response.json({ code: 'invalid_refresh_token' }, { status: 401 })
          : Response.json(tokens(1));
      }
      expect(request.url).toBe(`${root}/v1/auth/logout`);
      logoutRequests++;
      return Response.json(
        { code: 'identity_provider_unavailable' },
        { status: 503 },
      );
    });
    const secure = await createSecureClient({
      environment,
      fetch,
      signer: signer(),
      wallet: address,
    });
    const transport = secure.predictions;
    const closing = vi.spyOn(secure.webSockets.clobUser, 'close');
    vi.setSystemTime(Date.now() + 901_000);
    await expect(secure.endAuthentication()).rejects.toMatchObject({
      name: 'RequestRejectedError',
      status: failure === 'refresh' ? 401 : 503,
    });
    expect(() => secure.credentials).toThrow('ended authentication');
    await expect(transport.get('/private')).rejects.toThrow('closed');
    expect(closing).toHaveBeenCalledTimes(1);
    expect(refreshRequests).toBe(1);
    expect(logoutRequests).toBe(failure === 'refresh' ? 0 : 1);
    expect(vi.getTimerCount()).toBe(0);
  });
});

it('maps signer address failures before dispatching authentication', async () => {
  const walletSigner = signer();
  walletSigner.getAddress = vi.fn(async () => {
    throw new Error('wallet provider failure');
  });
  const fetch = vi.fn<typeof globalThis.fetch>();
  await expect(
    createSecureClient({
      signer: walletSigner,
      environment,
      fetch,
      credentials: saved(tokens()),
    }),
  ).rejects.toMatchObject({
    name: 'SigningError',
    message: 'Could not obtain signer address.',
  });
  expect(fetch).not.toHaveBeenCalled();
});

it.each([
  { ...tokens(), secret: 'must-not-select-bearer' },
  { key: 'key', secret: 42, passphrase: 'phrase' },
  {
    accessToken: 'opaque',
    refreshToken: 'refresh',
    secret: 'mixed',
  },
])('rejects mixed or malformed saved credentials before signing or dispatch: %j', async (credentials) => {
  const fetch = vi.fn<typeof globalThis.fetch>();
  const walletSigner = signer();
  await expect(
    createSecureClient({
      environment,
      fetch,
      signer: walletSigner,
      wallet: address,
      credentials: credentials as ClientCredentials,
    }),
  ).rejects.toMatchObject({ name: 'UserInputError' });
  expect(fetch).not.toHaveBeenCalled();
  expect(walletSigner.signTypedData).not.toHaveBeenCalled();
});

it('rejects mixed migration credentials before generating a proof or dispatching', async () => {
  const fetch = vi.fn<typeof globalThis.fetch>();
  const client = createPublicClient({ environment, fetch });
  await expect(
    client.migrateCredentials({
      signerAddress: address,
      credentials: { ...l2Credentials, ...tokens() },
    }),
  ).rejects.toMatchObject({ name: 'UserInputError' });
  expect(fetch).not.toHaveBeenCalled();
});

it.each([
  { code: 'expired_access_token', rejectedReplay: false, attempts: 2 },
  { code: 'invalid_access_token', rejectedReplay: false, attempts: 1 },
  { code: 'expired_access_token', rejectedReplay: true, attempts: 2 },
])('bounds SecureClient recovery for $code (rejected replay: $rejectedReplay)', async ({
  code,
  rejectedReplay,
  attempts,
}) => {
  const pair = tokens();
  const rotated = tokens(1);
  let privateRequests = 0;
  let refreshRequests = 0;
  const fetch = vi.fn<typeof globalThis.fetch>(async (input, init) => {
    const request = new Request(input, init);
    const path = new URL(request.url).pathname;
    if (path === '/v1/auth/session') return sessionMetadata(pair);
    if (path === '/v1/auth/refresh') {
      refreshRequests++;
      return Response.json(rotated);
    }
    if (path === '/v1/auth/logout') return new Response(null, { status: 204 });
    if (path === '/private') {
      privateRequests++;
      expect(request.headers.get('authorization')).toBe(
        `Bearer ${privateRequests === 1 ? pair.accessToken : rotated.accessToken}`,
      );
      return privateRequests === 1 || rejectedReplay
        ? Response.json({ code }, { status: 401 })
        : Response.json('accepted');
    }
    throw new Error(`Unexpected mock route: ${path}`);
  });
  const client = await createSecureClient({
    environment,
    fetch,
    signer: signer(),
    wallet: address,
    credentials: saved(pair),
  });
  try {
    const request = client.predictions.get('/private');
    if (code === 'invalid_access_token' || rejectedReplay)
      await expect(request).rejects.toMatchObject({ status: 401 });
    else await expect(request).resolves.toBe('accepted');
    expect(client.credentials).toEqual({
      accessToken: attempts === 2 ? rotated.accessToken : pair.accessToken,
      refreshToken: attempts === 2 ? rotated.refreshToken : pair.refreshToken,
    });
    expect(refreshRequests).toBe(attempts - 1);
    expect(privateRequests).toBe(attempts);
  } finally {
    client.closeAuthenticationSession();
    await client.closeSubscriptions();
  }
});

it.each([
  ['POLY_BUILDER_API_KEY', '/v1/orders'],
  ['POLY_BUILDER_API_KEY', '/v1/trading/heartbeats'],
  ['POLY_BUILDER_API_KEY', '/v1/wallets/transactions'],
])('combines bearer and %s headers on %s', async (header, path) => {
  const pair = tokens();
  const client = await createSecureClient({
    environment,
    signer: signer(),
    wallet: address,
    credentials: saved(pair),
    apiKey: builderApiKey({
      key: 'synthetic-application-key',
      secret: 'c3ludGhldGlj',
      passphrase: 'synthetic-passphrase',
    }),
    fetch: async (input, init) => {
      const request = new Request(input, init);
      if (request.url.endsWith('/session')) {
        expect(request.headers.has(header)).toBe(false);
        return sessionMetadata(pair);
      }
      expect(request.headers.get('POLY_BUILDER_SIGNATURE')).toBeTruthy();
      expect(request.headers.get('authorization')).toBe(
        `Bearer ${pair.accessToken}`,
      );
      expect(request.headers.get(header)).toBe('synthetic-application-key');
      return Response.json(true);
    },
  });
  try {
    await expect(client.predictions.post(path)).resolves.toBe(true);
  } finally {
    client.closeAuthenticationSession();
    await client.closeSubscriptions();
  }
});

it.each([
  ['endpoint defaults', undefined, 'default-key'],
  ['platform adapter', platformApiKey('adapter-key'), 'adapter-key'],
] as const)('sends the key from %s on raw public requests regardless of path', async (_source, apiKey, expectedKey) => {
  const requests: Request[] = [];
  const client = createPublicClient({
    apiKey,
    environment: forkEnvironmentConfig(
      {
        name: 'key-headers',
        predictions: {
          headers: {
            'x-Api-Key': 'default-key',
            'X-Test-Environment': 'retained',
          },
        },
      },
      environment,
    ),
    fetch: async (input, init) => {
      requests.push(new Request(input, init));
      return Response.json({});
    },
  });
  await client.predictions.get('/v1/events');
  await client.predictions.post('/v1/auth/refresh');
  await client.predictions.post('/v1/auth/logout');
  expect(requests.map(({ headers }) => headers.get('x-api-key'))).toEqual([
    expectedKey,
    expectedKey,
    expectedKey,
  ]);
  expect(
    requests.every(
      ({ headers }) => headers.get('x-test-environment') === 'retained',
    ),
  ).toBe(true);
});

it('sends predictions PUT requests with the session and body, and replays them after renewal', async () => {
  const platformKey = 'pm_sk_synthetic-server-only';
  const pair = tokens();
  const rotated = tokens(1);
  const body = { theme: 'dark', alerts: ['fills'] };
  let refreshRequests = 0;
  const puts: Request[] = [];
  const fetch = vi.fn<typeof globalThis.fetch>(async (input, init) => {
    const request = new Request(input, init);
    const path = new URL(request.url).pathname;
    if (path === '/v1/auth/session') return sessionMetadata(pair);
    if (path === '/v1/auth/refresh') {
      refreshRequests++;
      return Response.json(rotated);
    }
    if (path === '/v1/auth/logout') return new Response(null, { status: 204 });
    if (path === '/v1/me/preferences') {
      puts.push(request);
      return puts.length === 1
        ? Response.json({ code: 'expired_access_token' }, { status: 401 })
        : Response.json({ saved: true });
    }
    throw new Error(`Unexpected mock route: ${path}`);
  });
  const client = await createSecureClient({
    apiKey: platformApiKey(platformKey),
    credentials: saved(pair),
    environment,
    fetch,
    signer: signer(),
    wallet: address,
  });

  try {
    await expect(
      client.predictions.put('/v1/me/preferences', { json: body }),
    ).resolves.toEqual({ saved: true });

    // The rejected PUT is replayed once, unchanged, with the renewed token.
    expect(refreshRequests).toBe(1);
    expect(puts.map((request) => request.headers.get('authorization'))).toEqual(
      [`Bearer ${pair.accessToken}`, `Bearer ${rotated.accessToken}`],
    );
    for (const request of puts) {
      expect(request.method).toBe('PUT');
      expect(request.headers.get('x-api-key')).toBeNull();
      expect(request.headers.get('content-type')).toContain('application/json');
      expect(request.headers.get('polymarket_client')).not.toBeNull();
      await expect(request.json()).resolves.toEqual(body);
    }
  } finally {
    client.closeAuthenticationSession();
    await client.closeSubscriptions();
  }
});

it.each([
  [new Error('offline failure'), 'Authentication transport failed.'],
  [
    new Error('offline failure: synthetic-secret'),
    'Authentication transport failed.',
  ],
  [
    new TransportError('offline failure: synthetic-secret'),
    'offline failure: [REDACTED]',
  ],
])('preserves the sensitive fallback for %s', async (error, message) => {
  const fetch = protectRequestErrors(async () => {
    throw error;
  }, true);
  await expect(
    fetch(
      new Request('https://offline.invalid/private', {
        headers: { 'x-api-key': 'synthetic-secret' },
      }),
    ),
  ).rejects.toMatchObject({ name: 'TransportError', message });
});

it.each([
  'response',
  'transport',
] as const)('redacts a platform key and session tokens reflected in a %s failure', async (kind) => {
  const platformKey = 'pm_sk_synthetic-server-only';
  const sessionTokens = ['synthetic-access-token', 'synthetic-refresh-token'];
  const message = `Rejected ${platformKey} ${sessionTokens.join(' ')}`;
  const fetch = protectRequestErrors(
    async () => {
      if (kind === 'transport') throw new Error(message);
      return Response.json(
        { code: 'request_rejected', message },
        { status: 403 },
      );
    },
    false,
    () => sessionTokens,
  );
  const outcome = await fetch(
    new Request('https://synthetic.invalid/private', {
      headers: { 'x-api-key': platformKey },
    }),
  ).then(
    (response) => response.text(),
    (error: unknown) => inspect(error, { depth: 10 }),
  );
  for (const secret of [platformKey, ...sessionTokens])
    expect(outcome).not.toContain(secret);
});

it.each([
  'transport',
  'rejected',
  'object',
  'string',
] as const)('drops secret causes while preserving the public %s failure', async (kind) => {
  const credentials = l2Credentials;
  const failure =
    kind === 'transport'
      ? new TransportError('Request failed', {
          cause: new Error(credentials.secret),
        })
      : kind === 'object'
        ? { secret: credentials.secret }
        : kind === 'string'
          ? credentials.secret
          : new RequestRejectedError('Request rejected', {
              status: 403,
              code: 'permission_denied',
              retryAfter: 2,
              cause: new Error(credentials.secret),
            });
  const client = await createSecureClient({
    environment,
    signer: signer(),
    wallet: address,
    credentials,
    fetch: async (input, init) => {
      if (new Request(input, init).url.endsWith('/v1/auth/migrate'))
        return Response.json(tokens());
      throw failure;
    },
  });
  try {
    const error = await client.predictions
      .get('/private')
      .catch((error: unknown) => error);
    expect(inspect(error, { depth: 10 })).not.toContain(credentials.secret);
    expect(error).toBeInstanceOf(
      kind === 'rejected' ? RequestRejectedError : TransportError,
    );
    if (kind === 'rejected')
      expect(error).toMatchObject({
        status: 403,
        code: 'permission_denied',
        retryAfter: 2,
      });
  } finally {
    client.closeAuthenticationSession();
    await client.closeSubscriptions();
  }
});

describe('failed secure-client creation owns newly issued sessions', () => {
  it.each([
    'fresh',
    'migrated',
  ])('revokes a %s session rejected before client construction and preserves the identity error if logout fails', async (mode) => {
    const pair = tokens();
    pair.identity.signer = expectEvmAddress(
      '0x0000000000000000000000000000000000000002',
    );
    const paths: string[] = [];
    const changed = vi.fn();
    const fetch = vi.fn<typeof globalThis.fetch>(async (input, init) => {
      const request = new Request(input, init);
      const path = new URL(request.url).pathname;
      paths.push(path);
      if (path.endsWith('/challenge'))
        return Response.json({
          challengeId: '00000000-0000-4000-8000-000000000001',
          typedData,
          expiresAt: new Date(Date.now() + 90_000).toISOString(),
        });
      if (path.endsWith('/logout')) {
        expect(request.headers.get('authorization')).toBe(
          `Bearer ${pair.accessToken}`,
        );
        return Response.json({ code: 'logout_unavailable' }, { status: 503 });
      }
      return Response.json(pair);
    });
    await expect(
      createSecureClient({
        environment,
        fetch,
        signer: signer(),
        wallet: address,
        ...(mode === 'migrated' ? { credentials: l2Credentials } : {}),
        onCredentialsChanged: changed,
      }),
    ).rejects.toMatchObject({
      name: 'UnexpectedResponseError',
      message:
        'The issued session does not match the requested signer and wallet.',
    });
    expect(paths.at(-1)).toBe('/v1/auth/logout');
    expect(paths.filter((path) => path.endsWith('/logout'))).toHaveLength(1);
    expect(changed).not.toHaveBeenCalled();
  });

  it.each([
    'migrated',
    'restored',
    'cookie',
  ])('stops renewal for a %s session when client setup fails and only revokes newly issued credentials', async (mode) => {
    vi.useFakeTimers();
    const failure = new Error('construction failed');
    vi.spyOn(BaseSecureClient.prototype, 'extend').mockImplementationOnce(
      () => {
        throw failure;
      },
    );
    const paths: string[] = [];
    const fetch = vi.fn<typeof globalThis.fetch>(async (input, init) => {
      const request = new Request(input, init);
      const path = new URL(request.url).pathname;
      paths.push(path);
      if (path.endsWith('/session')) return sessionMetadata(tokens());
      if (path.endsWith('/logout')) return new Response(null, { status: 204 });
      return Response.json(tokens());
    });
    const options = { environment, fetch, signer: signer(), wallet: address };
    await expect(
      mode === 'cookie'
        ? createSecureClient({ ...options, authMode: 'cookie' })
        : createSecureClient({
            ...options,
            credentials: mode === 'migrated' ? l2Credentials : saved(tokens()),
          }),
    ).rejects.toBe(failure);
    expect(paths).toEqual(
      mode === 'migrated'
        ? ['/v1/auth/migrate', '/v1/auth/logout']
        : ['/v1/auth/session'],
    );
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each([
    'fresh',
    'migrated',
    'restored',
  ])('cleans up a %s session when initial readiness fails', async (mode) => {
    const paths: string[] = [];
    vi.useFakeTimers();
    const changed = vi.fn();
    const fetch = vi.fn<typeof globalThis.fetch>(async (input, init) => {
      const request = new Request(input, init);
      const path = new URL(request.url).pathname;
      paths.push(path);
      if (path.endsWith('/challenge'))
        return Response.json({
          challengeId: '00000000-0000-4000-8000-000000000001',
          typedData,
          expiresAt: new Date(Date.now() + 90_000).toISOString(),
        });
      if (path.endsWith('/session')) return expiredAccessToken();
      if (path.endsWith('/refresh'))
        return Response.json(
          { code: 'refresh_rejected', message: 'Refresh rejected' },
          { status: 401 },
        );
      if (path.endsWith('/logout')) return new Response(null, { status: 204 });
      return Response.json(tokens(0, 20));
    });
    await expect(
      createSecureClient({
        environment,
        fetch,
        signer: signer(),
        wallet: address,
        ...(mode === 'migrated'
          ? { credentials: l2Credentials }
          : mode === 'restored'
            ? { credentials: saved(tokens()) }
            : {}),
        onCredentialsChanged: changed,
      }),
    ).rejects.toMatchObject({ status: 401, code: 'refresh_rejected' });
    expect(paths.filter((path) => path.endsWith('/logout'))).toHaveLength(
      mode === 'restored' ? 0 : 1,
    );
    expect(vi.getTimerCount()).toBe(0);
    expect(changed).not.toHaveBeenCalled();
  });

  it.each([
    'fresh',
    'migrated',
    'restored',
  ])('does not persist a failed %s setup except caller-owned bearer rotations', async (mode) => {
    const wallet = deriveBeaconDepositWalletAddress(
      address,
      environment.walletDerivation,
    );
    const initial = walletPair(wallet, 0, 20);
    const rotated = walletPair(wallet, 1);
    const paths: string[] = [];
    const changed = vi.fn();
    vi.useFakeTimers();
    const fetch = vi.fn<typeof globalThis.fetch>(async (input, init) => {
      const request = new Request(input, init);
      const path = new URL(request.url).pathname;
      paths.push(path);
      if (path.endsWith('/challenge'))
        return Response.json({
          challengeId: '00000000-0000-4000-8000-000000000001',
          typedData,
          expiresAt: new Date(Date.now() + 90_000).toISOString(),
        });
      if (path.endsWith('/session'))
        return request.headers.get('authorization') ===
          `Bearer ${initial.accessToken}`
          ? expiredAccessToken()
          : sessionMetadata(rotated);
      if (path.endsWith('/refresh')) return Response.json(rotated);
      if (path.endsWith('/deployed'))
        return Response.json(
          { code: 'wallet_setup_failed', message: 'Wallet setup failed' },
          { status: 401 },
        );
      if (path.endsWith('/logout')) {
        expect(request.headers.get('authorization')).toBe(
          `Bearer ${rotated.accessToken}`,
        );
        return Response.json({ code: 'logout_failed' }, { status: 503 });
      }
      return Response.json(initial);
    });
    await expect(
      createSecureClient({
        environment,
        fetch,
        signer: signer(),
        wallet,
        ...(mode === 'migrated'
          ? { credentials: l2Credentials }
          : mode === 'restored'
            ? { credentials: saved(initial) }
            : {}),
        onCredentialsChanged: changed,
      }),
    ).rejects.toMatchObject({ status: 401, code: 'wallet_setup_failed' });
    expect(paths.filter((path) => path.endsWith('/logout'))).toHaveLength(
      mode === 'restored' ? 0 : 1,
    );
    expect(vi.getTimerCount()).toBe(0);
    if (mode === 'restored')
      expect(changed).toHaveBeenCalledExactlyOnceWith(saved(rotated));
    else expect(changed).not.toHaveBeenCalled();
  });

  it.each([
    'fresh',
    'migrated',
  ])('defers %s rotation persistence until setup succeeds then resumes normal notifications', async (mode) => {
    vi.useFakeTimers();
    const wallet = deriveBeaconDepositWalletAddress(
      address,
      environment.walletDerivation,
    );
    const initial = walletPair(wallet, 0, 20);
    const rotated = walletPair(wallet, 1);
    const later = walletPair(wallet, 2);
    const following = walletPair(wallet, 3);
    const deploymentStarted = Promise.withResolvers<void>();
    const deployment = Promise.withResolvers<Response>();
    const changed = vi.fn(() => {
      if (mode === 'fresh') throw new Error('persistence failed synchronously');
      return Promise.reject(new Error('persistence failed asynchronously'));
    });
    let refreshes = 0;
    let deploymentAttempts = 0;
    const fetch = vi.fn<typeof globalThis.fetch>(async (input, init) => {
      const request = new Request(input, init);
      const path = new URL(request.url).pathname;
      if (path.endsWith('/challenge'))
        return Response.json({
          challengeId: '00000000-0000-4000-8000-000000000001',
          typedData,
          expiresAt: new Date(Date.now() + 90_000).toISOString(),
        });
      if (path.endsWith('/refresh'))
        return Response.json(
          ++refreshes === 1 ? rotated : refreshes === 2 ? later : following,
        );
      if (path.endsWith('/deployed')) {
        if (++deploymentAttempts === 1)
          return Response.json(
            { code: 'expired_access_token', message: 'Access expired' },
            { status: 401 },
          );
        deploymentStarted.resolve();
        return deployment.promise;
      }
      return Response.json(initial);
    });
    const pending = createSecureClient({
      environment,
      fetch,
      signer: signer(),
      wallet,
      ...(mode === 'migrated' ? { credentials: l2Credentials } : {}),
      onCredentialsChanged: changed,
    });
    await deploymentStarted.promise;
    const callsBeforeSetup = changed.mock.calls.length;
    deployment.resolve(Response.json({ deployed: true }));
    const client = await pending;
    try {
      expect(callsBeforeSetup).toBe(0);
      expect(changed).toHaveBeenCalledExactlyOnceWith(saved(later));
      await vi.advanceTimersToNextTimerAsync();
      expect(changed).toHaveBeenLastCalledWith(saved(following));
      expect(changed).toHaveBeenCalledTimes(2);
    } finally {
      client.closeAuthenticationSession();
      await client.closeSubscriptions();
    }
  });

  it.each([
    'submit',
    'wait',
  ])('revokes the migrated session after an actual deployment %s failure', async (stage) => {
    const wallet = deriveBeaconDepositWalletAddress(
      address,
      environment.walletDerivation,
    );
    const paths: string[] = [];
    const fetch = vi.fn<typeof globalThis.fetch>(async (input, init) => {
      const request = new Request(input, init);
      const path = new URL(request.url).pathname;
      paths.push(path);
      if (path.endsWith('/deployed')) return Response.json({ deployed: false });
      if (path === '/v1/wallets/transactions')
        return stage === 'submit'
          ? Response.json(
              { code: 'deployment_rejected', message: 'Deployment rejected' },
              { status: 401 },
            )
          : Response.json({
              state: 'STATE_NEW',
              transactionID: 'failed-setup',
              transactionHash: null,
            });
      if (path.endsWith('/transactions/failed-setup'))
        return Response.json(
          { code: 'deployment_rejected', message: 'Deployment rejected' },
          { status: 401 },
        );
      if (path.endsWith('/logout')) return new Response(null, { status: 204 });
      return Response.json(walletPair(wallet, 0));
    });
    await expect(
      createSecureClient({
        environment,
        fetch,
        signer: signer(),
        wallet,
        credentials: l2Credentials,
      }),
    ).rejects.toMatchObject({ status: 401, code: 'deployment_rejected' });
    expect(paths).toContain('/v1/wallets/transactions');
    if (stage === 'wait')
      expect(paths).toContain('/v1/wallets/transactions/failed-setup');
    expect(paths.filter((path) => path.endsWith('/logout'))).toHaveLength(1);
  });

  it.each([
    'migrated',
    'restored',
  ])('keeps the original %s failure when local subscription cleanup rejects', async (mode) => {
    vi.spyOn(
      BaseSecureClient.prototype,
      'closeSubscriptions',
    ).mockRejectedValue(new Error('cleanup failed'));
    const fetch = vi.fn<typeof globalThis.fetch>(async (input, init) => {
      const request = new Request(input, init);
      if (request.url.endsWith('/session')) return expiredAccessToken();
      if (request.url.endsWith('/refresh'))
        return Response.json(
          { code: 'refresh_rejected', message: 'Refresh rejected' },
          { status: 401 },
        );
      if (request.url.endsWith('/logout'))
        return new Response(null, { status: 204 });
      return Response.json(tokens(0, 20));
    });
    await expect(
      createSecureClient({
        environment,
        fetch,
        signer: signer(),
        wallet: address,
        credentials: mode === 'migrated' ? l2Credentials : saved(tokens()),
      }),
    ).rejects.toMatchObject({ status: 401, code: 'refresh_rejected' });
  });

  it.each([
    'fresh',
    'migrated',
  ])('does not revoke or notify when %s authentication is rejected', async (mode) => {
    const paths: string[] = [];
    const changed = vi.fn();
    const fetch = vi.fn<typeof globalThis.fetch>(async (input, init) => {
      const path = new URL(new Request(input, init).url).pathname;
      paths.push(path);
      if (path.endsWith('/challenge'))
        return Response.json({
          challengeId: '00000000-0000-4000-8000-000000000001',
          typedData,
          expiresAt: new Date(Date.now() + 90_000).toISOString(),
        });
      return Response.json({ code: 'auth_rejected' }, { status: 401 });
    });
    await expect(
      createSecureClient({
        environment,
        fetch,
        signer: signer(),
        wallet: address,
        ...(mode === 'migrated' ? { credentials: l2Credentials } : {}),
        onCredentialsChanged: changed,
      }),
    ).rejects.toMatchObject({ status: 401, code: 'auth_rejected' });
    expect(paths.some((path) => path.endsWith('/logout'))).toBe(false);
    expect(changed).not.toHaveBeenCalled();
  });
});

function walletPair(wallet: string, sequence: number, seconds = 900) {
  return tokens(sequence, seconds, {
    signer: address,
    wallet: expectEvmAddress(wallet),
    signatureType: 3,
    clobApiKey: l2Credentials.key,
  });
}

it('observes failed local cleanup immediately while remote logout is pending', async () => {
  const logoutStarted = Promise.withResolvers<void>();
  const logout = Promise.withResolvers<Response>();
  const client = await createSecureClient({
    environment,
    signer: signer(),
    wallet: address,
    credentials: l2Credentials,
    fetch: async (input, init) => {
      const request = new Request(input, init);
      if (request.url.endsWith('/logout')) {
        logoutStarted.resolve();
        return logout.promise;
      }
      return Response.json(tokens());
    },
  });
  vi.spyOn(client, 'closeSubscriptions').mockRejectedValue(
    new Error('local close failed'),
  );
  const unhandled: unknown[] = [];
  function observeUnhandled(reason: unknown) {
    unhandled.push(reason);
  }
  process.on('unhandledRejection', observeUnhandled);
  const ending = client.endAuthentication();
  try {
    await logoutStarted.promise;
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(unhandled).toEqual([]);
  } finally {
    logout.resolve(new Response(null, { status: 204 }));
    await ending;
    process.off('unhandledRejection', observeUnhandled);
  }
});
