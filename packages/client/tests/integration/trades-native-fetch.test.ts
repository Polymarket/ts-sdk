import { it } from './fixtures';

it('GET account trades via native fetch', async ({ secureClientWithDepositWallet: client }) => {
  const { accessToken } = client.credentials;
  if (!accessToken) throw new Error('No bearer session');
  const response = await fetch('https://api.defi.polymarket.com/v1/me/trades', {
    headers: { Authorization: `Bearer ${accessToken}` },
    redirect: 'error',
    signal: AbortSignal.timeout(15000),
  });
  const body = await response.json().catch(() => null);
  console.log('Native GET /v1/me/trades', JSON.stringify({
    status: response.status,
    requestId: response.headers.get('x-request-id'),
    ray: response.headers.get('cf-ray'),
    dataIsArray: Array.isArray(body?.data),
    internalServerError: [body?.error, body?.message, body?.error?.message].includes('Internal server error'),
  }));
});
