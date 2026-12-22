import { ApiKeySchema, OrderSide } from '@polymarket/bindings';
import { PerpsTimeInForce } from '@polymarket/bindings/perps';
import { HttpResponse, http, ws } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest';
import { createSecureClient } from '../../clients';
import { forkEnvironmentConfig } from '../../environments';
import { privateKey } from '../../viem';
import { vector } from './retail-proof-vector.fixture';
import { mockAccountSocket } from './retail-test-fixture';

const rest = 'https://perps.example';
const accountWs = 'wss://account.example/v1/ws';
const orderWs = 'wss://orders.example/v1/orders/ws';
const clob = 'https://clob.example';
const server = setupServer();
beforeAll(() => server.listen({ onUnhandledRequest: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

it('opens, places, receives a deposit removal, reconnects, resumes and revokes through the public SDK', async () => {
  const signer = privateKey(`0x${'41'.repeat(32)}`);
  const wallet = await signer.getAddress();
  const sign = vi.spyOn(signer, 'signTypedData');
  const feed = mockAccountSocket(server, accountWs);
  const orders: string[] = [];
  const orderId = '18446744073709551615';
  let revoked = false;
  server.use(
    http.get(`${clob}/auth/api-keys`, () =>
      HttpResponse.json({ apiKeys: ['key'] }),
    ),
    http.get(`${rest}/v1/info/auth`, () => HttpResponse.json(vector.domain)),
    http.get(`${rest}/v1/accounts/resolve`, () =>
      HttpResponse.json({ address: wallet, account_id: 7 }),
    ),
    http.post(`${rest}/v1/account/credentials/delete`, async ({ request }) => {
      expect(request.headers.get('Authorization')).toMatch(
        /^Matchbox-Session 7:/,
      );
      expect(await request.json()).toEqual({
        digest: expect.stringMatching(/^[a-f0-9]{64}$/),
      });
      revoked = true;
      return HttpResponse.json({ ok: true, wal_sequence: '10' });
    }),
    ws.link(orderWs).addEventListener('connection', ({ client }) => {
      client.addEventListener('message', (event) => {
        const frame = JSON.parse(String(event.data));
        expect(frame.authorization).toMatch(/^Matchbox-Session 7:/);
        orders.push(frame.op.type);
        if (frame.op.type === 'auth') {
          client.send(JSON.stringify({ id: frame.id, data: { status: 'ok' } }));
          return;
        }
        const coid = frame.op.args[0].c;
        feed.publish([
          {
            family: 'order',
            facts: {
              order_id: orderId,
              instrument_id: 7,
              client_order_id: coid,
              buy: true,
              price: '100',
              quantity: '1',
              tif: 'gtc',
              post_only: false,
              ro: false,
              status: 'open',
              resting_quantity: '1',
              filled_quantity: '0',
              created_timestamp: 1200,
              updated_timestamp: 1200,
            },
          },
        ]);
        client.send(
          JSON.stringify({
            id: frame.id,
            data: [{ status: 'ok', oid: orderId, coid }],
          }),
        );
      });
    }),
  );
  const client = await createSecureClient({
    environment: forkEnvironmentConfig({
      name: 'offline',
      perps: { rest, accountWs, orderWs },
      clob: { rest: clob },
    }),
    signer,
    wallet,
    credentials: {
      key: ApiKeySchema.parse('key'),
      passphrase: 'passphrase',
      secret: 'c2VjcmV0',
    },
  });
  const first = await client.openPerpsSession({
    credentials: { proxy: wallet, secret: 'old' },
  });
  const saved = JSON.parse(JSON.stringify(first.credentials));
  try {
    const { order } = await first.placeOrder({
      instrumentId: 7,
      side: OrderSide.BUY,
      timeInForce: PerpsTimeInForce.GTC,
      price: '100',
      quantity: '1',
    });
    expect(order.id).toBe(orderId);
    const iterator = first[Symbol.asyncIterator]();
    expect((await iterator.next()).value).toMatchObject({
      type: 'order',
      payload: { id: orderId },
    });
    const hash = `0x${'03'.repeat(32)}`;
    for (const [status, transition] of [
      ['pending', 'detected'],
      ['removed', 'reorg_removed'],
    ]) {
      feed.publish([
        {
          family: 'deposit',
          status,
          transition,
          hash,
          receipt_id: `1:${hash}:event_ordinal:0`,
          asset: 'pUSD',
          token: `0x${'09'.repeat(20)}`,
          amount: '0.00005',
          amount_atoms: '50',
        },
      ]);
      expect((await iterator.next()).value).toMatchObject({
        type: 'deposit',
        payload: { status, hash, amount: '0.00005' },
      });
    }
    feed.close();
    await vi.waitFor(() => expect(feed.subscriptions).toHaveLength(2), {
      timeout: 5000,
    });
    expect(orders).toEqual(['auth', 'createOrders']);
  } finally {
    await first.close();
  }
  const prompts = sign.mock.calls.length;
  const resumed = await client.openPerpsSession({ credentials: saved });
  try {
    expect(resumed.credentials).toEqual(saved);
    await client.revokePerpsCredentials({ credentials: resumed.credentials });
    expect(revoked).toBe(true);
    expect(sign).toHaveBeenCalledTimes(prompts);
  } finally {
    await resumed.close();
  }
});
