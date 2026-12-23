import { blake3 } from '@noble/hashes/blake3';
import { concatBytes, hexToBytes, utf8ToBytes } from '@noble/hashes/utils';
import { toIsoDateTimeString } from '@polymarket/bindings';
import {
  PerpsAccountIdSchema,
  PerpsAccountResolutionSchema,
  type PerpsAuthDomain,
  PerpsAuthDomainSchema,
  type PerpsPushChallengeSchema,
  PerpsRetailRevocationReceiptSchema,
  type PerpsSessionDelegation,
  PerpsUint64Schema,
} from '@polymarket/bindings/perps';
import {
  type BigIntString,
  type Ed25519PrivateKey,
  type Ed25519PublicKey,
  type EvmAddress,
  type EvmSignature,
  expectEvmAddress,
  expectEvmSignature,
  type HexString,
  isSameEvmAddress,
} from '@polymarket/types';
import * as Ed25519 from 'ox/Ed25519';
import * as Secp256k1 from 'ox/Secp256k1';
import * as Signature from 'ox/Signature';
import * as TypedData from 'ox/TypedData';
import { z } from 'zod';
import {
  SigningError,
  UnexpectedResponseError,
  UserInputError,
} from '../../errors';
import { parseUserInput } from '../../input';
import type { ServiceClient } from '../../ServiceClient';
import type { Signer, TypedDataPayload } from '../../types';

const ORDER_ENTRY = 1;
const OPEN_ORDERS = 1 << 1;
const ACCOUNT_READ = 1 << 3;
const ACCOUNT_RISK = 1 << 6;
const FORWARDING_SCOPE = (1 << 30) | ORDER_ENTRY | OPEN_ORDERS;
const TRADING_SCOPE = ORDER_ENTRY | OPEN_ORDERS | ACCOUNT_READ | ACCOUNT_RISK;
const DEFAULT_CREDENTIAL_LIFETIME_MS = 7 * 24 * 60 * 60 * 1000;

// Earlier v2 drafts persisted Unix milliseconds. Always return the canonical ISO form.
const credentialExpirySchema = z
  .union([z.string(), z.number().int().positive()])
  .transform((input, ctx) => {
    const date = new Date(input);
    if (Number.isFinite(date.getTime())) {
      const iso = date.toISOString();
      if (typeof input === 'number' || input === iso)
        return toIsoDateTimeString(iso);
    }
    ctx.addIssue({
      code: 'custom',
      message: 'Expected a UTC credential expiry with millisecond precision.',
    });
    return z.NEVER;
  });

const walletSignatureSchema = z
  .string()
  .regex(/^0x[0-9a-fA-F]{130}$/)
  .transform((value) => expectEvmSignature(value));
const delegationSchema = z.object({
  accountId: PerpsAccountIdSchema,
  privateKey: z
    .string()
    .regex(/^0x[0-9a-fA-F]{64}$/)
    .transform((value) => value as Ed25519PrivateKey),
  expiresAt: credentialExpirySchema,
  nonce: PerpsUint64Schema,
  scope: z.number().int().positive().max(0xffffffff),
  walletSignature: walletSignatureSchema,
  marketMakerGrant: z
    .object({
      gatewayPublicKey: z
        .string()
        .regex(/^0x[0-9a-fA-F]{64}$/)
        .transform((value) => value.toLowerCase() as Ed25519PublicKey),
      nonce: PerpsUint64Schema,
      walletSignature: walletSignatureSchema,
    })
    .readonly()
    .optional(),
});
const delegationFields = [
  { name: 'accountId', type: 'uint32' },
  { name: 'sessionPublicKey', type: 'bytes32' },
  { name: 'expiresAtUnixMs', type: 'uint64' },
  { name: 'nonce', type: 'uint64' },
  { name: 'scope', type: 'uint32' },
];

function nonce(): bigint {
  return new DataView(
    crypto.getRandomValues(new Uint8Array(8)).buffer,
  ).getBigUint64(0);
}

function le64(value: bigint): Uint8Array {
  const bytes = new Uint8Array(8);
  new DataView(bytes.buffer).setBigUint64(0, value, true);
  return bytes;
}
function lengthPrefixed(value: string): Uint8Array {
  const bytes = utf8ToBytes(value);
  const size = new Uint8Array(2);
  new DataView(size.buffer).setUint16(0, bytes.length, true);
  return concatBytes(size, bytes);
}

function consent(
  domain: PerpsAuthDomain,
  fields: Pick<
    PerpsSessionDelegation,
    'accountId' | 'expiresAt' | 'nonce' | 'scope'
  >,
  publicKey: `0x${string}`,
): TypedDataPayload {
  return {
    domain,
    primaryType: 'MatchboxSessionDelegation',
    types: {
      EIP712Domain: TypedData.extractEip712DomainTypes(domain),
      MatchboxSessionDelegation: delegationFields,
    },
    message: {
      accountId: fields.accountId,
      sessionPublicKey: publicKey,
      expiresAtUnixMs: BigInt(Date.parse(fields.expiresAt)),
      nonce: BigInt(fields.nonce),
      scope: fields.scope,
    },
  };
}

async function authorize(signer: Signer, payload: TypedDataPayload) {
  try {
    return await signer.signTypedData(payload);
  } catch (error) {
    throw SigningError.fromError(error);
  }
}

export function isRetailCredentialCandidate(value: unknown): boolean {
  return (
    typeof value === 'object' &&
    value !== null &&
    ('walletSignature' in value ||
      ('accountId' in value && 'privateKey' in value))
  );
}

export type RetailWriteProof = (
  method: string,
  path: string,
  body: string,
) => string;
type RetailAccountChallenge = z.input<typeof PerpsPushChallengeSchema>;
export type RetailAccountProof = (challenge: RetailAccountChallenge) => string;

export class RetailCredential {
  #credentials: Readonly<PerpsSessionDelegation>;
  get credentials() {
    return this.#credentials;
  }
  readonly #owner: EvmAddress;
  readonly domain: PerpsAuthDomain;
  readonly digest: `0x${string}`;
  readonly #publicKey: string;
  readonly #expiresAtUnixMs: number;

  constructor(input: unknown, domain: PerpsAuthDomain, owner: EvmAddress) {
    const data = parseUserInput(input, delegationSchema);
    this.#expiresAtUnixMs = Date.parse(data.expiresAt);
    if (this.#expiresAtUnixMs <= Date.now()) {
      throw new UserInputError('Perps credentials have expired.');
    }
    this.domain = domain;
    this.#credentials = Object.freeze(data);
    this.#owner = owner;
    const publicKey = Ed25519.getPublicKey({ privateKey: data.privateKey });
    this.#publicKey = publicKey.slice(2);
    this.digest = TypedData.getSignPayload(consent(domain, data, publicKey));
    this.#checkOwner(this.digest, data.walletSignature);
    if (data.marketMakerGrant)
      this.#checkOwner(
        this.#forwardingDigest(data.marketMakerGrant),
        data.marketMakerGrant.walletSignature,
      );
  }

  #checkOwner(payload: HexString, walletSignature: EvmSignature) {
    let recovered: EvmAddress;
    try {
      recovered = expectEvmAddress(
        Secp256k1.recoverAddress({
          payload,
          signature: Signature.fromHex(walletSignature),
        }),
      );
    } catch {
      throw new UserInputError('Invalid Perps delegation signature.');
    }
    if (!isSameEvmAddress(this.#owner, recovered))
      throw new UserInputError(
        'Perps credentials do not match this wallet and deployment.',
      );
  }

  #forwardingDigest(grant: {
    gatewayPublicKey: Ed25519PublicKey;
    nonce: BigIntString;
  }) {
    return TypedData.getSignPayload(
      consent(
        this.domain,
        { ...this.credentials, scope: FORWARDING_SCOPE, nonce: grant.nonce },
        grant.gatewayPublicKey,
      ),
    );
  }

  /** @internal */
  async marketMakerHello(
    challenge: string,
    keys: string[] | undefined,
    cancelOnDisconnect: boolean,
    signer?: Signer,
  ) {
    const data = this.credentials;
    let grant = data.marketMakerGrant;
    if (Date.now() >= this.#expiresAtUnixMs)
      throw new UserInputError('Perps credentials have expired.');
    if (keys?.includes(this.#publicKey))
      throw new UserInputError(
        'The gateway must use a different key from the caller.',
      );
    if (!grant) {
      const key = keys?.[0];
      if (!key || !signer)
        throw new UserInputError('Missing market-maker gateway authorization.');
      const gatewayPublicKey = `0x${key}` as Ed25519PublicKey;
      const fields = {
        ...data,
        scope: FORWARDING_SCOPE,
        nonce: nonce().toString() as BigIntString,
      };
      const walletSignature = await authorize(
        signer,
        consent(this.domain, fields, gatewayPublicKey),
      );
      grant = Object.freeze({
        gatewayPublicKey,
        nonce: fields.nonce,
        walletSignature,
      });
      this.#checkOwner(this.#forwardingDigest(grant), walletSignature);
      this.#credentials = Object.freeze({ ...data, marketMakerGrant: grant });
    }
    const key = grant.gatewayPublicKey.slice(2);
    if (key === this.#publicKey || (keys && !keys.includes(key)))
      throw new UserInputError(
        'The saved market-maker grant does not match this gateway.',
      );
    const account = new Uint8Array(4);
    new DataView(account.buffer).setUint32(0, data.accountId, true);
    const payload = concatBytes(
      utf8ToBytes('matchbox/ws-mm/hello/v1\0'),
      hexToBytes(challenge),
      account,
      Uint8Array.of(Number(cancelOnDisconnect)),
      hexToBytes(this.digest.slice(2)),
      hexToBytes(this.#forwardingDigest(grant).slice(2)),
    );
    const signature = Ed25519.sign({
      privateKey: data.privateKey,
      payload,
      as: 'Hex',
    });
    // The gateway requires unquoted uint64 nonces, including values above 2^53.
    const raw = JSON as JSON & { rawJSON(value: string): unknown };
    const delegation = (
      publicKey: string,
      scope: number,
      proof: Pick<PerpsSessionDelegation, 'nonce' | 'walletSignature'>,
    ) => ({
      account_id: data.accountId,
      session_public_key: publicKey,
      expires_at_unix_ms: this.#expiresAtUnixMs,
      nonce: raw.rawJSON(proof.nonce),
      scope,
      wallet_signature: proof.walletSignature.slice(2).toLowerCase(),
    });
    return {
      type: 'hello',
      version: 1,
      account_id: data.accountId,
      caller_delegation: delegation(this.#publicKey, data.scope, data),
      delegation: delegation(key, FORWARDING_SCOPE, grant),
      signature: signature.slice(2),
      features: { cancel_on_disconnect: cancelOnDisconnect },
    };
  }

  authorization(
    method: string,
    path: string,
    contentHash: Uint8Array,
    timestamp = Date.now(),
    requestNonce = nonce(),
  ): string {
    const data = this.credentials;
    if (timestamp >= this.#expiresAtUnixMs)
      throw new UserInputError('Perps credentials have expired.');
    const account = new Uint8Array(4);
    new DataView(account.buffer).setUint32(0, data.accountId, true);
    const payload = concatBytes(
      utf8ToBytes('MBX-RETAIL-V1'),
      hexToBytes(this.digest.slice(2)),
      account,
      lengthPrefixed(method),
      lengthPrefixed(path),
      contentHash,
      le64(BigInt(timestamp)),
      le64(requestNonce),
    );
    const signature = Ed25519.sign({
      payload,
      privateKey: data.privateKey,
      as: 'Hex',
    });
    return (
      'Matchbox-Session ' +
      [
        data.accountId,
        this.#publicKey,
        this.#expiresAtUnixMs,
        data.nonce,
        data.scope,
        data.walletSignature.slice(2).toLowerCase(),
        timestamp,
        requestNonce,
        signature.slice(2),
      ].join(':')
    );
  }

  writeProof(method: string, path: string, body: string): string {
    return this.authorization(method, path, blake3(utf8ToBytes(body)));
  }
  readProof(method: string, path: string, queryOrBody: string): string {
    return this.authorization(
      method,
      path,
      blake3(concatBytes(utf8ToBytes('MBX-READ-V1'), utf8ToBytes(queryOrBody))),
    );
  }
  accountProof(challenge: RetailAccountChallenge): string {
    if (BigInt(challenge.wal_identity) !== BigInt(this.domain.salt))
      throw new UnexpectedResponseError(
        'Account feed belongs to a different Perps deployment.',
      );
    const content = blake3(
      concatBytes(
        utf8ToBytes('MBX-PLANE-V1'),
        le64(BigInt(`0x${challenge.plane}`)),
        le64(BigInt(challenge.wal_identity)),
        hexToBytes(challenge.nonce),
      ),
    );
    return this.authorization('SUBSCRIBE', '/account', content);
  }
}

export async function openRetailCredential(
  api: ServiceClient,
  signer: Signer,
  owner: EvmAddress,
  saved: unknown,
  expiresIn = DEFAULT_CREDENTIAL_LIFETIME_MS,
): Promise<RetailCredential> {
  const domain = await api.getWorkflow('/v1/info/auth', {
    schema: PerpsAuthDomainSchema,
  });
  if (isRetailCredentialCandidate(saved))
    return new RetailCredential(saved, domain, owner);
  if (
    !Number.isFinite(new Date(Date.now() + expiresIn).getTime()) ||
    !Number.isSafeInteger(expiresIn) ||
    expiresIn <= 0
  )
    throw new UserInputError(
      'Expected a positive Perps credential lifetime in milliseconds.',
    );
  const proof = await authorize(signer, {
    domain,
    primaryType: 'MatchboxAccountResolution',
    message: {},
    types: {
      EIP712Domain: TypedData.extractEip712DomainTypes(domain),
      MatchboxAccountResolution: [],
    },
  });
  const account = await api.getWorkflow('/v1/accounts/resolve', {
    params: new URLSearchParams({ wallet_signature: proof }),
    schema: PerpsAccountResolutionSchema,
  });
  if (!isSameEvmAddress(account.address, owner) || account.account_id == null)
    throw new UnexpectedResponseError(
      'The wallet does not have a resolved Perps account on this deployment.',
    );
  const fields: Omit<PerpsSessionDelegation, 'walletSignature'> = {
    accountId: account.account_id,
    privateKey: Ed25519.randomPrivateKey() as Ed25519PrivateKey,
    expiresAt: parseUserInput(Date.now() + expiresIn, credentialExpirySchema),
    nonce: `${nonce()}`,
    scope: TRADING_SCOPE,
  };
  const walletSignature = await authorize(
    signer,
    consent(
      domain,
      fields,
      Ed25519.getPublicKey({ privateKey: fields.privateKey }),
    ),
  );
  return new RetailCredential({ ...fields, walletSignature }, domain, owner);
}

export async function revokeRetailCredential(
  api: ServiceClient,
  owner: EvmAddress,
  saved: unknown,
): Promise<void> {
  const domain = await api.getWorkflow('/v1/info/auth', {
    schema: PerpsAuthDomainSchema,
  });
  const key = new RetailCredential(saved, domain, owner);
  const path = '/v1/account/credentials/delete';
  const json = { digest: key.digest.slice(2) };
  await api.post(path, {
    json,
    headers: {
      Authorization: key.writeProof('POST', path, JSON.stringify(json)),
    },
    retry: false,
    schema: PerpsRetailRevocationReceiptSchema,
  });
}
