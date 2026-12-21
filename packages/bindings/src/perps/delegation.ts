import type {
  BigIntString,
  Ed25519PrivateKey,
  Ed25519PublicKey,
  EvmSignature,
  HexString,
  Tagged,
} from '@polymarket/types';
import { z } from 'zod';
import { EvmAddressSchema, type IsoDateTimeString } from '../shared';

/** @experimental This API may change in a breaking way in any release, including patch releases. */
export type PerpsAccountId = Tagged<number, 'PerpsAccountId'>;
/** @experimental This API may change in a breaking way in any release, including patch releases. */
export type { Ed25519PrivateKey };
/** @experimental This API may change in a breaking way in any release, including patch releases. */
export type PerpsSessionDelegation = {
  privateKey: Ed25519PrivateKey;
  accountId: PerpsAccountId;
  /** Absolute expiry in UTC, with millisecond precision. */
  expiresAt: IsoDateTimeString;
  nonce: BigIntString;
  scope: number;
  walletSignature: EvmSignature;
  /** Owner authorization for the provisioned gateway, saved with the session. */
  marketMakerGrant?: Readonly<{
    gatewayPublicKey: Ed25519PublicKey;
    nonce: BigIntString;
    walletSignature: EvmSignature;
  }>;
};

/** @experimental This API may change in a breaking way in any release, including patch releases. */
export const PerpsAccountIdSchema = z
  .number()
  .int()
  .positive()
  .max(0xffffffff)
  .transform((value) => value as PerpsAccountId);
/** @experimental This API may change in a breaking way in any release, including patch releases. */
export const PerpsAuthDomainSchema = z.object({
  name: z.literal('Polymarket Matchbox'),
  version: z.literal('1'),
  chainId: z
    .string()
    .regex(/^[1-9]\d{0,15}$/)
    .transform(Number)
    .pipe(z.number().int().positive()),
  salt: z
    .string()
    .regex(/^0x0{48}[a-fA-F0-9]{16}$/)
    .refine((value) => !/^0x0+$/.test(value))
    .transform((value) => value as HexString),
});
/** @experimental This API may change in a breaking way in any release, including patch releases. */
export type PerpsAuthDomain = z.output<typeof PerpsAuthDomainSchema>;
/** @experimental This API may change in a breaking way in any release, including patch releases. */
export const PerpsAccountResolutionSchema = z.object({
  address: z
    .string()
    .transform((value) => (value.startsWith('0x') ? value : `0x${value}`))
    .pipe(EvmAddressSchema),
  account_id: PerpsAccountIdSchema.nullable(),
});
