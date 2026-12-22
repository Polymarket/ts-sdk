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
  type Ed25519PrivateKey,
  type EvmAddress,
  expectEvmAddress,
  expectEvmSignature,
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

const delegationSchema = z.object({
  accountId: PerpsAccountIdSchema,
  privateKey: z
    .string()
    .regex(/^0x[0-9a-fA-F]{64}$/)
    .transform((value) => value as Ed25519PrivateKey),
  expiresAt: credentialExpirySchema,
  nonce: PerpsUint64Schema,
  scope: z.number().int().positive().max(0xffffffff),
  walletSignature: z
    .string()
    .regex(/^0x[0-9a-fA-F]{130}$/)
    .transform((value) => expectEvmSignature(value)),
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
  fields: Omit<PerpsSessionDelegation, 'walletSignature'>,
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
      sessionPublicKey: Ed25519.getPublicKey({ privateKey: fields.privateKey }),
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
  readonly credentials: Readonly<PerpsSessionDelegation>;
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
    this.credentials = Object.freeze(data);
    this.#publicKey = Ed25519.getPublicKey({
      privateKey: data.privateKey,
    }).slice(2);
    this.digest = TypedData.getSignPayload(consent(domain, data));
    let recovered: EvmAddress;
    try {
      recovered = expectEvmAddress(
        Secp256k1.recoverAddress({
          payload: this.digest,
          signature: Signature.fromHex(data.walletSignature),
        }),
      );
    } catch {
      throw new UserInputError('Invalid Perps delegation signature.');
    }
    if (!isSameEvmAddress(owner, recovered))
      throw new UserInputError(
        'Perps credentials do not match this wallet and deployment.',
      );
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
  const walletSignature = await authorize(signer, consent(domain, fields));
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
