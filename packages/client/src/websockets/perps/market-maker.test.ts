import { ApiKeySchema, OrderSide } from '@polymarket/bindings';
import {
  PerpsAuthDomainSchema,
  PerpsTimeInForce,
} from '@polymarket/bindings/perps';
import { HttpResponse, http, ws } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest';
import { createSecureClient } from '../../clients';
import { forkEnvironmentConfig } from '../../environments';
import { TransportError, UserInputError } from '../../errors';
import { privateKey } from '../../viem';
import { RetailCredential } from './retail-credentials';
import { vector } from './retail-proof-vector.fixture';
import { mockAccountSocket } from './retail-test-fixture';

const rest = 'https://perps.example';
const accountWs = 'wss://account.example/v1/ws';
const orderWs = 'wss://orders.example/ws-mm';
const clob = 'https://clob.example';
const server = setupServer();
beforeAll(() => server.listen({ onUnhandledRequest: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

// Public gateway interoperability vector, v2/mm-sdk/tests/fixtures/ws-hello.json.
const hello = {
  account_id: 42,
  caller_delegation: {
    account_id: 42,
    expires_at_unix_ms: 1900000060000,
    nonce: 17,
    scope: 3,
    session_public_key:
      'ea4a6c63e29c520abef5507b132ec5f9954776aebebe7b92421eea691446d22c',
    wallet_signature:
      'fd0c2c2b42749d14e19c5df9027c405209cf2a38e9b0178ee939d6b01f3fb9f2296c88ffdaea8d8f28847e1f0df4480cb366a7a7c77bc871e16796ddaa10f8af01',
  },
  delegation: {
    account_id: 42,
    expires_at_unix_ms: 1900000060000,
    nonce: 19,
    scope: 1073741827,
    session_public_key:
      'ee45ecb9aca01a0abd83ef56dd985c8c874e6e7f4aebcedf20bd8d88c2a0add7',
    wallet_signature:
      'c935d45b0809da9a3e0bf2995495eef82cd839fd9e5700e6be0dc2861a355f27138ea085b0fb764fe4f5bc1888ab6014346546c9a9c66487d44afdbbfd4114b900',
  },
  features: { cancel_on_disconnect: false },
  signature:
    'b642838874c2e13742e16e4fc65921460f82b769713c85f5fa04f73af83005e6596f9327c8c86e55829a2f7219a4af89a40ada80ab43119539608d2c1c60c209',
  type: 'hello',
  version: 1,
};
const gatewayKey = hello.delegation.session_public_key;
it('reproduces the gateway hello and refuses a different gateway on resume', async () => {
  const owner = await privateKey(`0x${'0'.repeat(63)}1`).getAddress();
  const domain = PerpsAuthDomainSchema.parse({
    ...vector.domain,
    chainId: '1',
    salt: `0x${'0'.repeat(63)}7`,
  });
  const key = new RetailCredential(
    {
      accountId: 42,
      privateKey: `0x${'07'.repeat(32)}`,
      expiresAt: 1900000060000,
      nonce: '17',
      scope: 3,
      walletSignature: `0x${hello.caller_delegation.wallet_signature}`,
      marketMakerGrant: {
        gatewayPublicKey: `0x${gatewayKey}`,
        nonce: '19',
        walletSignature: `0x${hello.delegation.wallet_signature}`,
      },
    },
    domain,
    owner,
  );
  expect(
    JSON.parse(
      JSON.stringify(
        await key.marketMakerHello('01'.repeat(32), [gatewayKey], false),
      ),
    ),
  ).toEqual(hello);
  await expect(
    key.marketMakerHello('01'.repeat(32), ['ab'.repeat(32)], false),
  ).rejects.toThrow(UserInputError);
});

async function setupProvisionedClient() {
  const signer = privateKey(`0x${'41'.repeat(32)}`);
  const wallet = await signer.getAddress();
  const sign = vi.spyOn(signer, 'signTypedData');
  const feed = mockAccountSocket(server, accountWs);

  server.use(
    http.get(`${clob}/auth/api-keys`, () =>
      HttpResponse.json({ apiKeys: ['key'] }),
    ),
    http.get(`${rest}/v1/info/auth`, () => HttpResponse.json(vector.domain)),
    http.get(`${rest}/v1/accounts/resolve`, () =>
      HttpResponse.json({ address: wallet, account_id: 7 }),
    ),

    http.get(`${rest}/v1/info/instruments`, () =>
      HttpResponse.json([
        { instrument_id: 7, price_decimals: 2, quantity_decimals: 4 },
      ]),
    ),
  );
  const client = await createSecureClient({
    environment: forkEnvironmentConfig({
      name: 'offline',
      perps: { rest, accountWs, orderWs, provisioned: true },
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

  return { client, feed, sign };
}

it('opens a provisioned session, trades over the gateway, refreshes a lease and reuses both grants', async () => {
  const { client, feed, sign } = await setupProvisionedClient();
  const orderId = '18446744073709551615';
  const hellos: string[] = [];
  const leases: unknown[] = [];
  let disconnect = () => {};
  let requireResync = () => {};
  server.use(
    http.patch(`${rest}/v2/account/lease`, async ({ request }) => {
      leases.push(await request.json());
      return HttpResponse.json({ ok: true, wal_sequence: '2' });
    }),
    ws.link(orderWs).addEventListener('connection', ({ client }) => {
      disconnect = () => client.close();
      const send = (body: object) => client.send(JSON.stringify(body));
      requireResync = () =>
        send({
          type: 'session_epoch_changed',
          version: 1,
          lossy: true,
          resyncRequired: true,
        });
      send({
        type: 'hello_challenge',
        version: 1,
        challenge: (hellos.length + 1).toString().padStart(64, '0'),
        gateway_public_keys: [gatewayKey],
      });
      client.addEventListener('message', (event) => {
        const frame = JSON.parse(String(event.data));
        const { request_id } = frame;
        switch (frame.type) {
          case 'hello':
            expect(frame.delegation.session_public_key).toBe(gatewayKey);
            expect(frame.delegation.scope).toBe(1073741827);
            expect(frame.features.cancel_on_disconnect).toBe(true);
            hellos.push(String(event.data));
            send({
              type: 'session_epoch_changed',
              version: 1,
              lossy: false,
              resyncRequired: false,
            });
            send({
              type: 'hello_ack',
              account_id: 7,
              version: 1,
              features: frame.features,
            });
            break;
          case 'place': {
            if (frame.price === '99') {
              send({
                type: 'order_rejected',
                code: 'post_only_cross',
                client_order_id: frame.client_order_id,
              });
              break;
            }
            expect(frame).toMatchObject({
              market_id: 7,
              side: 'buy',
              price: '100',
              quantity: '1',
              tif: 'gtc',
              flags: 8,
            });
            const coid = frame.client_order_id;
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

            send({
              type: 'order_placed',
              request_id,
              order_id: orderId,
              market_id: 7,
              client_order_id: coid,
              wal_sequence: '1',
            });
            break;
          }
          case 'batch_place':
            expect(frame.items).toMatchObject([
              {
                market_id: 7,
                price_ticks: '12345',
                quantity_lots: '10001',
                flags: 9,
              },
            ]);
            send({
              type: 'batch_result',
              request_id,
              results: [
                {
                  index: 0,
                  terminal: { status: 'accepted', order_id: orderId },
                },
              ],
            });
            break;
          case 'updateLeverages':
            expect(frame.args).toEqual([{ iid: 7, lev: 2, cross: false }]);
            send({
              type: 'batch_result',
              request_id,
              results: [{ index: 0, status: 'accepted', outcome_code: 0 }],
            });
            break;
          case 'place_twap':
            expect(frame).toMatchObject({
              market_id: 7,
              total_lots: '10001',
              duration_ns: '300000000000',
            });
            send({
              type: 'parent_accepted',
              operation: frame.type,
              parent_id: orderId,
              market_id: 7,
              wal_sequence: '4',
              ts: 1900000000000,
            });
            break;
          case 'batch_cancel':
            expect(frame.items).toEqual([
              { market_id: 7, order_id: orderId },
              { market_id: 8, order_id: '2' },
            ]);
            send({
              type: 'batch_result',
              request_id,
              results: [
                {
                  index: 1,
                  terminal: {
                    status: 'session_rejected',
                    reject_label: 'unknown_order',
                  },
                },
                {
                  index: 0,
                  terminal: { status: 'accepted', order_id: orderId },
                },
              ],
            });
            break;
          case 'place_chase':
            expect(frame).toMatchObject({
              iid: 7,
              buy: true,
              qty: '1',
              lim: '100',
            });
            send({
              type: 'parent_accepted',
              operation: frame.type,
              parent_id: orderId,
              market_id: 7,
              wal_sequence: '2',
            });
            break;
          default:
            throw new Error(frame.type);
        }
      });
    }),
  );
  const first = await client.openPerpsSession({ cancelOnDisconnect: true });
  const saved = JSON.parse(JSON.stringify(first.credentials));
  const signed = sign.mock.calls.length;
  expect(saved.marketMakerGrant.gatewayPublicKey).toBe(`0x${gatewayKey}`);
  expect(hellos[0]).toContain(`"nonce":${saved.marketMakerGrant.nonce},`);
  expect(hellos[0]).toContain(`"nonce":${saved.nonce},`);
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

    expect(
      await first.cancelOrders({
        orders: [
          { instrumentId: 7, orderId },
          { instrumentId: 8, orderId: '2' },
        ],
      }),
    ).toMatchObject([
      { status: 'ok', orderId },
      { status: 'err', error: 'unknown_order' },
    ]);
    const orderInput = {
      instrumentId: 7,
      side: OrderSide.BUY,
      price: '123.45',
      quantity: '1.0001',
      timeInForce: PerpsTimeInForce.GTC,
      postOnly: true,
    } as const;
    await expect(
      first.placeOrder({ ...orderInput, price: '99' }),
    ).rejects.toThrow('post_only_cross');
    expect(await first.postOrders({ orders: [orderInput] })).toMatchObject([
      { status: 'ok', orderId },
    ]);
    await expect(
      first.postOrders({ orders: [{ ...orderInput, price: '1.001' }] }),
    ).rejects.toThrow(UserInputError);
    expect(
      await first.createTwap({
        instrumentId: 7,
        side: OrderSide.BUY,
        quantity: '1.0001',
        durationMs: 300000,
      }),
    ).toEqual({ twapId: orderId, timestamp: 1900000000000 });
    expect(
      await first.updateLeverage({
        instrumentId: 7,
        leverage: 2,
        crossMargin: false,
      }),
    ).toEqual({
      status: 'ok',
      instrumentId: 7,
      leverage: 2,
      crossMargin: false,
    });
    await expect(first.armAutoCancel({ ttlMs: 999 })).rejects.toThrow(
      UserInputError,
    );
    await first.armAutoCancel({ ttlMs: 5000 });
    await first.armAutoCancel({ ttlMs: 5000 });
    expect(leases).toEqual(
      Array(2).fill({ mode: 'relative', ttl_ns: '5000000000' }),
    );
    expect(
      await first.createChase({
        instrumentId: 7,
        side: OrderSide.BUY,
        quantity: '1',
        limitPrice: '100',
      }),
    ).toEqual({ chaseId: orderId });
    disconnect();
    await vi.waitFor(() => expect(hellos).toHaveLength(2), { timeout: 5000 });
    expect(feed.subscriptions).toHaveLength(1);
  } finally {
    await first.close();
  }
  const second = await client.openPerpsSession({
    credentials: saved,
    cancelOnDisconnect: true,
  });
  try {
    expect(hellos).toHaveLength(3);
    expect(
      new Set(hellos.map((value) => JSON.parse(value).signature)).size,
    ).toBe(3);
    expect(sign).toHaveBeenCalledTimes(signed);
    expect(second.credentials).toEqual(saved);
    const next = second[Symbol.asyncIterator]().next();
    requireResync();
    await expect(next).rejects.toThrow('requires account reconciliation');
    expect(second.closed).toBe(true);
  } finally {
    await second.close();
  }
}, 15000);

it('preserves accepted, uncertain and refused items in request order across gateway batches', async () => {
  const { client } = await setupProvisionedClient();
  const orderId = '18446744073709551615';
  const clientOrderId = 'ab'.repeat(16);
  const uncertain = { index: 1, error: 'outcome_unknown', retryable: false };
  const unsent = { index: 2, error: 'not_sent', retryable: false };
  const accepted = {
    index: 0,
    terminal: { status: 'accepted', order_id: orderId },
  };
  const cancellations: unknown[] = [];
  server.use(
    ws.link(orderWs).addEventListener('connection', ({ client }) => {
      const send = (message: object) => client.send(JSON.stringify(message));
      send({
        type: 'hello_challenge',
        version: 1,
        challenge: '01'.repeat(32),
        gateway_public_keys: [gatewayKey],
      });
      client.addEventListener('message', (event) => {
        const { type, request_id, items, args, features } = JSON.parse(
          String(event.data),
        );
        const reply = (results: object[]) =>
          send({ type: 'batch_result', request_id, results });
        switch (type) {
          case 'hello':
            send({ type: 'hello_ack', version: 1, account_id: 7, features });
            break;
          case 'batch_place':
            reply([unsent, accepted, uncertain]);
            break;
          case 'batch_cancel':
            cancellations.push(items);
            if (items.length === 1)
              reply([
                { index: 0, terminal: { status: 'accepted', order_id: '3' } },
              ]);
            else
              reply([
                uncertain,
                {
                  index: 2,
                  terminal: {
                    status: 'session_rejected',
                    reject_label: 'order_in_flight',
                  },
                },
                accepted,
                { index: 3, error: 'not_sent' },
              ]);
            break;
          case 'updateLeverages':
            reply(
              args.length === 1
                ? [{ ...uncertain, index: 0 }]
                : [unsent, uncertain, { index: 0, status: 'accepted' }],
            );
            break;
          default:
            throw new Error(type);
        }
      });
    }),
  );
  const session = await client.openPerpsSession();
  try {
    const input = {
      instrumentId: 7,
      side: OrderSide.BUY,
      price: '123.45',
      quantity: '1',
      timeInForce: PerpsTimeInForce.GTC,
    } as const;
    expect(
      await session.postOrders({
        orders: [input, { ...input, clientOrderId }, input],
      }),
    ).toEqual([
      { status: 'ok', orderId },
      { status: 'unknown', clientOrderId },
      { status: 'err', error: 'not_sent' },
    ]);
    expect(
      await session.cancelOrders({
        orders: [orderId, '2', '3', '4'].map((orderId) => ({
          instrumentId: 7,
          orderId,
        })),
      }),
    ).toEqual([
      { status: 'ok', orderId },
      { status: 'unknown', orderId: '2' },
      { status: 'ok', orderId: '3' },
      { status: 'err', orderId: '4', error: 'not_sent' },
    ]);
    expect(cancellations).toHaveLength(2);
    expect(cancellations[1]).toEqual([{ market_id: 7, order_id: '3' }]);
    const update = { instrumentId: 7, leverage: 2, crossMargin: false };
    expect(
      await session.updateLeverages({
        updates: [
          update,
          { ...update, instrumentId: 8 },
          { ...update, instrumentId: 9 },
        ],
      }),
    ).toEqual([
      { status: 'ok', ...update },
      { status: 'unknown', instrumentId: 8 },
      { status: 'err', instrumentId: 9, error: 'not_sent' },
    ]);
    await expect(session.updateLeverage(update)).rejects.toThrow(
      TransportError,
    );
  } finally {
    await session.close();
  }
});
