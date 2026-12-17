import { blake3 } from '@noble/hashes/blake3';
import { utf8ToBytes } from '@noble/hashes/utils';
import { PerpsAuthDomainSchema } from '@polymarket/bindings/perps';
import { type BigIntString, expectEvmAddress } from '@polymarket/types';
import * as Secp256k1 from 'ox/Secp256k1';
import * as Signature from 'ox/Signature';
import { afterEach, describe, expect, expectTypeOf, it, vi } from 'vitest';
import { UserInputError } from '../../errors';
import { ServiceClient } from '../../ServiceClient';
import { privateKey } from '../../viem';
import {
  openRetailCredential,
  RetailCredential,
  revokeRetailCredential,
} from './retail-credentials';

// Published protocol interoperability vector from perpetuals/sdks/read-key/vectors.json.
const vector = {
  credential: {
    accountId: 7,
    privateKey:
      '0x4242424242424242424242424242424242424242424242424242424242424242',
    expiresAt: 4000000000000,
    nonce: '18446744073709551614',
    scope: 8,
    walletSignature:
      '0x436ddff760a7599c6c5b25804b895cda6139e8d3e62be0df960920f75810b4566e16c4ff3ae2c56ce11a9dd094c41012d4d3761071629611d025c32f45499db800',
  },
  digest: '0xb38bd8e9f10e43c7b927a891a5d313054f2c9a3921787e7e4efac4fe4fe62ed2',
  domain: {
    name: 'Polymarket Matchbox',
    version: '1',
    chainId: '137',
    salt: '0x000000000000000000000000000000000000000000000000fedcba9876543210',
  },
  method: 'GET',
  path: '/v1/account/fills',
  query: 'cursor=a%2Fb%2Bc%3D&limit=25&label=caf%C3%A9+fund',
  timestamp: 1800000000123,
  nonce: '17375808098319191535',
  header:
    'Matchbox-Session 7:2152f8d19b791d24453242e15f2eab6cb7cffa7b6a5ed30097960e069881db12:4000000000000:18446744073709551614:8:436ddff760a7599c6c5b25804b895cda6139e8d3e62be0df960920f75810b4566e16c4ff3ae2c56ce11a9dd094c41012d4d3761071629611d025c32f45499db800:1800000000123:17375808098319191535:9e3d6d69297272b534d70914c856a3fbdf4a169b732f6cf162ffcda41055888d441e7dd503f0deb16762f2c42e7819f9610867a18fecd0f7a8f47755be7c4c0c',
} as const;
const domain = PerpsAuthDomainSchema.parse(vector.domain);
const owner = expectEvmAddress(
  Secp256k1.recoverAddress({
    payload: vector.digest,
    signature: Signature.fromHex(vector.credential.walletSignature),
  }),
);
afterEach(() => vi.useRealTimers());

describe('retail delegation', () => {
  it('matches the protocol digest and proof header, including a full-width nonce', () => {
    vi.useFakeTimers();
    vi.setSystemTime(vector.timestamp);
    const migrated = new RetailCredential(vector.credential, domain, owner);
    expect(migrated.credentials.expiresAt).toBe(
      new Date(vector.credential.expiresAt).toISOString(),
    );
    const key = new RetailCredential(
      JSON.parse(JSON.stringify(migrated.credentials)),
      domain,
      owner,
    );
    expectTypeOf(key.credentials.nonce).toEqualTypeOf<BigIntString>();
    expect(key.credentials.nonce).toBe(vector.credential.nonce);
    expect(key.digest).toBe(vector.digest);
    expect(
      key.authorization(
        vector.method,
        vector.path,
        blake3(utf8ToBytes(`MBX-READ-V1${vector.query}`)),
        vector.timestamp,
        BigInt(vector.nonce),
      ),
    ).toBe(vector.header);
  });
  it('rejects a credential from another wallet or deployment, malformed seeds, and expiry', () => {
    vi.useFakeTimers();
    vi.setSystemTime(vector.timestamp);
    expect(
      () =>
        new RetailCredential(
          vector.credential,
          { ...domain, chainId: 1 },
          owner,
        ),
    ).toThrow(UserInputError);
    expect(
      () =>
        new RetailCredential(
          vector.credential,
          domain,
          expectEvmAddress(`0x${'01'.repeat(20)}`),
        ),
    ).toThrow(UserInputError);
    expect(
      () =>
        new RetailCredential(
          { ...vector.credential, privateKey: 'bad' },
          domain,
          owner,
        ),
    ).toThrow(UserInputError);
    const key = new RetailCredential(vector.credential, domain, owner);
    vi.setSystemTime(vector.credential.expiresAt - 1);
    expect(() => key.readProof('GET', vector.path, '')).not.toThrow();
    vi.setSystemTime(vector.credential.expiresAt);
    expect(() => key.readProof('GET', vector.path, '')).toThrow(/expired/);
    expect(
      () => new RetailCredential(vector.credential, domain, owner),
    ).toThrow(UserInputError);
  });
  it('opens from legacy input, resumes from storage and self-revokes without another wallet prompt', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(vector.timestamp);
    const expiresIn = 60_004;
    const expiresAtUnixMs = vector.timestamp + expiresIn;
    const signer = privateKey(`0x${'42'.repeat(32)}`);
    const owner = await signer.getAddress();
    const wallet = vi.spyOn(signer, 'signTypedData');
    const requests: Request[] = [];
    const api = new ServiceClient({
      root: 'https://perps.example',
      fetch: async (input) => {
        const req = new Request(input);
        requests.push(req);
        switch (new URL(req.url).pathname) {
          case '/v1/info/auth':
            return Response.json(vector.domain);
          case '/v1/accounts/resolve':
            return Response.json({ address: owner.slice(2), account_id: 7 });
          case '/v1/account/credentials/delete':
            return Response.json({ ok: true, wal_sequence: '4' });
          default:
            throw new Error('Unexpected route');
        }
      },
    });
    const key = await openRetailCredential(
      api,
      signer,
      owner,
      { proxy: 'legacy' },
      expiresIn,
    );
    expect(key.credentials.expiresAt).toBe(
      new Date(expiresAtUnixMs).toISOString(),
    );
    expect(wallet.mock.calls[1]?.[0].message).toMatchObject({
      expiresAtUnixMs: BigInt(expiresAtUnixMs),
    });
    expect(wallet.mock.calls.map(([p]) => p.primaryType)).toEqual([
      'MatchboxAccountResolution',
      'MatchboxSessionDelegation',
    ]);
    expect(
      new URL(requests[1]?.url ?? 'about:blank').searchParams.get(
        'wallet_signature',
      ),
    ).toMatch(/^0x[0-9a-f]{130}$/);
    const saved: unknown = JSON.parse(JSON.stringify(key.credentials));
    const resumed = await openRetailCredential(api, signer, owner, saved);
    expect(resumed.credentials.expiresAt).toBe(key.credentials.expiresAt);
    expect(resumed.digest).toBe(key.digest);
    await expect(
      openRetailCredential(api, signer, owner, { walletSignature: 'invalid' }),
    ).rejects.toThrow(UserInputError);
    await revokeRetailCredential(api, owner, saved);
    const revoked = requests.at(-1);
    if (!revoked) throw new Error('Missing revoke request');
    expect(await revoked.json()).toEqual({ digest: key.digest.slice(2) });
    expect(revoked.headers.get('Authorization')).toMatch(
      /^Matchbox-Session 7:/,
    );
    expect(revoked.headers.get('Authorization')?.split(':')[2]).toBe(
      String(expiresAtUnixMs),
    );
    expect(wallet).toHaveBeenCalledTimes(2);
  });
});
