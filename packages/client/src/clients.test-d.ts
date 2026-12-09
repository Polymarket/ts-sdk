import type { BearerCredentials } from '@polymarket/bindings';
import { describe, expectTypeOf, it } from 'vitest';
import { z } from 'zod';
import type { AuthenticatedServiceClient } from './AuthenticatedServiceClient';
import {
  createPublicClient,
  createSecureClient,
  type PublicClient,
  type PublicClientOptions,
  type RefreshCredentialsError,
  type SecureClient,
  type SecureClientOptions,
} from './clients';
import { ServiceClient as RootServiceClient } from './index';
import type { ServiceClient } from './ServiceClient';
import type { Signer } from './types';

declare const publicClient: PublicClient;
declare const secureClient: SecureClient;
declare const secureOptions: SecureClientOptions;
declare const signer: Signer;

it('keeps retry budgets on reads rather than clients or mutations', () => {
  publicClient.listTrades(
    { pageSize: 100 },
    { retries: 0, signal: new AbortController().signal },
  );
  secureClient.listPositions(undefined, { retries: 5 });
  publicClient.fetchMidpoints([{ assetId: '1' }], { retries: 1 });
  publicClient.predictions.get('/read', { retries: 2 });
  expectTypeOf<PublicClientOptions>().not.toHaveProperty('retry');
  expectTypeOf<SecureClientOptions>().not.toHaveProperty('retry');
  // @ts-expect-error Client creation has no retry setting.
  createPublicClient({ retry: false });
  // @ts-expect-error Secure client creation has no retry setting.
  createSecureClient({ ...secureOptions, retry: false });
  // @ts-expect-error Clients have no retry state or getter.
  publicClient.retry;
  // @ts-expect-error Clients have no retry state or getter.
  secureClient.retry;
  // An idempotent POST can opt into retries per call.
  publicClient.predictions.post('/read', { retries: 5 });
  // @ts-expect-error Other mutations cannot retry.
  publicClient.predictions.del('/mutation', { retries: 5 });
  // @ts-expect-error Other mutations cannot retry.
  publicClient.predictions.patch('/mutation', { retries: 5 });
});

it('accepts plain bearer or L2 input and exposes bearer credentials', () => {
  createSecureClient({
    signer,
    credentials: { accessToken: 'a', refreshToken: 'r' },
  });
  createSecureClient({
    signer,
    credentials: { key: 'k', secret: 's', passphrase: 'p' },
  });
  // @ts-expect-error Misspelled credential fields are rejected at compile time.
  createSecureClient({
    signer,
    credentials: { accesToken: 'a', refreshToken: 'r' },
  });
  // @ts-expect-error The default public client has no standalone login.
  createPublicClient().login({ signer });
  // @ts-expect-error Explicit bearer mode also signs in through createSecureClient.
  createPublicClient({ authMode: 'bearer' }).login({ signer });
  expectTypeOf(
    createPublicClient({ authMode: 'cookie' }).login({ signer }),
  ).toEqualTypeOf<Promise<null>>();
  expectTypeOf(
    publicClient.migrateCredentials({
      signerAddress: '0x0000000000000000000000000000000000000001',
      credentials: { key: 'k', secret: 's', passphrase: 'p' },
    }),
  ).toEqualTypeOf<Promise<BearerCredentials>>();
  expectTypeOf(secureClient.credentials).toEqualTypeOf<BearerCredentials>();
  createSecureClient({
    signer,
    onCredentialsChanged(credentials) {
      expectTypeOf(credentials).toEqualTypeOf<BearerCredentials>();
    },
  });
  createSecureClient({
    signer,
    onRefreshFailed(error) {
      expectTypeOf(error).toEqualTypeOf<RefreshCredentialsError>();
    },
    async onCredentialsChanged(credentials) {
      expectTypeOf(credentials).toEqualTypeOf<BearerCredentials>();
    },
  });
  expectTypeOf(secureClient.credentials.accessToken).toEqualTypeOf<string>();
  expectTypeOf(secureClient.credentials.refreshToken).toEqualTypeOf<string>();
  expectTypeOf(secureClient.credentials).not.toHaveProperty('type');
});

it('preserves cookie return types through factories and decorators', async () => {
  const web = createPublicClient({ authMode: 'cookie' });
  const request = {
    signerAddress: '0x0000000000000000000000000000000000000001',
    credentials: { key: 'k', secret: 's', passphrase: 'p' },
  };
  expectTypeOf(web.migrateCredentials(request)).toEqualTypeOf<Promise<null>>();
  const client = await createSecureClient({
    authMode: 'cookie',
    signer,
    async onRefreshFailed(error) {
      expectTypeOf(error).toEqualTypeOf<RefreshCredentialsError>();
    },
  });
  expectTypeOf(client.identity).not.toHaveProperty('clobApiKey');
  expectTypeOf(client.credentials).toEqualTypeOf<null>();
  expectTypeOf(
    client.bindCredentials({ wallet: request.signerAddress }),
  ).toEqualTypeOf<Promise<null>>();
  const bearer = await createSecureClient({ signer });
  expectTypeOf(
    bearer.bindCredentials({ wallet: request.signerAddress }),
  ).toEqualTypeOf<Promise<BearerCredentials>>();
  expectTypeOf(client).not.toHaveProperty('upgradeCredentials');
  expectTypeOf(bearer).not.toHaveProperty('upgradeCredentials');
  expectTypeOf(
    (await client.migrateWallet()).credentials,
  ).toEqualTypeOf<null>();
  expectTypeOf(
    (await secureClient.migrateWallet()).credentials,
  ).toEqualTypeOf<BearerCredentials>();
  expectTypeOf(
    (await client.endAuthentication()).login({ signer }),
  ).toEqualTypeOf<Promise<null>>();
});

describe('predictions service types', () => {
  it('exposes the same precise Promise service on public and secure clients', () => {
    const schema = z.object({ count: z.string().transform(Number) });
    expectTypeOf(publicClient.predictions).toEqualTypeOf<ServiceClient>();
    expectTypeOf(
      secureClient.predictions,
    ).toEqualTypeOf<AuthenticatedServiceClient>();
    expectTypeOf(
      publicClient.predictions.get('/reserved', { schema }),
    ).toEqualTypeOf<Promise<{ count: number }>>();
    expectTypeOf(
      publicClient.predictions.post('/reserved', { schema }),
    ).toEqualTypeOf<Promise<{ count: number }>>();
    expectTypeOf(
      publicClient.predictions.patch('/reserved', { schema }),
    ).toEqualTypeOf<Promise<{ count: number }>>();
    expectTypeOf(
      publicClient.predictions.del('/reserved', { schema }),
    ).toEqualTypeOf<Promise<{ count: number }>>();
    expectTypeOf(
      secureClient.predictions.get('/reserved', { schema }),
    ).toEqualTypeOf<Promise<{ count: number }>>();
    expectTypeOf(
      secureClient.predictions.post('/reserved', { schema }),
    ).toEqualTypeOf<Promise<{ count: number }>>();
    expectTypeOf(
      secureClient.predictions.patch('/reserved', { schema }),
    ).toEqualTypeOf<Promise<{ count: number }>>();
    expectTypeOf(
      secureClient.predictions.del('/reserved', { schema }),
    ).toEqualTypeOf<Promise<{ count: number }>>();
    expectTypeOf(publicClient.predictions.get('/reserved')).toEqualTypeOf<
      Promise<unknown>
    >();
    expectTypeOf(
      secureClient.predictions.post<{ count: number }>('/reserved'),
    ).toEqualTypeOf<Promise<{ count: number }>>();
  });

  it('retains binary, empty and raw service result types and existing getters', () => {
    expectTypeOf(
      publicClient.predictions.get('/reserved', { responseType: 'blob' }),
    ).toEqualTypeOf<Promise<Blob>>();
    expectTypeOf(
      secureClient.predictions.get('/reserved', {
        responseType: 'arrayBuffer',
      }),
    ).toEqualTypeOf<Promise<ArrayBuffer>>();
    expectTypeOf(
      publicClient.predictions.post('/reserved', { responseType: 'text' }),
    ).toEqualTypeOf<Promise<string>>();
    expectTypeOf(
      secureClient.predictions.patch('/reserved', { responseType: 'raw' }),
    ).toEqualTypeOf<Promise<Response>>();
    expectTypeOf(
      publicClient.predictions.del('/reserved', { responseType: 'empty' }),
    ).toEqualTypeOf<Promise<void>>();
    // Every REST operation uses the Predictions endpoint.
    expectTypeOf(publicClient).not.toHaveProperty('clob');
    expectTypeOf(secureClient).not.toHaveProperty('secureClob');
  });

  it('exports the service type without its constructor from the root entry point', () => {
    expectTypeOf<RootServiceClient>().toEqualTypeOf<ServiceClient>();
    // @ts-expect-error The root entry point exports ServiceClient as a type only.
    new RootServiceClient({ root: 'https://example.com' });
  });
});

it('rejects platform secrets in the browser configuration', async () => {
  const browserSafe = await import('./index');
  // @ts-expect-error Server-held Platform API Keys must not be exposed from the browser entrypoint.
  browserSafe.platformApiKey;
  browserSafe.remotePlatformApiKey({
    url: '/challenge',
    // @ts-expect-error Browser configuration has no Platform API Key secret field.
    key: 'pm_sk_synthetic',
  });
});
