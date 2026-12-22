import { describe, expect, it } from 'vitest';
import {
  PerpsKnownInternalTransferType,
  PerpsKnownWithdrawalStatus,
} from './common';
import {
  PerpsDepositUpdateSchema,
  PerpsInternalTransferSchema,
  PerpsWithdrawalSchema,
  PerpsWithdrawalUpdateSchema,
} from './funds';

const baseWithdrawal = {
  withdraw_id: '18446744073709551615',
  asset: 'USDC',
  amount: '1000000',
  fee: '0',
  status: 'pending',
  to: '0x0000000000000000000000000000000000000001',
  confirmations: 0,
  required_confirmations: 10,
  created_timestamp: 1_700_000_000_000,
};

describe('PerpsDepositUpdateSchema', () => {
  it.each(['', '0x'])('normalizes %s pending hashes to undefined', (hash) => {
    const deposit = PerpsDepositUpdateSchema.parse({
      hash,
      asset: 'USDC',
      amount: '1000000',
      status: 'pending',
    });

    expect(deposit.hash).toBeUndefined();
  });
});

describe('PerpsWithdrawalSchema', () => {
  it('normalizes empty pending hashes to undefined', () => {
    const withdrawal = PerpsWithdrawalSchema.parse({
      ...baseWithdrawal,
      hash: '',
    });

    expect(withdrawal.hash).toBeUndefined();
  });

  it('parses failed withdrawals', () => {
    const withdrawal = PerpsWithdrawalSchema.parse({
      ...baseWithdrawal,
      status: 'failed',
    });

    expect(withdrawal.status).toBe(PerpsKnownWithdrawalStatus.Failed);
  });

  it('passes unknown withdrawal statuses through as strings', () => {
    const withdrawal = PerpsWithdrawalSchema.parse({
      ...baseWithdrawal,
      status: 'not-a-status-yet',
    });

    expect(withdrawal.status).toBe('not-a-status-yet');
  });
});

describe('PerpsWithdrawalUpdateSchema', () => {
  it('normalizes placeholder pending hashes to undefined', () => {
    const withdrawal = PerpsWithdrawalUpdateSchema.parse({
      withdraw_id: baseWithdrawal.withdraw_id,
      asset: baseWithdrawal.asset,
      amount: baseWithdrawal.amount,
      fee: baseWithdrawal.fee,
      status: baseWithdrawal.status,
      to: baseWithdrawal.to,
      hash: '0x',
    });

    expect(withdrawal.hash).toBeUndefined();
  });
});

describe('PerpsInternalTransferSchema', () => {
  const rawTransfer = {
    kind: 'transfers',
    event_id: '9007199254740993',
    type: 'transfer',
    asset_id: 3,
    amount_atoms: '100000000',
    amount: '100.00',
    direction: 'outgoing',
    counterparty: '0x0000000000000000000000000000000000000002',
    label: 'treasury-rebalance-42',
    timestamp_ns: '1700000000000999999',
  };

  it('normalizes raw transfer history fields and known classifications', () => {
    const transfer = PerpsInternalTransferSchema.parse(rawTransfer);

    expect(transfer).toEqual({
      transferId: '9007199254740993',
      type: PerpsKnownInternalTransferType.Transfer,
      assetId: 3,
      amountAtoms: '100000000',
      amount: '100.00',
      direction: 'out',
      counterparty: rawTransfer.counterparty,
      label: rawTransfer.label,
      createdTimestamp: 1_700_000_000_000,
    });
  });

  it('parses referral payouts and passes future classifications through', () => {
    expect(
      PerpsInternalTransferSchema.parse({
        ...rawTransfer,
        type: 'referral_payout',
      }).type,
    ).toBe(PerpsKnownInternalTransferType.ReferralPayout);
    expect(
      PerpsInternalTransferSchema.parse({
        ...rawTransfer,
        type: 'future_transfer_type',
      }).type,
    ).toBe('future_transfer_type');
  });

  it('preserves unavailable classifications and rejects empty values', () => {
    const { type: _type, ...withoutType } = rawTransfer;

    expect(PerpsInternalTransferSchema.parse(withoutType).type).toBeNull();
    expect(
      PerpsInternalTransferSchema.safeParse({ ...rawTransfer, type: '' })
        .success,
    ).toBe(false);
  });
});
