import { describe, expect, it } from 'vitest';
import { TokenResponseSchema } from './identity';
import { EvmAddressSchema } from './shared';

const signer = '0x00000000000000000000000000000000000000aa';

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
        clobApiKey: undefined,
      },
    });
  });
});
