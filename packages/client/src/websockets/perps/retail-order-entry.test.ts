import { OrderSide } from '@polymarket/bindings';
import { PerpsOrderSchema, PerpsTimeInForce } from '@polymarket/bindings/perps';
import { ws } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { ServiceClient } from '../../ServiceClient';
import { RetailOrderEntry } from './retail-order-entry';

const url = 'wss://orders.example/v1/orders/ws';
const socket = ws.link(url);
const server = setupServer();
beforeAll(() => server.listen({ onUnhandledRequest: 'error' }));
afterAll(() => server.close());

it('confirms the receipt against account updates and retains the exact server ID when cancelling', async () => {
  const writeProof = vi.fn(() => 'test-proof');
  const entry = new RetailOrderEntry({
    url,
    writeProof,
    api: new ServiceClient({}),
    resolveInstrument: async () => ({ quantityDecimals: 6, priceDecimals: 2 }),
    fetchPortfolio: () => {
      throw new Error('Unexpected portfolio read');
    },
    getBuilderAttribution: () => undefined,
  });
  const oid = '18446744073709551615';
  const coid = '01'.repeat(16);
  const operations: { type: string }[] = [];
  server.use(
    socket.addEventListener('connection', ({ client }) => {
      client.addEventListener('message', (event) => {
        const frame = JSON.parse(String(event.data));
        const op = frame.op;
        operations.push(op);
        let data: unknown = { status: 'ok' };
        if (op.type === 'createOrders') {
          for (const [instrumentId, orderId] of [
            [8, oid],
            [7, '9007199254740993'],
            [7, oid],
          ] as const) {
            const payload = PerpsOrderSchema.parse({
              instrument_id: instrumentId,
              order_id: orderId,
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
              created_timestamp: 1,
              updated_timestamp: 1,
            });
            entry.publish({
              type: 'order',
              channel: 'orders',
              timestamp: 1,
              eventTimestamp: null,
              sequence: '1',
              payload,
            });
          }
          data = [{ status: 'ok', oid, coid }];
        }
        if (op.type === 'cancelOrders')
          data = [
            { status: 'ok', oid },
            { status: 'err', oid: '2', error: 'order_not_in_orderbook' },
          ];
        client.send(JSON.stringify({ id: frame.id, ts: Date.now(), data }));
      });
    }),
  );
  try {
    await entry.connect();
    const { order } = await entry.placeOrder({
      instrumentId: 7,
      clientOrderId: coid,
      side: OrderSide.BUY,
      timeInForce: PerpsTimeInForce.GTC,
      price: '100',
      quantity: '1',
    });
    expect([order.instrumentId, order.id]).toEqual([7, oid]);
    const results = await entry.cancelOrders({
      orders: [
        { instrumentId: 7, orderId: order.id },
        { instrumentId: 8, orderId: '2' },
      ],
    });
    expect(results.map((item) => item.status)).toEqual(['ok', 'err']);
    expect(operations.at(-1)).toEqual({
      type: 'cancelOrders',
      args: [
        { iid: 7, oid },
        { iid: 8, oid: '2' },
      ],
    });
    expect(writeProof.mock.calls).toEqual(
      operations.map((op) => ['POST', `/ws/${op.type}`, JSON.stringify(op)]),
    );
  } finally {
    await entry.close();
  }
});
