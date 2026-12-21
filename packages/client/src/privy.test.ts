import { expectEvmAddress } from '@polymarket/types';
import { PrivyClient } from '@privy-io/node';
import * as viemActions from 'viem/actions';
import { polygon } from 'viem/chains';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { TransactionFailedError, TransportError } from './errors';
import { signerFrom } from './privy';

// A mined revert cannot be produced safely live, so receipts are controlled at
// the wallet adapter boundary.
vi.mock('viem/actions', async (importOriginal) => ({
  ...(await importOriginal<typeof import('viem/actions')>()),
  waitForTransactionReceipt: vi.fn(),
}));

const address = expectEvmAddress(`0x${'12'.repeat(20)}`);
const transactionHash = `0x${'ab'.repeat(32)}` as const;
const replacementHash = `0x${'cd'.repeat(32)}` as const;

async function sendTransaction() {
  const privy = new PrivyClient({
    appId: 'test-app-id',
    appSecret: 'test-app-secret',
  });
  vi.spyOn(privy.wallets().ethereum(), 'sendTransaction').mockResolvedValueOnce(
    {
      hash: transactionHash,
      caip2: `eip155:${polygon.id}`,
      transaction_id: 'test-transaction-id',
    },
  );
  return signerFrom({ privy, walletId: 'test-wallet-id' }).sendTransaction({
    chainId: polygon.id,
    to: address,
  });
}

function receipt(status: 'success' | 'reverted') {
  return {
    blockHash: replacementHash,
    blockNumber: 1n,
    contractAddress: null,
    cumulativeGasUsed: 21_000n,
    effectiveGasPrice: 1n,
    from: address,
    gasUsed: 21_000n,
    logs: [],
    logsBloom: `0x${'00'.repeat(256)}` as const,
    status,
    to: address,
    transactionHash: replacementHash,
    transactionIndex: 0,
    type: 'eip1559' as const,
  };
}

describe('Privy direct transaction settlement', () => {
  afterEach(() => vi.restoreAllMocks());

  it('preserves a mined revert and its replacement hash as a definite failure', async () => {
    vi.mocked(viemActions.waitForTransactionReceipt).mockResolvedValueOnce(
      receipt('reverted'),
    );
    const handle = await sendTransaction();
    const failure = await handle.wait().catch((error) => error);

    expect(failure).toBeInstanceOf(TransactionFailedError);
    expect(failure).not.toBeInstanceOf(TransportError);
    expect(failure.message).toContain(replacementHash);
    expect(handle.transactionHash).toBe(replacementHash);
  });
});
