import { describe, expect, it } from 'vitest';
import { WalletType } from './gamma/wallet';
import { AuthMetadataSchema, TokenResponseSchema } from './identity';
import { EvmAddressSchema } from './shared';

const signer = '0x00000000000000000000000000000000000000aa';
const wallet = '0x00000000000000000000000000000000000000bb';

describe('session identity', () => {
  it.each([
    [0, WalletType.EOA],
    [1, WalletType.POLY_PROXY],
    [2, WalletType.GNOSIS_SAFE],
    [3, WalletType.DEPOSIT_WALLET],
  ])('reads signature type %i as wallet type %i', (signatureType, walletType) => {
    expect(
      AuthMetadataSchema.parse({
        identity: { signer, wallet, signatureType, clobApiKey: 'key' },
        expiresIn: 900,
      }),
    ).toEqual({
      identity: {
        signer: EvmAddressSchema.parse(signer),
        wallet: EvmAddressSchema.parse(wallet),
        walletType,
        clobApiKey: 'key',
      },
      expiresIn: 900,
    });
  });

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
        identity: { signer, wallet: null, signatureType: null },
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
});
