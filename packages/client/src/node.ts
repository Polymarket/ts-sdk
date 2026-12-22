import process from 'node:process';
import { invariant } from '@polymarket/types';
import { z } from 'zod';
import { PlatformApiKeyAuthorization } from './authorization';
import { makeErrorGuard, SigningError, UserInputError } from './errors';
import { buildHmacSignature } from './hmac';
import { parseUserInput } from './input';
import { BuilderAuthorization } from './prediction-signing';
import type { ApiKeyAuthorization, ApiKeyAuthorizationRequest } from './types';

invariant(
  process.release.name === 'node',
  'The @polymarket/client/node entrypoint requires a Node.js runtime.',
);
invariant(
  typeof window === 'undefined' && typeof document === 'undefined',
  'The @polymarket/client/node entrypoint cannot be imported in a browser-like runtime.',
);

export type BuilderApiKeyCreds = {
  key: string;
  secret: string;
  passphrase: string;
};

export function builderApiKey(
  options: BuilderApiKeyCreds,
): ApiKeyAuthorization {
  return new LocalBuilderApiKey(options);
}

class LocalBuilderApiKey extends BuilderAuthorization {
  readonly #credentials: BuilderApiKeyCreds;

  constructor(credentials: BuilderApiKeyCreds) {
    super();
    this.#credentials = credentials;
  }

  protected override async sign(
    request: ApiKeyAuthorizationRequest,
  ): Promise<HeadersInit> {
    try {
      const timestamp = Math.floor(Date.now() / 1000);

      return {
        POLY_BUILDER_API_KEY: this.#credentials.key,
        POLY_BUILDER_PASSPHRASE: this.#credentials.passphrase,
        POLY_BUILDER_SIGNATURE: await buildHmacSignature(
          this.#credentials.secret,
          timestamp,
          request.method,
          request.path,
          request.body,
        ),
        POLY_BUILDER_TIMESTAMP: `${timestamp}`,
      };
    } catch (error) {
      throw SigningError.fromError(
        error,
        'Could not sign the builder-authenticated request',
      );
    }
  }
}

export type PlatformApiKeyError = UserInputError;
export const PlatformApiKeyError = makeErrorGuard(UserInputError);

/** Configures a server-held application key. Import only from `@polymarket/client/node`.
 * @example
 * ```ts
 * const apiKey = platformApiKey(process.env.POLYMARKET_PLATFORM_API_KEY!);
 * ```
 * @throws {@link PlatformApiKeyError} Thrown for an invalid key.
 */
export function platformApiKey(key: string): ApiKeyAuthorization {
  const secret = parseUserInput(
    key,
    z
      .string()
      .min(1)
      .regex(/^[\x21-\x7e]+$/),
  );
  return new PlatformApiKeyAuthorization(secret);
}
