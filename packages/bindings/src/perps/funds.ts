import { z } from 'zod';
import {
  BaseUnitsSchema,
  DecimalStringSchema,
  EpochMillisecondsSchema,
  EvmAddressSchema,
  TxHashSchema,
} from '../shared';
import {
  PerpsAssetSchema,
  PerpsDepositStatusSchema,
  PerpsInternalTransferDirection,
  PerpsInternalTransferIdSchema,
  PerpsInternalTransferTypeSchema,
  PerpsKeysetResponseSchema,
  PerpsTxHashSchema,
  PerpsUint64Schema,
  PerpsWithdrawalIdSchema,
  PerpsWithdrawalStatusSchema,
} from './common';
import { milliseconds } from './units';

/**
 * @experimental This API may change in a breaking way in any release, including patch releases.
 */
export const PerpsDepositSchema = z
  .object({
    hash: TxHashSchema,
    asset: PerpsAssetSchema,
    amount: BaseUnitsSchema,
    status: PerpsDepositStatusSchema,
    from: EvmAddressSchema,
    to: EvmAddressSchema,
    confirmations: z.number().int().nonnegative(),
    required_confirmations: z.number().int().nonnegative(),
    created_timestamp: EpochMillisecondsSchema,
    confirmed_timestamp: EpochMillisecondsSchema.optional(),
  })
  .transform((deposit) => ({
    hash: deposit.hash,
    asset: deposit.asset,
    amount: deposit.amount,
    status: deposit.status,
    from: deposit.from,
    to: deposit.to,
    confirmations: deposit.confirmations,
    requiredConfirmations: deposit.required_confirmations,
    createdTimestamp: deposit.created_timestamp,
    confirmedTimestamp: deposit.confirmed_timestamp,
  }));

/**
 * @experimental This API may change in a breaking way in any release, including patch releases.
 */
export type PerpsDeposit = z.infer<typeof PerpsDepositSchema>;

/**
 * @experimental This API may change in a breaking way in any release, including patch releases.
 */
export const ListPerpsDepositsResponseSchema =
  PerpsKeysetResponseSchema(PerpsDepositSchema);

/**
 * @experimental This API may change in a breaking way in any release, including patch releases.
 */
export const PerpsDepositUpdateSchema = z
  .object({
    hash: PerpsTxHashSchema,
    asset: PerpsAssetSchema,
    amount: BaseUnitsSchema,
    status: PerpsDepositStatusSchema,
  })
  .transform((deposit) => ({
    hash: deposit.hash,
    asset: deposit.asset,
    amount: deposit.amount,
    status: deposit.status,
  }));

/**
 * @experimental This API may change in a breaking way in any release, including patch releases.
 */
export const PerpsWithdrawalSchema = z
  .object({
    withdraw_id: PerpsWithdrawalIdSchema,
    asset: PerpsAssetSchema,
    amount: BaseUnitsSchema,
    fee: DecimalStringSchema,
    status: PerpsWithdrawalStatusSchema,
    to: EvmAddressSchema,
    hash: PerpsTxHashSchema,
    confirmations: z.number().int().nonnegative(),
    required_confirmations: z.number().int().nonnegative(),
    created_timestamp: EpochMillisecondsSchema,
    confirmed_timestamp: EpochMillisecondsSchema.optional(),
  })
  .transform((withdrawal) => ({
    withdrawalId: withdrawal.withdraw_id,
    asset: withdrawal.asset,
    amount: withdrawal.amount,
    fee: withdrawal.fee,
    status: withdrawal.status,
    to: withdrawal.to,
    hash: withdrawal.hash,
    confirmations: withdrawal.confirmations,
    requiredConfirmations: withdrawal.required_confirmations,
    createdTimestamp: withdrawal.created_timestamp,
    confirmedTimestamp: withdrawal.confirmed_timestamp,
  }));

/**
 * @experimental This API may change in a breaking way in any release, including patch releases.
 */
export type PerpsWithdrawal = z.infer<typeof PerpsWithdrawalSchema>;

/**
 * @experimental This API may change in a breaking way in any release, including patch releases.
 */
export const ListPerpsWithdrawalsResponseSchema = PerpsKeysetResponseSchema(
  PerpsWithdrawalSchema,
);

/**
 * @experimental This API may change in a breaking way in any release, including patch releases.
 */
export const PerpsWithdrawResponseSchema = z
  .object({
    status: z.enum(['ok', 'err']),
    withdraw_id: PerpsWithdrawalIdSchema.optional(),
    error: z.string().optional(),
  })
  .transform((response) => ({
    status: response.status,
    withdrawalId: response.withdraw_id,
    error: response.error,
  }));

/**
 * @experimental This API may change in a breaking way in any release, including patch releases.
 */
export const PerpsWithdrawalUpdateSchema = z
  .object({
    withdraw_id: PerpsWithdrawalIdSchema,
    asset: PerpsAssetSchema,
    amount: BaseUnitsSchema,
    fee: DecimalStringSchema,
    status: PerpsWithdrawalStatusSchema,
    to: EvmAddressSchema,
    hash: PerpsTxHashSchema,
  })
  .transform((withdrawal) => ({
    withdrawalId: withdrawal.withdraw_id,
    asset: withdrawal.asset,
    amount: withdrawal.amount,
    fee: withdrawal.fee,
    status: withdrawal.status,
    to: withdrawal.to,
    hash: withdrawal.hash,
  }));

/**
 * @experimental This API may change in a breaking way in any release, including patch releases.
 */
export const PerpsInternalTransferSchema = z
  .object({
    kind: z.literal('transfers'),
    event_id: PerpsInternalTransferIdSchema,
    type: PerpsInternalTransferTypeSchema.nullish(),
    asset_id: z.uint32(),
    amount_atoms: z
      .string()
      .regex(/^(0|[1-9][0-9]{0,77})$/, { abort: true })
      .refine((value) => BigInt(value) < 1n << 256n)
      .pipe(BaseUnitsSchema),
    amount: DecimalStringSchema.nullish(),
    direction: z.enum(['incoming', 'outgoing']),
    counterparty: EvmAddressSchema.nullish(),
    label: z.string().nullish(),
    timestamp_ns: PerpsUint64Schema,
  })
  .transform((row) => ({
    transferId: row.event_id,
    assetId: row.asset_id,
    amountAtoms: row.amount_atoms,
    type: row.type ?? null,
    amount: row.amount ?? null,
    counterparty: row.counterparty ?? null,
    label: row.label ?? undefined,
    direction:
      row.direction === 'incoming'
        ? PerpsInternalTransferDirection.In
        : PerpsInternalTransferDirection.Out,
    createdTimestamp: milliseconds(row.timestamp_ns),
  }));

/**
 * @experimental This API may change in a breaking way in any release, including patch releases.
 */
export type PerpsInternalTransfer = z.infer<typeof PerpsInternalTransferSchema>;

/**
 * @experimental This API may change in a breaking way in any release, including patch releases.
 */
export const ListPerpsInternalTransfersResponseSchema =
  PerpsKeysetResponseSchema(
    z
      .object({ data: PerpsInternalTransferSchema })
      .transform((row) => row.data),
  ).and(z.object({ kind: z.literal('transfers') }));
