# Platform API Keys

Platform API Keys identify your application. Bearer credentials identify the signer's session. The server binds the application identity when issuing the challenge and preserves it on refresh. The SDK never accepts a caller-selected `client_id`.

## Server configuration

```ts
import { createSecureClient } from '@polymarket/client';
import { platformApiKey } from '@polymarket/client/node';

const client = await createSecureClient({
  signer,
  wallet,
  apiKey: platformApiKey(process.env.POLYMARKET_PLATFORM_API_KEY!),
  onCredentialsChanged: saveCredentials,
});
```

The local adapter is server-only. It sends `X-API-Key` only while establishing the session: challenge creation, login, wallet binding and L2 credential migration. Login still requires the signer's ownership signature. The session carries the application attribution from then on, so every other `SecureClient` request, including refresh and logout, sends the session token without the key. A `PublicClient` has no session, so it sends the key on each request. A conflicting login key raises the gateway's `RequestRejectedError`. Perps keeps its own endpoint and authentication.

## Browser configuration

```ts
import { createSecureClient, remotePlatformApiKey } from '@polymarket/client';

const client = await createSecureClient({
  signer,
  wallet,
  apiKey: remotePlatformApiKey({
    url: '/api/auth/challenge',
    credentials: 'same-origin',
    headers: () => ({ 'X-CSRF-Token': getCsrfToken() }),
  }),
  onCredentialsChanged: saveCredentials,
});
```

`url` is the complete endpoint, including any query string. The SDK calls it exactly once for challenge creation. Root-relative browser paths and absolute HTTP(S) URLs are supported. Configure application authentication or CSRF headers here; never configure a Platform API Key or SDK bearer credentials. The adapter rejects `X-API-Key` in browser-supplied headers.

The proxy receives a JSON body with only `signerAddress` and optional `wallet` and `nonce`, and must return the challenge as JSON. The signer stays with the browser. Signatures, login tokens, refresh and logout go directly to the gateway. No timer or credential store exists in the adapter; the normal client session owns refresh, callbacks, cancellation and socket renewal. Failed proxy requests are not automatically replayed. Before the wallet signs, the SDK checks that the returned challenge is the `ClobAuth` attestation for the signer and the configured chain, and rejects any other payload with `UnexpectedResponseError`.

## Migrating builder and submission authorization

A client uses either a Platform API Key or a Builder API Key, never both. Use `platformApiKey` for application attribution and `remotePlatformApiKey` for a browser challenge proxy. Builder attribution then comes from the session itself, and the platform adapters add no builder headers to any request. The `submissionApiKey` option no longer exists, so remove it and pass the platform adapter alone:

```ts
import { platformApiKey } from '@polymarket/client/node';

const apiKey = platformApiKey(process.env.POLYMARKET_PLATFORM_API_KEY!);
const client = await createSecureClient({ signer, wallet, apiKey });
```

```ts
const apiKey = remotePlatformApiKey({ url: '/api/auth/challenge' });
```

The challenge endpoint never receives signatures or SDK tokens. The bearer session authorizes gasless actions on its own. These include Deposit Wallet deployment, transfers and other gasless transactions, collateral return, and session-key authorization and revocation. `relayerApiKey` is deprecated and sends nothing, so existing configuration keeps working and the key can be removed. Integrations that do not use a Platform API Key can keep `builderApiKey` or `remoteBuilderSigning`, which still sign gasless actions and orders.

For saved bearer credentials, use the same `createSecureClient({ signer, credentials, apiKey })` workflow with the plain `{ accessToken, refreshToken }` pair; refresh preserves the server-bound application identity. Saved L2 credentials are automatically exchanged directly at `/v1/auth/migrate`, including when using `remotePlatformApiKey`. Migration bypasses the challenge proxy, keeps the L2 secret local, and needs no new wallet signature. The remote challenge adapter does not add application attribution to that exchange. When platform attribution is required, migrate on your server with `platformApiKey`, then restore the returned bearer pair in the browser; the gateway determines the resulting attribution.

A Platform API Key does not give an external session first-party requester socket privileges; external requesters may require REST. Browser price tickets remain separate. See [bearer-session migration](authentication-migration.md) for credential persistence, refresh failure policy and cleanup.

## Release gates

Deterministic tests verify the SDK contract and module boundaries. Deployed key validation, external-origin CORS/edge access, all socket renewal implementations, builder identity and gasless quota continuity must be verified before external release. No SDK configuration change authorizes L2 key retirement or backend deployment.
