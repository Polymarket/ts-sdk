import {
  ErrorResponseSchema,
  type OwnershipChallenge,
  type OwnershipChallengeRequest,
  OwnershipChallengeSchema,
} from '@polymarket/bindings';
import { setNonBlockingTimeout } from '@polymarket/types';
import { z } from 'zod';
import {
  makeErrorGuard,
  RateLimitError,
  RequestAbortedError,
  RequestRejectedError,
  SigningError,
  TransportError,
  UnexpectedResponseError,
  UserInputError,
} from './errors';
import { parseUserInput } from './input';
import { BuilderAuthorization } from './prediction-signing';
import {
  assertNotAborted,
  DEFAULT_REQUEST_TIMEOUT_MS,
  withAbort,
} from './request-options';
import { parseRetryAfter } from './ServiceClient';
import type {
  ApiKeyAuthorization,
  ApiKeyAuthorizationOptions,
  ApiKeyAuthorizationRequest,
  ApiKeyRequestContext,
} from './types';

/** @internal */
export class PlatformApiKeyAuthorization implements ApiKeyAuthorization {
  readonly #key: string;
  constructor(key: string) {
    this.#key = key;
  }

  authorize(
    { path }: ApiKeyAuthorizationRequest,
    { authenticated }: ApiKeyRequestContext,
  ): HeadersInit {
    if (authenticated) return {};
    // A public client can call these session endpoints directly.
    const pathname = path.split('?', 1)[0];
    if (pathname === '/v1/auth/refresh' || pathname === '/v1/auth/logout')
      return {};
    return { 'X-API-Key': this.#key };
  }
}

export type RelayerApiKeyConfig = {
  key: string;
  address: string;
};

export type RemoteBuilderSigningConfig = {
  /**
   * URL for the application's remote builder-signing endpoint.
   *
   * This may be an absolute `http` or `https` URL, or a root-relative path
   * such as `/api/builder/sign` in browser environments.
   */
  url: string;
  /**
   * Fetch credential mode for requests to the remote signer.
   *
   * Set this when the signer relies on cookie-backed authentication, especially
   * for cross-origin requests that require `include`.
   */
  credentials?: RequestCredentials;
  /**
   * Additional headers to send to the remote signer.
   *
   * Use this for application-specific authorization such as bearer tokens,
   * tenant headers, or CSRF headers. The SDK always sends JSON.
   */
  headers?: HeadersInit | (() => HeadersInit | Promise<HeadersInit>);
};

const RemoteBuilderSigningResponseSchema = z.object({
  POLY_BUILDER_API_KEY: z.string().min(1),
  POLY_BUILDER_TIMESTAMP: z.string().min(1),
  POLY_BUILDER_PASSPHRASE: z.string().min(1),
  POLY_BUILDER_SIGNATURE: z.string().min(1),
});

export function remoteBuilderSigning(
  config: RemoteBuilderSigningConfig,
): ApiKeyAuthorization {
  return new RemoteBuilderAuthorization(config);
}

/**
 * @deprecated The session authorizes gasless actions, so this key is no longer
 * sent. Existing configuration keeps working, and the key can be removed.
 */
export function relayerApiKey(
  _config: RelayerApiKeyConfig,
): ApiKeyAuthorization {
  return {};
}

class RemoteBuilderAuthorization extends BuilderAuthorization {
  readonly #config: RemoteBuilderSigningConfig;

  constructor(config: RemoteBuilderSigningConfig) {
    super();
    this.#config = config;
  }

  protected override async sign(
    request: ApiKeyAuthorizationRequest,
    options?: ApiKeyAuthorizationOptions,
  ): Promise<HeadersInit> {
    try {
      assertNotAborted(options?.signal);
      const headers = await resolveJsonHeaders(
        this.#config.headers,
        options?.signal,
      );
      assertNotAborted(options?.signal);
      const fetch = options?.fetch ?? globalThis.fetch;
      const response = await withAbort(
        fetch(this.#config.url, {
          body: JSON.stringify({
            body: request.body,
            method: request.method,
            path: request.path,
          }),
          credentials: this.#config.credentials,
          headers,
          method: 'POST',
          mode: 'cors',
          signal: options?.signal,
        }),
        options?.signal,
      );
      if (!response.ok)
        throw new Error(
          `Remote signer rejected request with status ${response.status}`,
        );
      const body: unknown = await withAbort(response.json(), options?.signal);
      return RemoteBuilderSigningResponseSchema.parse(body);
    } catch (error) {
      if (error instanceof RequestAbortedError) throw error;
      throw SigningError.fromError(
        error,
        'Could not authorize the builder-authenticated request',
      );
    }
  }
}

export type RemotePlatformApiKeyConfig = {
  /** Complete challenge-proxy endpoint, used exactly as supplied. Absolute HTTP(S) URLs and root-relative browser paths are supported. */
  url: string;
  /** Cookie mode for authenticating to your application's backend. */
  credentials?: RequestCredentials;
  /** Application authentication or CSRF headers for the proxy. Never supply a Platform API Key or SDK session tokens here. */
  headers?: HeadersInit | (() => HeadersInit | Promise<HeadersInit>);
};

const RemotePlatformApiKeyConfigSchema = z.object({
  url: z
    .string()
    .min(1)
    .refine((value) => {
      if (value.startsWith('/') && !value.startsWith('//'))
        return !value.includes('#') && !value.includes('\\');
      try {
        const url = new URL(value);
        return (
          (url.protocol === 'http:' || url.protocol === 'https:') &&
          url.username === '' &&
          url.password === '' &&
          url.hash === ''
        );
      } catch {
        return false;
      }
    }, 'Expected a complete HTTP(S) URL or root-relative challenge endpoint'),
  credentials: z.enum(['omit', 'same-origin', 'include']).optional(),
  headers: z
    .custom<HeadersInit | (() => HeadersInit | Promise<HeadersInit>)>()
    .optional(),
});

export type RemotePlatformApiKeyError = UserInputError;
export const RemotePlatformApiKeyError = makeErrorGuard(UserInputError);

/** Configures an application backend that proxies challenge creation only.
 * Your backend must authorize the caller and keep its Platform API Key private.
 * Signing, login, refresh and logout happen directly through the SDK.
 * @example
 * ```ts
 * const apiKey = remotePlatformApiKey({ url: '/api/auth/challenge' });
 * const client = await createSecureClient({ signer, wallet, apiKey });
 * ```
 * @throws {@link RemotePlatformApiKeyError} Thrown for invalid configuration.
 */
export function remotePlatformApiKey(
  config: RemotePlatformApiKeyConfig,
): ApiKeyAuthorization {
  const parsed = parseUserInput(config, RemotePlatformApiKeyConfigSchema);
  return new RemotePlatformAuthorization(parsed);
}

class RemotePlatformAuthorization implements ApiKeyAuthorization {
  readonly #config: RemotePlatformApiKeyConfig;
  constructor(config: RemotePlatformApiKeyConfig) {
    this.#config = config;
  }
  async createChallenge(
    request: OwnershipChallengeRequest,
    options?: ApiKeyAuthorizationOptions,
  ): Promise<OwnershipChallenge> {
    assertNotAborted(options?.signal);
    let response: Response;
    try {
      const headers = await resolveJsonHeaders(
        this.#config.headers,
        options?.signal,
      );
      // A platform key must never be supplied through browser configuration.
      if (headers.has('x-api-key'))
        throw new UserInputError(
          'Keep the Platform API Key on the challenge proxy backend.',
        );
      assertNotAborted(options?.signal);
      const timeout = new AbortController();
      const signal =
        options?.signal === undefined
          ? timeout.signal
          : AbortSignal.any([options.signal, timeout.signal]);
      const timer = setNonBlockingTimeout(
        () => timeout.abort(),
        DEFAULT_REQUEST_TIMEOUT_MS,
      );
      try {
        response = await withAbort(
          (options?.fetch ?? globalThis.fetch)(this.#config.url, {
            method: 'POST',
            mode: 'cors',
            cache: 'no-store',
            credentials: this.#config.credentials,
            headers,
            signal,
            body: JSON.stringify({
              signerAddress: request.signer,
              wallet: request.wallet,
              nonce: request.nonce,
            }),
          }),
          signal,
        );
      } finally {
        clearTimeout(timer);
      }
    } catch (error) {
      assertNotAborted(options?.signal);
      if (error instanceof UserInputError) throw error;
      throw new TransportError('Could not reach the challenge proxy.');
    }
    if (!response.ok) {
      const body: unknown = await withAbort(
        response.json().catch(() => undefined),
        options?.signal,
      );
      const error = ErrorResponseSchema.safeParse(body);
      const retryAfter =
        parseRetryAfter(response.headers) ??
        (error.success ? error.data.retryAfter : undefined);
      if (response.status === 429)
        throw new RateLimitError('The challenge proxy was rate limited.', {
          retryAfter,
        });
      const code =
        error.success && /^[a-z][a-z0-9_]{0,127}$/.test(error.data.code ?? '')
          ? error.data.code
          : undefined;
      throw new RequestRejectedError(
        'The challenge proxy rejected the request.',
        { status: response.status, code, retryAfter },
      );
    }
    let body: unknown;
    try {
      body = await withAbort(response.json(), options?.signal);
    } catch (error) {
      if (error instanceof RequestAbortedError) throw error;
      throw new UnexpectedResponseError(
        'The challenge proxy returned an unreadable response.',
      );
    }
    const parsed = OwnershipChallengeSchema.safeParse(body);
    if (!parsed.success)
      throw new UnexpectedResponseError(
        'The challenge proxy returned an invalid challenge.',
      );
    return parsed.data;
  }
}

async function resolveJsonHeaders(
  headers: HeadersInit | (() => HeadersInit | Promise<HeadersInit>) | undefined,
  signal?: AbortSignal,
): Promise<Headers> {
  const resolved =
    typeof headers === 'function'
      ? await withAbort(Promise.resolve(headers()), signal)
      : headers;
  const result = new Headers(resolved);
  result.set('content-type', 'application/json');
  return result;
}
