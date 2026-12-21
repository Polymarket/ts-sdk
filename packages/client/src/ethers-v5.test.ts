import { expectEvmAddress } from '@polymarket/types';
import { ethers } from 'ethers-v5';
import { describe, expect, it, vi } from 'vitest';
import { TransactionFailedError } from './errors';
import { signerFrom } from './ethers-v5';

const address = expectEvmAddress('0x1111111111111111111111111111111111111111');
const originalHash = `0x${'12'.repeat(32)}`;
const replacementHash = `0x${'34'.repeat(32)}`;

async function sendRepricedTransaction(status: 0 | 1) {
  // Control the ethers wait boundary so this test needs no live transaction.
  const replacement = Object.assign(new Error('transaction was replaced'), {
    code: 'TRANSACTION_REPLACED',
    cancelled: false,
    reason: 'repriced',
    receipt: { transactionHash: replacementHash, status },
  });
  const signer = new ethers.VoidSigner(address);
  vi.spyOn(signer, 'sendTransaction').mockResolvedValueOnce({
    hash: originalHash,
    from: address,
    confirmations: 0,
    nonce: 0,
    gasLimit: ethers.BigNumber.from(21_000),
    value: ethers.BigNumber.from(0),
    data: '0x',
    chainId: 137,
    wait: vi.fn().mockRejectedValueOnce(replacement),
  });
  const handle = await signerFrom(signer).sendTransaction({
    chainId: 137,
    to: address,
  });
  return { handle, replacement };
}

describe('Ethers v5 transaction replacement', () => {
  it('reports a confirmed revert and keeps the replacement hash', async () => {
    const { handle, replacement } = await sendRepricedTransaction(0);
    await expect(handle.wait()).rejects.toBeInstanceOf(TransactionFailedError);
    expect(handle.transactionHash).toBe(replacement.receipt.transactionHash);
  });

  it('returns the confirmed replacement hash on success', async () => {
    const { handle } = await sendRepricedTransaction(1);
    await expect(handle.wait()).resolves.toEqual({
      transactionHash: replacementHash,
      transactionId: null,
    });
    expect(handle.transactionHash).toBe(replacementHash);
  });
});
