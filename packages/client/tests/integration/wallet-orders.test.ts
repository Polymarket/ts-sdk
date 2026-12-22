import { vi } from 'vitest';
import { describe, expect, it } from './fixtures';

describe('Wallet-wide orders', { timeout: 600_000 }, () => {
  it('reads the authenticated wallet without builder credentials', async ({
    secureClientWithDepositWallet,
    environment,
    onTestFinished,
  }) => {
    const requests = vi.spyOn(globalThis, 'fetch');
    onTestFinished(() => requests.mockRestore());
    const firstPage = await secureClientWithDepositWallet
      .listWalletOpenOrders()
      .firstPage();
    expect(Array.isArray(firstPage.items)).toBe(true);
    expect(firstPage.hasMore).toBe(firstPage.nextCursor !== undefined);
    for (const order of firstPage.items) {
      expect(order.makerAddress.toLowerCase()).toBe(
        secureClientWithDepositWallet.account.wallet.toLowerCase(),
      );
      expect(order.signerAddress).toMatch(/^0x[0-9a-f]{40}$/i);
    }
    const urls = requests.mock.calls.map(
      ([input]) =>
        new URL(input instanceof Request ? input.url : String(input)),
    );
    expect(urls.map((url) => url.href)).toContain(
      `${environment.predictions.rest.replace(/\/$/, '')}/v1/me/wallet-orders`,
    );
  });
});
