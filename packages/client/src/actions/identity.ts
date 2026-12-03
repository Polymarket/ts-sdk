import {
  type AuthMetadata,
  AuthMetadataSchema,
  type BearerCredentials,
  EvmAddressSchema,
  type OwnershipChallenge,
  type OwnershipChallengeRequest,
  OwnershipChallengeSchema,
  type TokenResponse,
  TokenResponseSchema,
} from '@polymarket/bindings';
import { z } from 'zod';
import type { BasePublicClient } from '../clients';
import { L2CredentialsSchema, RUNTIME_HELD_CREDENTIALS } from '../credentials';
import {
  CancelledSigningError,
  makeErrorGuard,
  RateLimitError,
  RequestAbortedError,
  RequestRejectedError,
  SigningError,
  TransportError,
  UnexpectedResponseError,
  UserInputError,
} from '../errors';
import { buildHmacSignature } from '../hmac';
import { parseUserInput } from '../input';
import type { Signer } from '../types';

export const AuthenticationInputSchema = z.object({
  wallet: EvmAddressSchema.optional(),
  nonce: z.number().int().min(0).max(4294967295).optional(),
});

export type CreateOwnershipChallengeRequest = {
  /** Address of the signer that will sign the challenge. */
  signerAddress: string;
  /** Wallet to bind to the session. Omit it for a session without a wallet. */
  wallet?: string;
  /** Selects which derived L2 credential set the login signature also covers. */
  nonce?: number;
};
const CreateOwnershipChallengeRequestSchema = AuthenticationInputSchema.extend({
  signerAddress: EvmAddressSchema,
});
export type CreateOwnershipChallengeError =
  | RateLimitError
  | RequestAbortedError
  | RequestRejectedError
  | TransportError
  | UnexpectedResponseError
  | UserInputError;
export const CreateOwnershipChallengeError = makeErrorGuard(
  RateLimitError,
  RequestAbortedError,
  RequestRejectedError,
  TransportError,
  UnexpectedResponseError,
  UserInputError,
);

/**
 * Creates the ownership challenge that `signer` signs to log in.
 *
 * The challenge is attributed to the application key the client is configured
 * with, if any. With `remotePlatformApiKey`, the request goes to your challenge
 * proxy. Call this action from that proxy's backend route, with a client
 * configured with `platformApiKey`, after checking that the caller may
 * authenticate `signer`, and return the challenge as JSON.
 *
 * @example
 * ```ts
 * const challenge = await createOwnershipChallenge(client, await request.json());
 * return Response.json(challenge);
 * ```
 *
 * @throws {@link CreateOwnershipChallengeError} Thrown for invalid input or a rejected challenge.
 */
export async function createOwnershipChallenge(
  client: BasePublicClient,
  request: CreateOwnershipChallengeRequest,
): Promise<OwnershipChallenge> {
  const params = parseUserInput(request, CreateOwnershipChallengeRequestSchema);
  const challengeRequest: OwnershipChallengeRequest = {
    signer: params.signerAddress,
    wallet: params.wallet,
    nonce: params.nonce,
  };
  if (client.apiKey?.createChallenge !== undefined)
    return client.apiKey.createChallenge(challengeRequest, {
      fetch: client.fetch,
    });
  return client.auth.post('/v1/auth/challenge', {
    json: challengeRequest,
    schema: OwnershipChallengeSchema,
  });
}

/** @internal */
export type LoginRequest = {
  signer: Signer;
  wallet?: string;
  nonce?: number;
};
/** @internal */
export type LoginError =
  | CancelledSigningError
  | RateLimitError
  | RequestAbortedError
  | RequestRejectedError
  | SigningError
  | TransportError
  | UnexpectedResponseError
  | UserInputError;
/** @internal */
export const LoginError = makeErrorGuard(
  CancelledSigningError,
  RateLimitError,
  RequestAbortedError,
  RequestRejectedError,
  SigningError,
  TransportError,
  UnexpectedResponseError,
  UserInputError,
);

/**
 * Signs a server-issued ownership challenge and returns the session
 * credentials. Omit `wallet` to open a session without a wallet. Passing these
 * credentials and a wallet to `createSecureClient` binds the wallet later
 * without signing again.
 * @throws {@link LoginError} Thrown on authentication failure.
 * @internal
 */
export async function login(
  client: BasePublicClient,
  request: LoginRequest,
): Promise<BearerCredentials> {
  if (client.authMode === 'cookie') {
    await client.auth.post('/v1/auth/login', {
      json: await proveOwnership(client, request),
      schema: AuthMetadataSchema,
    });
    return RUNTIME_HELD_CREDENTIALS;
  }
  const { accessToken, refreshToken } = await issueLoginSession(
    client,
    request,
  );
  return { accessToken, refreshToken };
}

/** Logs in and keeps the access-token lifetime for session scheduling. @internal */
export async function issueLoginSession(
  client: BasePublicClient,
  request: LoginRequest,
): Promise<TokenResponse> {
  return client.auth.post('/v1/auth/login', {
    json: await proveOwnership(client, request),
    schema: TokenResponseSchema,
  });
}

/** Signs the ownership challenge for `request.signer` and returns the login body. */
async function proveOwnership(
  client: BasePublicClient,
  request: LoginRequest,
): Promise<{ ownership: { challenge_id: string; signature: string } }> {
  const params = parseUserInput(request, AuthenticationInputSchema);
  let address: string;
  try {
    address = await request.signer.getAddress();
  } catch {
    throw new SigningError('Could not obtain signer address.');
  }
  const signer = parseUserInput(address, EvmAddressSchema);
  let challenge: OwnershipChallenge;
  try {
    challenge = await createOwnershipChallenge(client, {
      signerAddress: signer,
      wallet: params.wallet,
      nonce: params.nonce,
    });
  } catch (error) {
    // A wallet the signer cannot use, such as one that was never deployed,
    // is rejected before anything is signed.
    if (
      params.wallet !== undefined &&
      error instanceof RequestRejectedError &&
      error.code === 'wallet_not_authorized'
    )
      throw new UserInputError(
        `Wallet ${params.wallet} cannot be used by this signer. Provide an existing wallet the signer controls, or omit wallet to use the default Deposit Wallet.`,
        { cause: error },
      );
    throw error;
  }
  // The signature must prove control of this signer on this network only.
  if (
    challenge.typedData.domain.chainId !== client.environment.chainId ||
    challenge.typedData.message.address.toLowerCase() !== signer.toLowerCase()
  )
    throw new UnexpectedResponseError(
      'The ownership challenge does not match the signer and network.',
    );
  let signature: string;
  try {
    signature = await request.signer.signTypedData(challenge.typedData);
  } catch (error) {
    if (error instanceof CancelledSigningError)
      throw new CancelledSigningError('Ownership signing was cancelled.');
    throw new SigningError('Could not sign ownership challenge.');
  }
  return { ownership: { challenge_id: challenge.challengeId, signature } };
}

export type MigrateCredentialsRequest = {
  credentials: { key: string; secret: string; passphrase: string };
  /** Address of the signer that owns the saved credentials. */
  signerAddress: string;
  wallet?: string;
};
const MigrateCredentialsRequestSchema = AuthenticationInputSchema.omit({
  nonce: true,
}).extend({
  credentials: L2CredentialsSchema,
  signerAddress: EvmAddressSchema,
});
export type MigrateCredentialsError =
  | RateLimitError
  | RequestAbortedError
  | RequestRejectedError
  | SigningError
  | TransportError
  | UnexpectedResponseError
  | UserInputError;
export const MigrateCredentialsError = makeErrorGuard(
  RateLimitError,
  RequestAbortedError,
  RequestRejectedError,
  SigningError,
  TransportError,
  UnexpectedResponseError,
  UserInputError,
);

/** Exchanges saved L2 credentials for a bearer session without a new wallet signature.
 * The L2 secret is used locally and is never sent.
 * @throws {@link MigrateCredentialsError} Thrown when migration fails.
 */
export async function migrateCredentials(
  client: BasePublicClient,
  request: MigrateCredentialsRequest,
): Promise<BearerCredentials> {
  if (client.authMode === 'cookie') {
    await client.auth.post('/v1/auth/migrate', {
      json: await migrationProof(request),
      schema: AuthMetadataSchema,
    });
    return RUNTIME_HELD_CREDENTIALS;
  }
  const { accessToken, refreshToken } = await issueMigratedSession(
    client,
    request,
  );
  return { accessToken, refreshToken };
}

/** Migrates and keeps the access-token lifetime for session scheduling. @internal */
export async function issueMigratedSession(
  client: BasePublicClient,
  request: MigrateCredentialsRequest,
): Promise<TokenResponse> {
  return client.auth.post('/v1/auth/migrate', {
    json: await migrationProof(request),
    schema: TokenResponseSchema,
  });
}

/** Proves ownership of saved L2 credentials and returns the migration body. */
async function migrationProof(
  request: MigrateCredentialsRequest,
): Promise<Record<string, string | undefined>> {
  const params = parseUserInput(request, MigrateCredentialsRequestSchema);
  const timestamp = Math.floor(Date.now() / 1000);
  let signature: string;
  try {
    // This canonical migration proof does not dispatch a request to the signed path.
    signature = await buildHmacSignature(
      params.credentials.secret,
      timestamp,
      'GET',
      '/auth/api-keys',
    );
  } catch {
    throw new SigningError('Could not prove L2 credential ownership.');
  }
  return {
    signer: params.signerAddress,
    timestamp: String(timestamp),
    clob_api_key: params.credentials.key,
    clob_passphrase: params.credentials.passphrase,
    clob_signature: signature,
    wallet: params.wallet,
  };
}

/**
 * Reads the session that the runtime's cookies carry. Access that has
 * expired is renewed once. A missing or ended session rejects.
 * @internal
 */
export async function fetchCookieSession(
  client: BasePublicClient,
): Promise<AuthMetadata> {
  try {
    return await client.auth.get('/v1/auth/session', {
      schema: AuthMetadataSchema,
    });
  } catch (error) {
    if (
      !(error instanceof RequestRejectedError) ||
      error.status !== 401 ||
      error.code !== 'expired_access_token'
    )
      throw error;
    return client.auth.post('/v1/auth/refresh', {
      schema: AuthMetadataSchema,
    });
  }
}
