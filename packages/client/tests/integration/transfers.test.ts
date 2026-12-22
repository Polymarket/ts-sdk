import { WalletType } from '@polymarket/bindings/gamma';
import { describe, expect, it, runMeteredTests } from './fixtures';

describe('Transfers', () => {
  describe('SecureClient.transferErc20', () => {
    // Side effect: sends 1 base unit of collateral from the shared Deposit Wallet to its own signer.
    it.runIf(runMeteredTests)(
      'submits a self-transfer for the collateral token',
      async ({ secureClientWithDepositWallet: secureClient }) => {
        expect(secureClient.account.walletType).toBe(WalletType.DEPOSIT_WALLET);

        const handle = await secureClient.transferErc20({
          amount: 1n,
          recipientAddress: secureClient.account.signer,
          tokenAddress: secureClient.environment.contracts.collateralToken,
        });

        await expect(handle.wait()).resolves.toBeTruthy();
      },
    );
  });
});
