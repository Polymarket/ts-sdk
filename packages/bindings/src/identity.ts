import { z } from 'zod';
import { BearerCredentialsSchema } from './credentials';
import { WalletType } from './gamma/wallet';
import { type EvmAddress, EvmAddressSchema } from './shared';

/**
 * The account a session belongs to: the signer, the wallet bound to the
 * session and its type, and the trading key that owns its orders.
 */
export type AuthIdentity = {
  signer: EvmAddress;
  wallet?: EvmAddress;
  /** The type of `wallet`, when the server states one this version knows. */
  walletType?: WalletType;
  clobApiKey?: string;
};

// A wallet type this version does not know leaves the type unstated, so the
// session stays usable.
const StatedWalletTypeSchema = z.enum(WalletType).nullish().catch(undefined);

export const AuthIdentitySchema = z
  .object({
    signer: EvmAddressSchema,
    wallet: EvmAddressSchema.nullish(),
    signatureType: StatedWalletTypeSchema,
    clobApiKey: z.string().min(1).nullish(),
  })
  .transform(
    ({ signer, wallet, signatureType, clobApiKey }): AuthIdentity => ({
      signer,
      wallet: wallet ?? undefined,
      walletType: wallet ? (signatureType ?? undefined) : undefined,
      clobApiKey: clobApiKey ?? undefined,
    }),
  );

/**
 * A session's account and access lifetime in seconds.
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

/**
 * The account an access token's claims name, for servers that do not return
 * `identity` beside the token. Claims are decoded for identity continuity
 * only. Authentication and signature verification remain the server's
 * responsibility.
 */
export const AccessTokenIdentitySchema = z
  .object({
    sub: EvmAddressSchema,
    wallet: EvmAddressSchema.optional(),
    signature_type: StatedWalletTypeSchema,
    clob_api_key: z.string().optional(),
  })
  .transform(
    (claims): AuthIdentity => ({
      signer: claims.sub,
      wallet: claims.wallet,
      walletType: claims.wallet
        ? (claims.signature_type ?? undefined)
        : undefined,
      clobApiKey: claims.clob_api_key,
    }),
  );
export const SocketAuthResponseSchema = z.object({
  type: z.literal('auth'),
  success: z.boolean(),
});
