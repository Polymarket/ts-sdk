import { describe, expect, it } from 'vitest';
import { WalletType } from './gamma/wallet';
import { AccessTokenIdentitySchema, TokenResponseSchema } from './identity';
import { EvmAddressSchema } from './shared';

const signer = '0x00000000000000000000000000000000000000aa';
const wallet = '0x00000000000000000000000000000000000000bb';

describe('session identity', () => {
  it('reads token responses with or without identity, token type and refresh lifetime', () => {
    const tokens = { accessToken: 'access', refreshToken: 'refresh' };
    expect(
      TokenResponseSchema.parse({
        ...tokens,
        tokenType: 'Bearer',
        expiresIn: 900,
        refreshExpiresIn: 86_400,
      }),
    ).toEqual({ ...tokens, expiresIn: 900, identity: undefined });
    expect(
      TokenResponseSchema.parse({
        ...tokens,
        expiresIn: 900,
        identity: { signer, wallet: null, signatureType: 3 },
      }),
    ).toEqual({
      ...tokens,
      expiresIn: 900,
      identity: {
        signer: EvmAddressSchema.parse(signer),
        wallet: undefined,
        walletType: undefined,
        clobApiKey: undefined,
      },
    });
  });

  it('states the wallet type only for a bound wallet, ignoring types this version does not know', () => {
    const identity = (signatureType: unknown) =>
      TokenResponseSchema.parse({
        accessToken: 'access',
        refreshToken: 'refresh',
        expiresIn: 900,
        identity: { signer, wallet, signatureType },
      }).identity?.walletType;
    expect(identity(2)).toBe(WalletType.GNOSIS_SAFE);
    expect(identity(7)).toBeUndefined();
    expect(identity('3')).toBeUndefined();
    expect(
      AccessTokenIdentitySchema.parse({
        sub: signer,
        wallet,
        signature_type: 3,
      }).walletType,
    ).toBe(WalletType.DEPOSIT_WALLET);
  });
});
