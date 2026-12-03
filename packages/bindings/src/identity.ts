import { z } from 'zod';
import { SignatureType, SignatureTypeSchema } from './clob/signature-type';
import { BearerCredentialsSchema } from './credentials';
import { WalletType } from './gamma/wallet';
import { type EvmAddress, EvmAddressSchema } from './shared';

function walletTypeOf(signatureType: SignatureType): WalletType {
  switch (signatureType) {
    case SignatureType.EOA:
      return WalletType.EOA;
    case SignatureType.POLY_PROXY:
      return WalletType.POLY_PROXY;
    case SignatureType.POLY_GNOSIS_SAFE:
      return WalletType.GNOSIS_SAFE;
    case SignatureType.POLY_1271:
      return WalletType.DEPOSIT_WALLET;
  }
}

/**
 * The account a session belongs to: the signer, the wallet bound to the
 * session and its type, and the trading key that owns its orders.
 */
export type AuthIdentity = {
  signer: EvmAddress;
  wallet?: EvmAddress;
  walletType?: WalletType;
  clobApiKey?: string;
};

export const AuthIdentitySchema = z
  .object({
    signer: EvmAddressSchema,
    wallet: EvmAddressSchema.nullish(),
    signatureType: SignatureTypeSchema.nullish(),
    clobApiKey: z.string().min(1).nullish(),
  })
  .transform(
    ({ signer, wallet, signatureType, clobApiKey }): AuthIdentity => ({
      signer,
      wallet: wallet ?? undefined,
      walletType:
        signatureType === undefined || signatureType === null
          ? undefined
          : walletTypeOf(signatureType),
      clobApiKey: clobApiKey ?? undefined,
    }),
  );

/**
 * The account and access lifetime of a session whose tokens the server does
 * not return. `expiresIn` is the access lifetime in seconds.
 */
export const AuthMetadataSchema = z.object({
  identity: AuthIdentitySchema,
  expiresIn: z.number().int().positive(),
});
export type AuthMetadata = z.infer<typeof AuthMetadataSchema>;

/**
 * A login, migration or refresh response. `expiresIn` is the access token's
 * lifetime in seconds when the response was issued, so clients can schedule
 * renewal against their own clock. `identity` names the session's account
 * when the server includes it.
 */
export type TokenResponse = {
  accessToken: string;
  refreshToken: string;
  expiresIn: number;
  identity?: AuthIdentity;
};

export const TokenResponseSchema = BearerCredentialsSchema.extend({
  expiresIn: z.number().int().positive(),
  refreshExpiresIn: z.number().int().nonnegative().optional(),
  identity: AuthIdentitySchema.optional(),
}).transform(
  ({ accessToken, refreshToken, expiresIn, identity }): TokenResponse => ({
    accessToken,
    refreshToken,
    expiresIn,
    identity,
  }),
);

/**
 * A session upgrade response. It carries a new access token only. The refresh
 * token of the session does not change.
 */
export type AccessTokenResponse = {
  accessToken: string;
  expiresIn: number;
  identity?: AuthIdentity;
};

export const AccessTokenResponseSchema = z
  .object({
    accessToken: z.string().min(1),
    expiresIn: z.number().int().positive(),
    identity: AuthIdentitySchema.optional(),
  })
  .transform(
    ({ accessToken, expiresIn, identity }): AccessTokenResponse => ({
      accessToken,
      expiresIn,
      identity,
    }),
  );

const DecimalStringSchema = z.string().regex(/^\d+$/);

function typedDataField<TName extends string, TType extends string>(
  name: TName,
  type: TType,
) {
  return z.object({ name: z.literal(name), type: z.literal(type) }).strict();
}

export type OwnershipChallengeRequest = {
  signer: string;
  wallet?: string;
  nonce?: number;
};

/**
 * An ownership challenge. Its typed data is always the `ClobAuth` attestation
 * under the `ClobAuthDomain` domain. Any other payload is rejected before a
 * wallet is asked to sign it. Unknown domain, type or message fields are
 * rejected rather than stripped, because removing them would change the
 * signed payload.
 */
export const OwnershipChallengeSchema = z.object({
  challengeId: z.uuid(),
  expiresAt: z.iso.datetime(),
  typedData: z.object({
    domain: z
      .object({
        name: z.literal('ClobAuthDomain'),
        version: z.literal('1'),
        chainId: z.number().int().positive(),
      })
      .strict(),
    types: z
      .object({
        EIP712Domain: z.tuple([
          typedDataField('name', 'string'),
          typedDataField('version', 'string'),
          typedDataField('chainId', 'uint256'),
        ]),
        ClobAuth: z.tuple([
          typedDataField('address', 'address'),
          typedDataField('timestamp', 'string'),
          typedDataField('nonce', 'uint256'),
          typedDataField('message', 'string'),
        ]),
      })
      .strict(),
    primaryType: z.literal('ClobAuth'),
    message: z
      .object({
        address: z.string().regex(/^0x[0-9a-fA-F]{40}$/),
        timestamp: DecimalStringSchema,
        nonce: DecimalStringSchema,
        message: z.literal(
          'This message attests that I control the given wallet',
        ),
      })
      .strict(),
  }),
});

export type OwnershipChallenge = z.infer<typeof OwnershipChallengeSchema>;

// Claims are decoded for lifecycle scheduling and identity continuity only.
// Authentication and signature verification remain the server's responsibility.
export const AccessTokenClaimsSchema = z.object({
  exp: z.number().int().positive(),
  sub: EvmAddressSchema,
  client_id: z.string().optional(),
  wallet: EvmAddressSchema.optional(),
  signature_type: SignatureTypeSchema.optional(),
  clob_api_key: z.string().optional(),
});
export type AccessTokenClaims = z.infer<typeof AccessTokenClaimsSchema>;

/**
 * The account an access token names, for servers that do not return
 * `identity` beside the token.
 */
export const AccessTokenIdentitySchema = AccessTokenClaimsSchema.transform(
  (claims): AuthIdentity => ({
    signer: claims.sub,
    wallet: claims.wallet,
    walletType:
      claims.signature_type === undefined
        ? undefined
        : walletTypeOf(claims.signature_type),
    clobApiKey: claims.clob_api_key,
  }),
);
export const SocketAuthResponseSchema = z.object({
  type: z.literal('auth'),
  success: z.boolean(),
});
