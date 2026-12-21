import {
  OrderSide,
  toDecimalString,
  toEpochMilliseconds,
  toPaginationCursor,
} from '@polymarket/bindings';
import {
  type PerpsBuilderApproval,
  PerpsPnlInterval,
  PerpsSortDirection,
  PerpsTimeInForce,
} from '@polymarket/bindings/perps';
import { expectEvmAddress } from '@polymarket/types';
import { HttpResponse, http, ws } from 'msw';
import { setupServer } from 'msw/node';
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';
import { production } from '../../environments';
import {
  AutoCancelDailyLimitError,
  RequestRejectedError,
  TimeoutError,
  TransportError,
  UnexpectedResponseError,
  UserInputError,
} from '../../errors';
import { waitForNextEvent } from '../testing';
import { credential, mockAccountSocket, owner } from './retail-test-fixture';
import {
  type PerpsOrderRequest,
  PerpsSession,
  type PerpsSessionOptions,
} from './session';

const orderWs = 'wss://orders.example/v1/orders/ws';
const perps = ws.link(orderWs);
const server = setupServer();

/**
 * Bounds `for await` pagination loops so a pager that never reports the end of
 * the collection fails the surrounding assertion instead of spinning forever.
 */
const MAX_EXPECTED_PAGES = 3;

let account: ReturnType<typeof mockAccountSocket>;
describe('PerpsSession', () => {
  beforeEach(() => {
    account = mockAccountSocket(server);
  });
  beforeAll(() => {
    server.listen({ onUnhandledRequest: 'bypass' });
  });

  afterEach(() => {
    server.resetHandlers();
    vi.useRealTimers();
  });

  afterAll(() => {
    server.close();
  });

  it.each([
    1008, 1011,
  ])('does not submit placements after account close %i', async (code) => {
    const frames = mockOrderPlacementSession({ status: 'open' });
    const session = createSession();
    await session.connect();
    try {
      const events = session[Symbol.asyncIterator]();
      account.close(code);
      if (code === 1008) {
        await expect(events.next()).rejects.toThrow(TransportError);
        expect(session.closed).toBe(true);
      } else {
        expect((await events.next()).value).toMatchObject({
          type: 'resync',
          reason: 'reconnect',
        });
        expect(session.closed).toBe(false);
      }
      const order = {
        instrumentId: 1,
        side: OrderSide.BUY,
        timeInForce: PerpsTimeInForce.GTC,
        price: '100',
        quantity: '1',
      } as const;
      await expect(session.placeOrder(order)).rejects.toThrow(TransportError);
      await expect(
        session.placeOrder({ ...order, stopLoss: { triggerPrice: '90' } }),
      ).rejects.toThrow(TransportError);
      expect(frames).toHaveLength(1);
      if (code !== 1008) {
        await vi.waitFor(() => expect(account.subscriptions).toHaveLength(2));
        await session.connect();
        await expect(session.placeOrder(order)).resolves.toMatchObject({
          order: { id: '123' },
        });
      }
    } finally {
      await session.close();
    }
  });

  it('retains a fixed stop when the take-profit is refused', async () => {
    server.use(mockPortfolioPosition({ size: '1' }));
    mockCommandSession((frame) =>
      frame.op?.type === 'createOrders'
        ? [
            { status: 'err', error: 'invalid_price' },
            { status: 'ok', oid: '125' },
          ]
        : responseForFrame(frame),
    );
    const session = createSession();
    await session.connect();
    try {
      await expect(
        session.placePositionTpSl({
          instrumentId: 1,
          takeProfit: { triggerPrice: '120' },
          stopLoss: { triggerPrice: '90' },
        }),
      ).rejects.toMatchObject({
        name: 'PerpsPartialProtectionError',
        accepted: { stopLoss: { orderId: '125' } },
        rejectedLeg: 'takeProfit',
        reason: 'invalid_price',
      });
    } finally {
      await session.close();
    }
  });

  describe('builder consent', () => {
    const builderAddress = '0xabababababababababababababababababababab';
    const terms = { builderAddress, feeRate: '0.0003' };
    let builderMaxFeeRate = '0.0005';
    let approvedMaxFeeRate: string | undefined = '0.0003';
    let rejectCapRead = false;
    beforeEach(() => {
      builderMaxFeeRate = '0.0005';
      approvedMaxFeeRate = '0.0003';
      rejectCapRead = false;
      server.use(
        http.get(`${production.perps.rest}/v1/info/builder`, () =>
          rejectCapRead
            ? HttpResponse.json({ error: 'unavailable' }, { status: 400 })
            : HttpResponse.json({
                address: builderAddress,
                registered: true,
                enabled: true,
                admission_enabled: true,
                max_fee_rate: builderMaxFeeRate,
              }),
        ),
        http.get(`${production.perps.rest}/v1/account/builder-approvals`, () =>
          HttpResponse.json({
            data:
              approvedMaxFeeRate === undefined
                ? []
                : [
                    {
                      trader: owner,
                      builder: builderAddress,
                      max_fee_rate: approvedMaxFeeRate,
                      approval_version: 1,
                      timestamp: 1_767_225_600_000,
                      sequence: '1',
                    },
                  ],
          }),
        ),
      );
    });

    it.each([
      undefined,
      {},
    ])('rejects a missing maximum before owner approval (%s)', async (request) => {
      const approveBuilderFee = vi.fn(async () =>
        builderApproval(builderAddress, builderMaxFeeRate, 1),
      );
      const session = createSession({
        builderAttribution: builderAddress,
        approveBuilderFee,
      });
      // @ts-expect-error Exercise untyped callers omitting the required maximum.
      await expect(session.approveBuilderFee(request)).rejects.toBeInstanceOf(
        UserInputError,
      );
      expect(approveBuilderFee).not.toHaveBeenCalled();
      await session.close();
    });

    it('uses the selected builder and the explicitly approved maximum', async () => {
      const approveBuilderFee = vi.fn(async () =>
        builderApproval(builderAddress, '0.0003', 1),
      );
      const session = createSession({
        builderAttribution: builderAddress,
        approveBuilderFee,
      });
      await session.approveBuilderFee({ maxFeeRate: '0.0003' });
      expect(approveBuilderFee).toHaveBeenCalledWith(session, {
        builderAddress,
        maxFeeRate: '0.0003',
      });
      expect(session.builderAttribution?.feeRate).toBe('0.0003');
      await session.close();
    });

    it('rejects an inactive builder at setup', async () => {
      server.use(
        http.get(`${production.perps.rest}/v1/info/builder`, () =>
          HttpResponse.json({
            address: builderAddress,
            registered: true,
            enabled: false,
            admission_enabled: true,
            max_fee_rate: builderMaxFeeRate,
          }),
        ),
      );
      const session = createSession({ builderAttribution: builderAddress });
      await expect(session.connect()).rejects.toThrow(
        'Builder attribution is not active for this builder address.',
      );
      await session.close();
    });

    it.each([
      'missing',
      'revoked',
      'zero builder cap',
    ] as const)('omits attribution with %s until approval enables it', async (state) => {
      approvedMaxFeeRate =
        state === 'missing' ? undefined : state === 'revoked' ? '0' : '0.0003';
      if (state === 'zero builder cap') builderMaxFeeRate = '0';
      const frames = mockCommandSession(responseForFrame);
      const approveBuilderFee = vi.fn(async () =>
        builderApproval(builderAddress, '0.0003', 1),
      );
      const session = createSession({
        builderAttribution: builderAddress,
        approveBuilderFee,
      });
      const orders: PerpsOrderRequest[] = [
        {
          instrumentId: 1,
          side: OrderSide.BUY,
          quantity: '1',
          timeInForce: PerpsTimeInForce.IOC,
        },
      ];
      await session.connect();
      await session.postOrders({ orders });
      expect(frames.at(-1)).not.toHaveProperty('op.args.0.builder');

      builderMaxFeeRate = '0.0002';
      await session.approveBuilderFee({ maxFeeRate: '0.0003' });
      expect(approveBuilderFee).toHaveBeenCalledWith(session, {
        builderAddress,
        maxFeeRate: '0.0003',
      });
      await session.postOrders({ orders });
      expect(frames.at(-1)).toMatchObject({
        op: {
          args: [{ builder: { address: builderAddress, fee_rate: '0.0002' } }],
        },
      });
      await session.close();
    });

    it.each([
      ['0.0005', '0.0003'],
      ['0.0002', '0.0002'],
    ])('restores the lower saved cap when the builder cap is %s', async (cap, expected) => {
      builderMaxFeeRate = cap;
      mockCommandSession(responseForFrame);
      const session = createSession({ builderAttribution: builderAddress });
      await session.connect();
      expect(session.builderAttribution?.feeRate).toBe(expected);
      await session.close();
    });

    it('submits saved terms directly after approval and forwards later server rejections', async () => {
      let approved = false;
      const frames = mockCommandSession((frame) =>
        frame.op?.type === 'createOrders' && !approved
          ? [
              {
                status: 'err',
                error: 'builder_approval_required',
                coid: clientOrderIdFromFrame(frame),
              },
            ]
          : responseForFrame(frame),
      );
      const session = createSession({
        builderAttribution: builderAddress,
        approveBuilderFee: async () => {
          approved = true;
          return builderApproval(builderAddress, '0.0003', 1);
        },
      });
      await session.connect();
      const order = {
        clientOrderId: '01'.repeat(16),
        instrumentId: 1,
        side: OrderSide.BUY,
        quantity: '1',
        timeInForce: PerpsTimeInForce.IOC,
      } as const;
      await expect(
        session.postOrders({ orders: [order] }),
      ).resolves.toMatchObject([
        { status: 'err', error: 'builder_approval_required' },
      ]);
      await session.approveBuilderFee({ maxFeeRate: '0.0003' });
      // Any fee/status lookup on the order path would now fail.
      rejectCapRead = true;
      server.use(
        http.get(`${production.perps.rest}/v1/account/builder-approvals`, () =>
          HttpResponse.error(),
        ),
      );
      await session.postOrders({ orders: [order] });
      expect(frames.at(-1)).toMatchObject({
        op: {
          args: [{ builder: { address: builderAddress, fee_rate: '0.0003' } }],
        },
      });
      approved = false;
      await expect(
        session.postOrders({ orders: [order] }),
      ).resolves.toMatchObject([
        { status: 'err', error: 'builder_approval_required' },
      ]);
      await session.close();
    });

    it('refreshes the cap after approval and replaces the effective session rate', async () => {
      const approveBuilderFee = vi.fn(async () =>
        builderApproval(builderAddress, '0.0003', 1),
      );
      const session = createSession({
        approveBuilderFee,
      });
      builderMaxFeeRate = '0.0002';
      await session.approveBuilderFee({ builderAddress, maxFeeRate: '0.0003' });
      expect(session.builderAttribution?.feeRate).toBe('0.0002');
      builderMaxFeeRate = '0';
      await session.approveBuilderFee({ builderAddress, maxFeeRate: '0.0003' });
      expect(session.builderAttribution).toBeUndefined();
      builderMaxFeeRate = '0.0005';
      await session.approveBuilderFee({ builderAddress, maxFeeRate: '0.0003' });
      expect(session.builderAttribution?.feeRate).toBe('0.0003');
      rejectCapRead = true;
      await expect(
        session.approveBuilderFee({ builderAddress, maxFeeRate: '0.0003' }),
      ).rejects.toBeInstanceOf(RequestRejectedError);
      expect(session.builderAttribution?.feeRate).toBe('0.0003');
      expect(approveBuilderFee).toHaveBeenCalledTimes(4);
      await session.close();
    });

    it('serializes approval and revocation and adopts only confirmed terms', async () => {
      let confirmApproval!: (approval: PerpsBuilderApproval) => void;
      const approval = new Promise<PerpsBuilderApproval>((resolve) => {
        confirmApproval = resolve;
      });
      const approveBuilderFee = vi
        .fn()
        .mockReturnValueOnce(approval)
        .mockResolvedValueOnce(builderApproval(builderAddress, '0', 2));
      const session = createSession({ approveBuilderFee });
      const approving = session.approveBuilderFee({
        builderAddress,
        maxFeeRate: '0.0003',
      });
      const revoking = session.revokeBuilderFee();
      await vi.waitFor(() =>
        expect(approveBuilderFee).toHaveBeenCalledTimes(1),
      );
      expect(session.builderAttribution).toBeUndefined();
      confirmApproval(builderApproval(builderAddress, '0.0003', 1));
      await approving;
      await revoking;
      expect(approveBuilderFee).toHaveBeenLastCalledWith(session, {
        builderAddress,
        maxFeeRate: '0',
      });
      expect(session.builderAttribution).toBeUndefined();
      await session.close();
    });

    it('preserves active terms after rejected changes and recovers the consent queue', async () => {
      const rejected = new RequestRejectedError('rejected', { status: 400 });
      const approveBuilderFee = vi
        .fn()
        .mockRejectedValueOnce(rejected)
        .mockRejectedValueOnce(rejected)
        .mockResolvedValueOnce(builderApproval(builderAddress, '0.0004', 2));
      const session = createSession({
        approveBuilderFee,
        builderAttribution: terms,
      });
      await expect(
        session.approveBuilderFee({ builderAddress, maxFeeRate: '0.0004' }),
      ).rejects.toBe(rejected);
      await expect(session.revokeBuilderFee()).rejects.toBe(rejected);
      expect(session.builderAttribution).toEqual(terms);
      await session.approveBuilderFee({ builderAddress, maxFeeRate: '0.0004' });
      expect(session.builderAttribution?.feeRate).toBe('0.0004');
      await session.close();
    });

    it('keeps the selected builder when revoking a different builder', async () => {
      rejectCapRead = true;
      const otherBuilder = '0x3333333333333333333333333333333333333333';
      const session = createSession({
        builderAttribution: terms,
        approveBuilderFee: async () => builderApproval(otherBuilder, '0', 2),
      });
      await session.revokeBuilderFee(otherBuilder);
      expect(session.builderAttribution).toEqual(terms);
      await session.close();
    });
  });

  describe('commands', () => {
    let frames: unknown[];

    beforeEach(() => {
      frames = mockCommandSession();
    });

    it('places signed orders over the session socket', async () => {
      const session = createSession();
      await session.connect();

      const [ack] = await session.postOrders({
        orders: [
          {
            clientOrderId: '0123456789abcdef0123456789abcdef',
            instrumentId: 1,
            postOnly: false,
            price: '100.00',
            quantity: '1.5',
            side: OrderSide.BUY,
            timeInForce: PerpsTimeInForce.GTC,
          },
        ],
      });

      expect(ack).toMatchObject({
        clientOrderId: '0123456789abcdef0123456789abcdef',
        orderId: '123',
        status: 'ok',
      });
      expect(frames[1]).toMatchObject({
        id: 2,
        op: {
          args: [
            {
              buy: true,
              c: '0123456789abcdef0123456789abcdef',
              iid: 1,
              p: '100.00',
              po: false,
              qty: '1.5',
              tif: 'gtc',
            },
          ],
          type: 'createOrders',
        },
        req: 'post',
        authorization: expect.stringMatching(/^Matchbox-Session /),
        ts: expect.any(Number),
      });

      await session.close();
    });

    it.each([
      'open',
      'insufficient_margin_at_fill',
    ])('waits for the matching %s private order update', async (status) => {
      const frames = mockOrderPlacementSession({ status });
      const session = createSession();
      await session.connect();

      const nextEvent = waitForNextEvent(session);
      await expect(
        session.placeOrder({
          clientOrderId: '0123456789abcdef0123456789abcdef',
          instrumentId: 1,
          postOnly: false,
          price: '100.00',
          quantity: '1.5',
          side: OrderSide.BUY,
          timeInForce: PerpsTimeInForce.GTC,
        }),
      ).resolves.toMatchObject({
        order: {
          clientOrderId: '0123456789abcdef0123456789abcdef',
          id: '123',
          restingQuantity: '1.5',
          status,
        },
      });
      expect(frames[1]).toMatchObject({
        op: { type: 'createOrders' },
        req: 'post',
      });
      await expect(nextEvent).resolves.toMatchObject({
        done: false,
        value: {
          payload: {
            id: '123',
            status,
          },
          type: 'order',
        },
      });

      await session.close();
    });

    it('rejects an expiry on a trigger before sending any order', async () => {
      const session = createSession();
      await session.connect();
      try {
        await expect(
          session.placeOrder({
            instrumentId: 1,
            side: OrderSide.BUY,
            price: '100',
            quantity: '1',
            timeInForce: PerpsTimeInForce.GTD,
            gtdExpiry: Date.now() + 60_000,
            stopLoss: {
              triggerPrice: '90',
              gtdExpiry: Date.now() + 60_000,
            } as never,
          }),
        ).rejects.toBeInstanceOf(UserInputError);
        expect(frames).toHaveLength(1);
      } finally {
        await session.close();
      }
    });

    it.each([
      false,
      true,
    ])('places GTD with separate command deadline and optional exits (%s)', async (withExits) => {
      const frames = mockOrderPlacementSession({
        status: 'open',
        timeInForce: PerpsTimeInForce.GTD,
        updateBeforeAck: true,
      });
      const session = createSession();
      await session.connect();
      try {
        const gtdExpiry = Date.now() + 60_000;
        const expiresAt = Date.now() + 5_000;
        const request = {
          instrumentId: 1,
          side: OrderSide.BUY,
          price: '100.00',
          quantity: '1.5',
          timeInForce: PerpsTimeInForce.GTD,
          gtdExpiry,
        } as const;
        const placement = withExits
          ? await session.placeOrder({
              ...request,
              expiresAt,
              stopLoss: { triggerPrice: '90' },
            })
          : await session.placeOrder({ ...request, expiresAt });
        expect(placement.order.timeInForce).toBe(PerpsTimeInForce.GTD);
        expect(frames[1]).toMatchObject({
          exp: expiresAt,
          op: {
            args: withExits
              ? [
                  { tif: 'gtd', gtd_expiry: gtdExpiry },
                  { tr: { trp: '90' }, ro: true },
                ]
              : [{ tif: 'gtd', gtd_expiry: gtdExpiry }],
          },
        });
        if (withExits) {
          expect(frames[1]).not.toMatchObject({
            op: {
              args: [expect.anything(), { gtd_expiry: expect.anything() }],
            },
          });
          expect(frames[1]).not.toMatchObject({
            op: { args: [expect.anything(), { tif: expect.anything() }] },
          });
        }
      } finally {
        await session.close();
      }
    });

    it.each([
      'open',
      'instrument_settled',
    ])('uses a matching %s private order update received before the acknowledgement', async (status) => {
      const frames = mockOrderPlacementSession({
        status,
        updateBeforeAck: true,
      });
      const session = createSession();
      await session.connect();

      try {
        await expect(
          session.placeOrder({
            instrumentId: 1,
            postOnly: false,
            price: '100.00',
            quantity: '1.5',
            side: OrderSide.BUY,
            timeInForce: PerpsTimeInForce.GTC,
          }),
        ).resolves.toMatchObject({
          order: {
            clientOrderId: expect.stringMatching(/^[0-9a-f]{32}$/),
            id: '123',
            restingQuantity: '1.5',
            status,
          },
        });
        expect(frames[1]).toMatchObject({
          op: {
            args: [{ c: expect.stringMatching(/^[0-9a-f]{32}$/) }],
          },
        });
      } finally {
        await session.close();
      }
    });

    it('times out waiting for an order update after the acknowledgement', async () => {
      const session = createSession();
      await session.connect();
      vi.useFakeTimers();

      try {
        const placement = session.placeOrder({
          instrumentId: 1,
          postOnly: false,
          price: '100.00',
          quantity: '1.5',
          side: OrderSide.BUY,
          timeInForce: PerpsTimeInForce.GTC,
        });
        const rejection =
          expect(placement).rejects.toBeInstanceOf(TimeoutError);

        await vi.advanceTimersByTimeAsync(2000);

        await rejection;
      } finally {
        await session.close();
      }
    });

    it('uses the command timeout while waiting for the acknowledgement', async () => {
      server.resetHandlers();
      account = mockAccountSocket(server);
      mockCommandSession((frame) =>
        frame.op?.type === 'createOrders'
          ? NO_RESPONSE
          : responseForFrame(frame),
      );
      const session = createSession();
      await session.connect();
      vi.useFakeTimers();

      try {
        const placement = session.placeOrder({
          instrumentId: 1,
          postOnly: false,
          price: '100.00',
          quantity: '1.5',
          side: OrderSide.BUY,
          timeInForce: PerpsTimeInForce.GTC,
        });
        const rejection = expect(placement).rejects.toMatchObject({
          message: 'Perps order receipt timed out.',
          name: TransportError.name,
        });

        await vi.advanceTimersByTimeAsync(30_000);

        await rejection;
      } finally {
        await session.close();
      }
    });

    it('returns terminal placement updates after the ack', async () => {
      mockOrderPlacementSession({
        status: 'post_only_rejected',
      });
      const session = createSession();
      await session.connect();

      try {
        await expect(
          session.placeOrder({
            clientOrderId: '0123456789abcdef0123456789abcdef',
            instrumentId: 1,
            postOnly: true,
            price: '100.00',
            quantity: '1.5',
            side: OrderSide.BUY,
            timeInForce: PerpsTimeInForce.GTC,
          }),
        ).resolves.toMatchObject({
          order: {
            clientOrderId: '0123456789abcdef0123456789abcdef',
            id: '123',
            status: 'post_only_rejected',
          },
        });
      } finally {
        await session.close();
      }
    });

    it('throws when place order receives a rejected order acknowledgement', async () => {
      mockCommandSession((frame) => {
        if (frame.op?.type === 'createOrders') {
          return [
            {
              error: 'insufficient margin',
              status: 'err',
            },
          ];
        }

        return responseForFrame(frame);
      });
      const session = createSession();
      await session.connect();

      try {
        await expect(
          session.placeOrder({
            instrumentId: 1,
            price: '100',
            quantity: '1',
            side: OrderSide.BUY,
            timeInForce: PerpsTimeInForce.IOC,
          }),
        ).rejects.toBeInstanceOf(RequestRejectedError);
      } finally {
        await session.close();
      }
    });

    it('returns rejected post order acknowledgements', async () => {
      mockCommandSession((frame) => {
        if (frame.op?.type === 'createOrders') {
          return [
            {
              coid: '0123456789abcdef0123456789abcdef',
              error: 'order would cross post-only book',
              status: 'err',
            },
          ];
        }

        return responseForFrame(frame);
      });
      const session = createSession();
      await session.connect();

      try {
        await expect(
          session.postOrders({
            orders: [
              {
                clientOrderId: '0123456789abcdef0123456789abcdef',
                instrumentId: 1,
                price: '100',
                quantity: '1',
                side: OrderSide.BUY,
                timeInForce: PerpsTimeInForce.IOC,
              },
            ],
          }),
        ).resolves.toEqual([
          {
            clientOrderId: '0123456789abcdef0123456789abcdef',
            status: 'err',
            error: 'order would cross post-only book',
          },
        ]);
      } finally {
        await session.close();
      }
    });

    it('rejects request-level order errors', async () => {
      mockCommandSession((frame) => {
        if (frame.op?.type === 'createOrders') {
          return {
            error: 'price exceeds allowed precision',
            status: 'err',
          };
        }

        return responseForFrame(frame);
      });
      const session = createSession();
      await session.connect();

      try {
        await expect(
          session.placeOrder({
            instrumentId: 1,
            price: '100.123',
            quantity: '1',
            side: OrderSide.BUY,
            timeInForce: PerpsTimeInForce.GTC,
          }),
        ).rejects.toThrow(RequestRejectedError);
      } finally {
        await session.close();
      }
    });

    it('returns mixed batch order acknowledgements', async () => {
      mockCommandSession((frame) => {
        if (frame.op?.type === 'createOrders') {
          return [
            {
              oid: '123',
              status: 'ok',
            },
            {
              error: 'insufficient margin',
              status: 'err',
            },
          ];
        }

        return responseForFrame(frame);
      });
      const session = createSession();
      await session.connect();

      try {
        await expect(
          session.postOrders({
            orders: [
              {
                instrumentId: 1,
                price: '100',
                quantity: '1',
                side: OrderSide.BUY,
                timeInForce: PerpsTimeInForce.IOC,
              },
              {
                instrumentId: 1,
                price: '101',
                quantity: '2',
                side: OrderSide.SELL,
                timeInForce: PerpsTimeInForce.IOC,
              },
            ],
          }),
        ).resolves.toEqual([
          {
            orderId: '123',
            status: 'ok',
          },
          {
            error: 'insufficient margin',
            status: 'err',
          },
        ]);
        expect(frames[1]).toMatchObject({
          op: {
            args: [{ buy: true }, { buy: false }],
            type: 'createOrders',
          },
        });
      } finally {
        await session.close();
      }
    });

    it('places an order with take-profit and stop-loss triggers', async () => {
      const frames = mockOrderPlacementSession({
        status: 'open',
        updateBeforeAck: true,
      });
      const session = createSession();
      await session.connect();

      await expect(
        session.placeOrder({
          instrumentId: 1,
          price: '100.00',
          quantity: '1.5',
          side: OrderSide.BUY,
          timeInForce: PerpsTimeInForce.GTC,
          stopLoss: {
            limitPrice: '89.50',
            triggerPrice: '90.00',
          },
          takeProfit: {
            triggerPrice: '120.00',
          },
        }),
      ).resolves.toEqual({
        order: expect.objectContaining({
          id: '123',
          restingQuantity: '1.5',
          status: 'open',
        }),
        tpSl: {
          takeProfit: { orderId: '124' },
          stopLoss: { orderId: '125' },
        },
      });

      expect(frames[1]).toMatchObject({
        id: 2,
        op: {
          args: [
            {
              buy: true,
              c: expect.stringMatching(/^[0-9a-f]{32}$/),
              iid: 1,
              p: '100.00',
              po: false,
              qty: '1.5',
              tif: 'gtc',
            },
            {
              buy: false,
              iid: 1,
              po: false,
              qty: '1.5',
              ro: true,
              tr: { market: true, tpsl: 'tp', trp: '120.00' },
            },
            {
              buy: false,
              iid: 1,
              p: '89.50',
              po: false,
              qty: '1.5',
              ro: true,
              tr: { tpsl: 'sl', trp: '90.00' },
            },
          ],
          grp: 'order',
          type: 'createOrders',
        },
        req: 'post',
      });

      await session.close();
    });

    it('validates attached stops before posting the parent order', async () => {
      const frames = mockOrderPlacementSession({
        status: 'open',
        updateBeforeAck: true,
      });
      const session = createSession();
      await session.connect();
      try {
        const before = frames.length;
        await expect(
          // @ts-expect-error Persisted JavaScript input can still contain a trailing stop.
          session.placeOrder({
            instrumentId: 1,
            price: '100',
            quantity: '1',
            side: OrderSide.BUY,
            timeInForce: PerpsTimeInForce.GTC,
            stopLoss: { trailingBps: 200 },
          }),
        ).rejects.toBeInstanceOf(UserInputError);
        expect(frames).toHaveLength(before);
      } finally {
        await session.close();
      }
    });

    it('places full-position take-profit and stop-loss triggers', async () => {
      server.use(mockPortfolioPosition({ size: '1.5' }));
      const session = createSession();
      await session.connect();

      await expect(
        session.placePositionTpSl({
          instrumentId: 1,
          stopLoss: { triggerPrice: '90.00' },
          takeProfit: { triggerPrice: '120.00' },
        }),
      ).resolves.toEqual({
        tpSl: {
          takeProfit: { orderId: '123' },
          stopLoss: { orderId: '124' },
        },
      });

      expect(frames[1]).toMatchObject({
        op: {
          args: [
            {
              buy: false,
              iid: 1,
              po: false,
              qty: '0',
              ro: true,
              tr: { market: true, tpsl: 'tp', trp: '120.00' },
            },
            {
              buy: false,
              iid: 1,
              po: false,
              qty: '0',
              ro: true,
              tr: { market: true, tpsl: 'sl', trp: '90.00' },
            },
          ],
          grp: 'position',
          type: 'createOrders',
        },
        req: 'post',
      });

      await session.close();
    });

    it('infers short position TP/SL exit side', async () => {
      server.use(mockPortfolioPosition({ size: '-1.5' }));
      const session = createSession();
      await session.connect();

      await expect(
        session.placePositionTpSl({
          instrumentId: 1,
          stopLoss: { triggerPrice: '110.00' },
        }),
      ).resolves.toEqual({
        tpSl: {
          stopLoss: { orderId: '123' },
        },
      });

      expect(frames[1]).toMatchObject({
        op: {
          args: [
            {
              buy: true,
              iid: 1,
              qty: '0',
              ro: true,
              tr: { market: true, tpsl: 'sl', trp: '110.00' },
            },
          ],
          grp: 'position',
          type: 'createOrders',
        },
      });

      await session.close();
    });

    it('updates leverage over the session socket', async () => {
      const session = createSession();
      await session.connect();

      await expect(
        session.updateLeverage({
          crossMargin: false,
          instrumentId: 1,
          leverage: 5,
        }),
      ).resolves.toEqual({
        crossMargin: false,
        instrumentId: 1,
        leverage: 5,
        status: 'ok',
      });
      expect(frames[1]).toMatchObject({
        id: 2,
        op: {
          args: {
            cross: false,
            iid: 1,
            lev: 5,
          },
          type: 'updateLeverage',
        },
        req: 'post',
        authorization: expect.stringMatching(/^Matchbox-Session /),
        ts: expect.any(Number),
      });

      await session.close();
    });

    it('throws when leverage update is rejected', async () => {
      mockCommandSession((frame) => {
        if (frame.op?.type === 'updateLeverage') {
          return { status: 'err', error: 'invalid leverage' };
        }

        return responseForFrame(frame);
      });
      const session = createSession();
      await session.connect();

      try {
        await expect(
          session.updateLeverage({
            crossMargin: false,
            instrumentId: 1,
            leverage: 5,
          }),
        ).rejects.toBeInstanceOf(RequestRejectedError);
      } finally {
        await session.close();
      }
    });

    it('updates leverage for an ordered batch over the session socket', async () => {
      const session = createSession();
      await session.connect();

      await expect(
        session.updateLeverages({
          updates: [
            { crossMargin: false, instrumentId: 1, leverage: 5 },
            { crossMargin: true, instrumentId: 2, leverage: 10 },
          ],
        }),
      ).resolves.toEqual([
        {
          crossMargin: false,
          instrumentId: 1,
          leverage: 5,
          status: 'ok',
        },
        {
          crossMargin: true,
          instrumentId: 2,
          leverage: 10,
          status: 'ok',
        },
      ]);
      expect(frames[1]).toMatchObject({
        id: 2,
        op: {
          args: [
            { cross: false, iid: 1, lev: 5 },
            { cross: true, iid: 2, lev: 10 },
          ],
          type: 'updateLeverages',
        },
        req: 'post',
        authorization: expect.stringMatching(/^Matchbox-Session /),
        ts: expect.any(Number),
      });

      await session.close();
    });

    it('keeps an empty per-item leverage error in the ordered results', async () => {
      mockCommandSession((frame) => {
        if (frame.op?.type === 'updateLeverages') {
          return [
            {
              status: 'ok',
              instrument_id: 1,
              leverage: 5,
              cross: false,
            },
            {
              status: 'err',
              instrument_id: 2,
              error: '',
            },
            {
              status: 'ok',
              instrument_id: 3,
              leverage: 10,
              cross: true,
            },
          ];
        }

        return responseForFrame(frame);
      });
      const session = createSession();
      await session.connect();

      try {
        await expect(
          session.updateLeverages({
            updates: [
              { crossMargin: false, instrumentId: 1, leverage: 5 },
              { crossMargin: false, instrumentId: 2, leverage: 5 },
              { crossMargin: true, instrumentId: 3, leverage: 10 },
            ],
          }),
        ).resolves.toEqual([
          {
            status: 'ok',
            instrumentId: 1,
            leverage: 5,
            crossMargin: false,
          },
          { status: 'err', instrumentId: 2, error: '' },
          {
            status: 'ok',
            instrumentId: 3,
            leverage: 10,
            crossMargin: true,
          },
        ]);
      } finally {
        await session.close();
      }
    });

    it('throws when the complete leverage batch is rejected', async () => {
      mockCommandSession((frame) =>
        frame.op?.type === 'updateLeverages'
          ? [{ status: 'err', error: 'action_rate_limited' }]
          : responseForFrame(frame),
      );
      const session = createSession();
      await session.connect();

      try {
        await expect(
          session.updateLeverages({
            updates: [{ crossMargin: false, instrumentId: 1, leverage: 5 }],
          }),
        ).rejects.toBeInstanceOf(RequestRejectedError);
      } finally {
        await session.close();
      }
    });

    it.each([
      [],
      [{ status: 'ok', instrument_id: 1, leverage: 5, cross: false }],
      [
        { status: 'err', instrument_id: 2, error: 'invalid_leverage' },
        { status: 'ok', instrument_id: 1, leverage: 5, cross: false },
      ],
    ])('rejects a leverage batch with missing or misordered results: %j', async (...entries) => {
      frames = mockCommandSession((frame) =>
        frame.op?.type === 'updateLeverages'
          ? entries
          : responseForFrame(frame),
      );
      const session = createSession();
      await session.connect();
      try {
        await expect(
          session.updateLeverages({
            updates: [
              { crossMargin: false, instrumentId: 1, leverage: 5 },
              { crossMargin: false, instrumentId: 2, leverage: 5 },
            ],
          }),
        ).rejects.toBeInstanceOf(UnexpectedResponseError);
        expect(frames).toHaveLength(2);
      } finally {
        await session.close();
      }
    });

    it('does not resubmit a leverage batch after a response timeout', async () => {
      server.resetHandlers();
      account = mockAccountSocket(server);
      let submissions = 0;
      mockCommandSession((frame) => {
        if (frame.op?.type === 'updateLeverages') {
          submissions++;
          return NO_RESPONSE;
        }
        return responseForFrame(frame);
      });
      const session = createSession();
      await session.connect();
      vi.useFakeTimers();
      try {
        const pending = session.updateLeverages({
          updates: [{ crossMargin: false, instrumentId: 1, leverage: 5 }],
        });
        const rejection =
          expect(pending).rejects.toBeInstanceOf(TransportError);
        await vi.advanceTimersByTimeAsync(30_000);
        await rejection;
        expect(submissions).toBe(1);
      } finally {
        await session.close();
      }
    });

    it('validates the complete leverage batch before sending', async () => {
      const session = createSession();
      await session.connect();

      try {
        await expect(
          session.updateLeverages({ updates: [] }),
        ).rejects.toBeInstanceOf(UserInputError);
        await expect(
          session.updateLeverages({
            updates: [
              { crossMargin: false, instrumentId: 1, leverage: 5 },
              { crossMargin: false, instrumentId: 2, leverage: 0 },
            ],
          }),
        ).rejects.toBeInstanceOf(UserInputError);
        expect(frames).toHaveLength(1);
      } finally {
        await session.close();
      }
    });

    it('updates isolated margin over the session socket', async () => {
      const session = createSession();
      await session.connect();

      await expect(
        session.updateMargin({
          amount: '-1234567890.123456789012345678',
          instrumentId: 7,
        }),
      ).resolves.toBeUndefined();
      expect(frames[1]).toMatchObject({
        id: 2,
        op: {
          args: {
            amt: '-1234567890.123456789012345678',
            iid: 7,
          },
          type: 'updateMargin',
        },
        req: 'post',
        authorization: expect.stringMatching(/^Matchbox-Session /),
        ts: expect.any(Number),
      });

      await session.close();
    });

    it('validates isolated margin updates before sending a command', async () => {
      const session = createSession();
      await session.connect();

      try {
        await expect(
          session.updateMargin({ amount: '1', instrumentId: -1 }),
        ).rejects.toBeInstanceOf(UserInputError);
        await expect(
          session.updateMargin({
            // @ts-expect-error Runtime validation rejects non-decimal inputs.
            amount: true,
            instrumentId: 7,
          }),
        ).rejects.toBeInstanceOf(UserInputError);
        expect(frames).toHaveLength(1);
      } finally {
        await session.close();
      }
    });

    it('throws when an isolated margin update is rejected', async () => {
      mockCommandSession((frame) => {
        if (frame.op?.type === 'updateMargin') {
          return { status: 'err', error: 'invalid margin adjustment' };
        }

        return responseForFrame(frame);
      });
      const session = createSession();
      await session.connect();

      try {
        await expect(
          session.updateMargin({ amount: '1', instrumentId: 7 }),
        ).rejects.toMatchObject({
          message: 'invalid margin adjustment',
          name: RequestRejectedError.name,
        });
      } finally {
        await session.close();
      }
    });

    it('cancels a single order by client order id', async () => {
      const session = createSession();
      await session.connect();

      await expect(
        session.cancelOrder({
          instrumentId: 1,
          clientOrderId: '0123456789abcdef0123456789abcdef',
        }),
      ).resolves.toEqual({
        clientOrderId: '0123456789abcdef0123456789abcdef',
        orderId: '123',
        status: 'ok',
      });
      expect(frames[1]).toMatchObject({
        id: 2,
        op: {
          args: [{ iid: 1, coid: '0123456789abcdef0123456789abcdef' }],
          type: 'cancelOrdersCOID',
        },
        req: 'post',
        authorization: expect.stringMatching(/^Matchbox-Session /),
        ts: expect.any(Number),
      });

      await session.close();
    });

    it('returns rejected cancel results', async () => {
      mockCommandSession((frame) => {
        if (frame.op?.type === 'cancelOrdersCOID') {
          return [
            {
              coid: '0123456789abcdef0123456789abcdef',
              error: 'order_not_found',
              status: 'err',
            },
          ];
        }

        return responseForFrame(frame);
      });
      const session = createSession();
      await session.connect();

      try {
        await expect(
          session.cancelOrder({
            instrumentId: 1,
            clientOrderId: '0123456789abcdef0123456789abcdef',
          }),
        ).resolves.toEqual({
          clientOrderId: '0123456789abcdef0123456789abcdef',
          error: 'order_not_found',
          status: 'err',
        });
      } finally {
        await session.close();
      }
    });

    it('rejects arming auto-cancel less than five seconds ahead', async () => {
      const session = createSession();

      await expect(
        session.armAutoCancel({ cancelAt: Date.now() + 4_999 }),
      ).rejects.toBeInstanceOf(UserInputError);
    });

    it('throws AutoCancelDailyLimitError when arming hits the daily limit', async () => {
      server.use(
        http.patch(`${production.perps.rest}/v2/account/lease`, () =>
          HttpResponse.json(
            { status: 'err', error: 'auto_cancel_daily_limit_reached' },
            { status: 422 },
          ),
        ),
      );
      const session = createSession();

      await expect(
        session.armAutoCancel({ cancelAt: Date.now() + 60_000 }),
      ).rejects.toBeInstanceOf(AutoCancelDailyLimitError);
    });
  });

  describe('notifications', () => {
    it('delivers ADL settlements through the existing session iterator', async () => {
      mockSuccessfulSession();
      const connection = {
        send: (payload: unknown) => account.notify(payload),
      };
      const session = createSession();
      await session.connect();

      const nextEvent = waitForNextEvent(session);
      await connection.send({
        ch: 'notifications',
        ets: 1_699_999_999_000,
        sq: 1042,
        ts: 1_767_225_600_000,
        data: {
          id: NOTIFICATION_ID,
          type: 'position_deleveraged',
          instrument_id: 1,
          side: 'short',
          size_closed: '0.01',
          price: '52000',
          pnl: '130',
          margin_type: 'isolated',
        },
      });
      // A subsequent known event prevents a dropped ADL frame from only timing out.
      await connection.send(
        notificationUpdate({ sequence: 1043, type: 'position_opened' }),
      );
      await expect(nextEvent).resolves.toMatchObject({
        done: false,
        value: {
          type: 'notification',
          channel: 'notifications',
          sequence: '1042',
          timestamp: 1_767_225_600_000,
          payload: {
            id: NOTIFICATION_ID,
            type: 'position_deleveraged',
            instrumentId: 1,
            side: 'short',
            sizeClosed: '0.01',
            price: '52000',
            pnl: '130',
            marginType: 'isolated',
          },
        },
      });
      await session.close();
    });

    it('emits notification events from the notifications channel', async () => {
      mockSuccessfulSession();
      const connection = {
        send: (payload: unknown) => account.notify(payload),
      };
      const session = createSession();

      await session.connect();

      const nextEvent = waitForNextEvent(session);
      await connection.send(
        notificationUpdate({ sequence: 1042, type: 'position_opened' }),
      );

      await expect(nextEvent).resolves.toMatchObject({
        done: false,
        value: {
          channel: 'notifications',
          payload: {
            id: NOTIFICATION_ID,
            type: 'position_opened',
            instrumentId: 1,
            side: 'long',
            orderType: 'take_profit',
          },
          sequence: '1042',
          type: 'notification',
        },
      });

      await session.close();
    });

    it.each([
      0, 1_699_999_999_000,
    ])('emits server resync horizon %s and continues notifications without synthetic gaps', async (horizon) => {
      mockSuccessfulSession();
      const connection = {
        send: (payload: unknown) => account.notify(payload),
      };
      const session = createSession();

      await session.connect();

      const nextEvent = waitForNextEvent(session);
      await connection.send({
        ch: 'notifications',
        ets: horizon,
        sq: 1050,
        ts: 1_700_000_000_000,
        type: 'resync',
      });
      await expect(nextEvent).resolves.toEqual({
        done: false,
        value: {
          channel: 'notifications',
          reason: 'server',
          eventTimestamp: horizon === 0 ? null : horizon,
          sequence: '1050',
          timestamp: 1_700_000_000_000,
          type: 'resync',
        },
      });

      // Engine sequences can repeat or skip values after a resync too.
      for (const sequence of [1050, 1050, 1080]) {
        const nextNotification = waitForNextEvent(session);
        await connection.send(
          notificationUpdate({ sequence, type: 'position_opened' }),
        );
        await expect(nextNotification).resolves.toMatchObject({
          done: false,
          value: {
            channel: 'notifications',
            sequence: String(sequence),
            type: 'notification',
          },
        });
      }

      await session.close();
      await expect(waitForNextEvent(session)).resolves.toMatchObject({
        done: true,
      });
    });

    it('does not synthesize sequence-gap resyncs for notification sequences', async () => {
      mockSuccessfulSession();
      const connection = {
        send: (payload: unknown) => account.notify(payload),
      };
      const session = createSession();

      await session.connect();

      // Notification frames carry sparse engine sequences: one event can emit
      // several notifications sharing a sequence and unrelated events skip
      // values. Neither shape may trigger a synthesized sequence_gap resync.
      const first = waitForNextEvent(session);
      await connection.send(
        notificationUpdate({ sequence: 10, type: 'position_opened' }),
      );
      await expect(first).resolves.toMatchObject({
        value: { sequence: '10', type: 'notification' },
      });

      const second = waitForNextEvent(session);
      await connection.send(
        notificationUpdate({ sequence: 10, type: 'position_increased' }),
      );
      await expect(second).resolves.toMatchObject({
        value: { sequence: '10', type: 'notification' },
      });

      const third = waitForNextEvent(session);
      await connection.send(
        notificationUpdate({ sequence: 25, type: 'position_reduced' }),
      );
      await expect(third).resolves.toMatchObject({
        value: { sequence: '25', type: 'notification' },
      });

      await session.close();
    });

    it('drops notification frames with unknown types without closing the session', async () => {
      mockSuccessfulSession();
      const session = createSession();
      await session.connect();
      try {
        const next = waitForNextEvent(session);
        account.notify(
          notificationUpdate({ sequence: 1, type: 'future_notification' }),
        );
        account.notify(
          notificationUpdate({ sequence: 2, type: 'position_opened' }),
        );
        await expect(next).resolves.toMatchObject({
          value: { type: 'notification', sequence: '2' },
        });
      } finally {
        await session.close();
      }
    });

    it('pages notifications and pins since_seq across pages', async () => {
      const requests: URLSearchParams[] = [];
      server.use(
        http.get(
          `${production.perps.rest}/v1/account/notifications`,
          ({ request }) => {
            const params = new URL(request.url).searchParams;
            requests.push(params);

            if (params.get('cursor') === null) {
              return HttpResponse.json({
                items: [
                  notificationEntry({ ts: 3000 }),
                  {
                    notification: {
                      id: NOTIFICATION_ID,
                      type: 'future_notification',
                    },
                    read_at: null,
                    ts: 2500,
                  },
                ],
                unread: 2,
                durable_source_seq: 1043,
                has_more: true,
                next_cursor: 'upstream-cursor-1',
              });
            }

            return HttpResponse.json({
              items: [notificationEntry({ ts: 2000 })],
              unread: 2,
              durable_source_seq: 1043,
              has_more: false,
              next_cursor: null,
            });
          },
        ),
      );
      const session = createSession();
      const pages = session.listNotifications({ limit: 1, sinceSeq: '1000' });

      const first = await pages.firstPage();
      // The unknown-type entry in the first page is omitted instead of
      // failing the read.
      expect(first.items).toHaveLength(1);
      expect(first.hasMore).toBe(true);

      const second = await pages.from(first.nextCursor).firstPage();
      expect(second.items).toHaveLength(1);
      expect(second.hasMore).toBe(false);
      expect(second.nextCursor).toBeUndefined();

      expect(requests[0]?.get('since_seq')).toBe('1000');
      expect(requests[0]?.get('limit')).toBe('1');
      expect(requests[0]?.get('cursor')).toBeNull();
      expect(requests[1]?.get('since_seq')).toBe('1000');
      expect(requests[1]?.get('limit')).toBe('1');
      expect(requests[1]?.get('cursor')).toBe('upstream-cursor-1');
    });

    it('fetches the unread notifications count even alongside unknown notification types', async () => {
      const requests: URLSearchParams[] = [];
      server.use(
        http.get(
          `${production.perps.rest}/v1/account/notifications`,
          ({ request }) => {
            requests.push(new URL(request.url).searchParams);
            return HttpResponse.json({
              items: [
                {
                  notification: {
                    id: NOTIFICATION_ID,
                    type: 'future_notification',
                  },
                  read_at: null,
                  ts: 3000,
                },
              ],
              unread: 7,
              durable_source_seq: 1043,
              has_more: true,
              next_cursor: 'upstream-cursor-1',
            });
          },
        ),
      );
      const session = createSession();

      await expect(session.fetchUnreadNotificationsCount()).resolves.toBe(7);
      expect(requests[0]?.get('limit')).toBe('1');
    });

    it('marks notifications read by id', async () => {
      const bodies: unknown[] = [];
      server.use(
        http.post(
          `${production.perps.rest}/v1/account/notifications/read`,
          async ({ request }) => {
            bodies.push(await request.json());
            return HttpResponse.json({ status: 'ok' });
          },
        ),
      );
      const session = createSession();

      await session.markNotificationsRead({ ids: [NOTIFICATION_ID] });

      expect(bodies).toEqual([{ ids: [NOTIFICATION_ID] }]);
    });

    it('marks notifications read up to a notification via a base64url cursor', async () => {
      const bodies: Array<{ before?: string }> = [];
      server.use(
        http.post(
          `${production.perps.rest}/v1/account/notifications/read`,
          async ({ request }) => {
            bodies.push((await request.json()) as { before?: string });
            return HttpResponse.json({ status: 'ok' });
          },
        ),
      );
      const session = createSession();

      await session.markNotificationsRead({
        upTo: { id: NOTIFICATION_ID, timestamp: 1_767_225_600_000 },
      });

      const before = bodies[0]?.before;
      expect(before).toBeDefined();
      expect(before).not.toMatch(/[+/=]/);
      expect(
        JSON.parse(atob(String(before).replace(/-/g, '+').replace(/_/g, '/'))),
      ).toEqual({ id: NOTIFICATION_ID, ts: 1_767_225_600_000 });
    });

    it('throws when the read request is rejected in-band', async () => {
      server.use(
        http.post(
          `${production.perps.rest}/v1/account/notifications/read`,
          () => HttpResponse.json({ status: 'err', error: 'unauthorized' }),
        ),
      );
      const session = createSession();

      await expect(
        session.markNotificationsRead({ ids: [NOTIFICATION_ID] }),
      ).rejects.toBeInstanceOf(RequestRejectedError);
    });
  });

  describe('account reads', () => {
    // Malformed continuation responses cannot be produced reliably by live APIs.
    it.each([
      undefined,
      'current-cursor',
    ])('rejects builder earnings with more=true and cursor=%s', async (cursor) => {
      server.use(
        http.get(`${production.perps.rest}/v1/account/builder-earnings`, () =>
          HttpResponse.json({
            data: [],
            more: true,
            cursor,
            start_timestamp: 0,
            end_timestamp: 1000,
            as_of_sequence: '10',
          }),
        ),
      );
      const session = createSession();
      try {
        const pages = session.listBuilderEarnings();
        if (cursor === undefined) {
          await expect(pages.firstPage()).rejects.toThrow(
            UnexpectedResponseError,
          );
        }
        await expect(
          pages.from(toPaginationCursor('current-cursor')).firstPage(),
        ).rejects.toThrow(UnexpectedResponseError);
      } finally {
        await session.close();
      }
    });

    it.each([
      undefined,
      'current-cursor',
    ])('accepts final builder earnings with cursor=%s', async (cursor) => {
      server.use(
        http.get(`${production.perps.rest}/v1/account/builder-earnings`, () =>
          HttpResponse.json({
            data: [],
            more: false,
            cursor,
            start_timestamp: 0,
            end_timestamp: 1000,
            as_of_sequence: '10',
          }),
        ),
      );
      const session = createSession();
      try {
        await expect(
          session
            .listBuilderEarnings()
            .from(toPaginationCursor('current-cursor'))
            .firstPage(),
        ).resolves.toEqual({ items: [], hasMore: false });
      } finally {
        await session.close();
      }
    });

    it('sends session credentials as REST auth headers', async () => {
      server.use(
        http.get(
          `${production.perps.rest}/v1/account/balances`,
          ({ request }) => {
            expect(request.headers.get('Authorization')).toMatch(
              /^Matchbox-Session /,
            );
            return HttpResponse.json([
              { asset: 'USDC', balance: '12.34', value: '12.34' },
            ]);
          },
        ),
      );
      const session = createSession();

      await expect(session.fetchBalances()).resolves.toEqual([
        { asset: 'USDC', balance: '12.34', value: '12.34' },
      ]);
    });

    it('fetches account stats', async () => {
      server.use(
        http.get(`${production.perps.rest}/v1/account/stats`, () =>
          HttpResponse.json({
            volume_7d: '5000000',
            taker_volume_7d: '3500000',
            maker_volume_7d: '1500000',
            account_maker_share_7d: '0.35',
            entity_maker_share_7d: '0.40',
            entity_id: 42,
            entity_name: 'desk',
          }),
        ),
      );
      const session = createSession();

      await expect(session.fetchStats()).resolves.toEqual({
        volume7d: '5000000',
        takerVolume7d: '3500000',
        makerVolume7d: '1500000',
        accountMakerShare7d: '0.35',
        entityMakerShare7d: '0.40',
        entityId: 42,
        entityName: 'desk',
      });
    });

    it('rejects invalid account pagination cursors with user input errors', async () => {
      const cursor = toPaginationCursor(
        btoa(JSON.stringify({ kind: 'perpsTrades' })),
      );
      const session = createSession();

      const firstPage = session.listFundingPayments({ cursor }).firstPage();

      await expect(firstPage).rejects.toBeInstanceOf(UserInputError);
      await expect(firstPage).rejects.toMatchObject({
        message: 'Invalid Perps account pagination cursor',
        cause: expect.any(Error),
      });
    });

    it.each([
      undefined,
      0,
      4_294_967_295,
    ])('pages fills with instrument %s while keeping the requested filters', async (instrumentId) => {
      const requests: URLSearchParams[] = [];
      server.use(
        http.get(`${production.perps.rest}/v1/account/fills`, ({ request }) => {
          const params = new URL(request.url).searchParams;
          requests.push(params);

          if (params.get('cursor') === null) {
            return HttpResponse.json({
              data: [accountFill(3, 3000), accountFill(2, 2000)],
              cursor: 'fills-cut-abc',
              more: true,
            });
          }

          return HttpResponse.json({
            data: [accountFill(1, 1000)],
            more: false,
          });
        }),
      );
      const session = createSession();

      const pages: string[][] = [];
      for await (const page of session.listFills({
        instrumentId,
        end: 3000,
        start: 0,
      })) {
        pages.push(page.items.map((fill) => fill.tradeId));
        if (pages.length > MAX_EXPECTED_PAGES) break;
      }

      expect(pages).toEqual([['3', '2'], ['1']]);
      const filter =
        instrumentId === undefined ? '' : `&instrument_id=${instrumentId}`;
      expect(requests.map((params) => params.toString())).toEqual([
        `start_timestamp=0&end_timestamp=3000${filter}`,
        `start_timestamp=0&end_timestamp=3000${filter}&cursor=fills-cut-abc`,
      ]);
    });

    it.each([
      -1,
      4_294_967_296,
      1.5,
      Number.NaN,
      true,
      '1',
    ])('rejects invalid fill instrument %s before requests', (instrumentId) => {
      const session = createSession();
      expect(() =>
        session.listFills({ instrumentId: instrumentId as number }),
      ).toThrow(UserInputError);
    });

    it('forwards a sort direction and a caller-provided fills cursor as-is', async () => {
      const requests: URLSearchParams[] = [];
      server.use(
        http.get(`${production.perps.rest}/v1/account/fills`, ({ request }) => {
          requests.push(new URL(request.url).searchParams);

          return HttpResponse.json({
            data: [accountFill(43, 4300), accountFill(44, 4400)],
            more: false,
          });
        }),
      );
      const session = createSession();

      const first = await session
        .listFills({
          cursor: toPaginationCursor('42'),
          sort: PerpsSortDirection.Ascending,
          instrumentId: 4_294_967_295,
        })
        .firstPage();

      expect(first.items.map((fill) => fill.tradeId)).toEqual(['43', '44']);
      expect(first.hasMore).toBe(false);
      expect(first.nextCursor).toBeUndefined();
      expect(requests.map((params) => params.toString())).toEqual([
        'instrument_id=4294967295&sort=asc&cursor=42',
      ]);
    });

    it('resumes filtered deposits with the server cursor, including rows sharing a transaction hash', async () => {
      const hash = `0x${'aa'.repeat(32)}`;
      const address = `0x${'11'.repeat(20)}`;
      const row = {
        hash,
        from: address,
        to: address,
        asset: 'pUSD',
        amount: '10',
        status: 'pending',
        confirmations: 0,
        required_confirmations: 1,
        created_timestamp: 100,
      };
      const params: URLSearchParams[] = [];
      server.use(
        http.get(
          `${production.perps.rest}/v1/account/deposits`,
          ({ request }) => {
            const search = new URL(request.url).searchParams;
            params.push(search);
            return HttpResponse.json(
              !search.has('cursor')
                ? { more: true, data: [row], cursor: 'money-cut' }
                : { more: false, data: [{ ...row, amount: '20' }] },
            );
          },
        ),
      );
      const session = createSession();
      const first = await session
        .listDeposits({ hash, start: 0, end: 200 })
        .firstPage();
      expect(first.nextCursor).toBeDefined();
      const second = await session
        .listDeposits({ cursor: first.nextCursor })
        .firstPage();
      expect(second.items.map((row) => row.amount)).toEqual(['20']);
      expect(params.map((p) => [p.get('hash'), p.get('cursor')])).toEqual([
        [hash, null],
        [hash, 'money-cut'],
      ]);
    });

    it('resumes funding by period and scales the signed amounts exactly', async () => {
      const queries: Record<string, string>[] = [];
      const period = '9007199254740993';
      server.use(
        http.get(
          `${production.perps.rest}/v1/account/funding-series`,
          ({ request }) => {
            const query = Object.fromEntries(new URL(request.url).searchParams);
            queries.push(query);
            const first = !query.cursor;
            return HttpResponse.json({
              data: [
                {
                  kind: 'payment',
                  id: first ? 'wal:7:1' : 'wal:7:2',
                  period_id: period,
                  instrument_id: 1,
                  size: '-0.01',
                  asset: 'pUSD',
                  timestamp_ns: '1700000000000999999',
                  rate_nano: '-12345',
                  payment_atoms: first ? '9007199254740993' : '-1',
                },
              ],
              more: first,
              cursor: first ? 'funding-cut' : null,
            });
          },
        ),
      );
      const session = createSession();
      const query = {
        startPeriod: period,
        endPeriod: period,
        instrumentId: 1,
        pageSize: 1,
      };
      const first = await session.listFundingPayments(query).firstPage();
      expect(first.items).toEqual([
        {
          id: 'wal:7:1',
          periodId: period,
          instrumentId: 1,
          size: '-0.01',
          fundingAsset: 'pUSD',
          timestamp: 1700000000000,
          periodRate: '-0.000012345',
          funding: '9007199254.740993',
        },
      ]);
      const second = await session
        .listFundingPayments({ cursor: first.nextCursor })
        .firstPage();
      expect(second.items[0]?.funding).toBe('-0.000001');
      expect(second.hasMore).toBe(false);
      const expected = {
        start_period: period,
        end_period: period,
        instrument_id: '1',
        page_size: '1',
      };
      expect(queries).toEqual([
        expected,
        { ...expected, cursor: 'funding-cut' },
      ]);
    });

    it('uses certified funding periods by default and validates explicit bounds', async () => {
      const session = createSession();
      let query: Record<string, string> | undefined;
      server.use(
        http.get(
          `${production.perps.rest}/v1/account/funding-series`,
          ({ request }) => {
            query = Object.fromEntries(new URL(request.url).searchParams);
            return HttpResponse.json({ data: [], more: false });
          },
        ),
      );
      await session.listFundingPayments().firstPage();
      expect(query).toEqual({
        start_period: '0',
        end_period: '18446744073709551615',
        page_size: '100',
      });
      expect(() =>
        session.listFundingPayments({ startPeriod: '2', endPeriod: '1' }),
      ).toThrow(UserInputError);
      expect(() =>
        session.listFundingPayments({ endPeriod: '18446744073709551616' }),
      ).toThrow(UserInputError);
      expect(() =>
        session.listFundingPayments({ startPeriod: 'invalid' }),
      ).toThrow(UserInputError);
      // @ts-expect-error Funding-series bounds are period IDs.
      expect(() => session.listFundingPayments({ start: 10 })).toThrow(
        UserInputError,
      );
    });

    it('continues transfer activity across events in the same millisecond', async () => {
      const queries: Record<string, string>[] = [];
      server.use(
        http.get(
          `${production.perps.rest}/v1/account/activity`,
          ({ request }) => {
            const query = Object.fromEntries(new URL(request.url).searchParams);
            queries.push(query);
            const first = !query.cursor;
            return HttpResponse.json({
              kind: 'transfers',
              data: [
                {
                  data: {
                    kind: 'transfers',
                    status: 'applied',
                    event_id: first ? '9007199254740994' : '9007199254740993',
                    direction: 'incoming',
                    asset_id: 3,
                    amount_atoms: '100000000000000000000000000000',
                    timestamp_ns: '1000001',
                  },
                },
              ],
              more: first,
              cursor: first ? 'activity-cut' : null,
            });
          },
        ),
      );
      const session = createSession();
      const pages = session.listInternalTransfers({ start: 0, end: 5 });
      const first = await pages.firstPage();
      const second = await pages.from(first.nextCursor).firstPage();
      expect(first.items[0]).toEqual({
        transferId: '9007199254740994',
        createdTimestamp: 1,
        assetId: 3,
        amountAtoms: '100000000000000000000000000000',
        direction: 'in',
        amount: null,
        type: null,
        counterparty: null,
        label: undefined,
      });
      expect(second.items[0]?.transferId).toBe('9007199254740993');
      const expected = {
        kind: 'transfers',
        start_timestamp: '0',
        end_timestamp: '5',
      };
      expect(queries).toEqual([
        expected,
        { ...expected, cursor: 'activity-cut' },
      ]);
    });

    it('pages equity and reads per-bucket realized PnL on their respective portfolio series', async () => {
      const queries: Record<string, string>[] = [];
      server.use(
        http.get(
          `${production.perps.rest}/v1/account/portfolio-series`,
          ({ request }) => {
            const query = Object.fromEntries(new URL(request.url).searchParams);
            queries.push(query);
            const equity = query.metric === 'equity';
            const first = !query.cursor;
            return HttpResponse.json({
              metric: query.metric,
              data: [
                {
                  bucket_ns: '0',
                  timestamp_ns: '10000001',
                  ...(equity
                    ? { equity: '1.234567890123456789' }
                    : {
                        net: '-0.123',
                        partial: false,
                        cumulative: { net: '999' },
                      }),
                },
              ],
              more: first,
              next_cursor: first ? 'series-cut' : null,
            });
          },
        ),
      );
      const session = createSession();
      const request = {
        interval: PerpsPnlInterval.OneHour,
        start: 0,
        end: 3600000,
      };
      const equity = await session.listEquityHistory(request).firstPage();
      expect(equity.items).toEqual([
        { timestamp: 10, equity: '1.234567890123456789' },
      ]);
      const cursor = equity.nextCursor;
      if (!cursor) throw new Error('Expected a portfolio-series cursor');
      await expect(
        session.listPnlHistory({ cursor }).firstPage(),
      ).rejects.toBeInstanceOf(UserInputError);
      expect(
        (await session.listEquityHistory({ cursor }).firstPage()).hasMore,
      ).toBe(false);
      const pnl = session.listPnlHistory(request);
      const first = await pnl.firstPage();
      expect(first.items).toEqual([{ timestamp: 10, pnl: '-0.123' }]);
      expect((await pnl.from(first.nextCursor).firstPage()).hasMore).toBe(
        false,
      );
      const bounds = {
        start_timestamp: '0',
        end_timestamp: '3600000',
        interval: '1h',
      };
      expect(queries).toEqual(
        ['equity', 'realized_pnl'].flatMap((metric) => [
          { ...bounds, metric },
          { ...bounds, metric, cursor: 'series-cut' },
        ]),
      );
    });
  });
});

function createSession(
  options: Partial<PerpsSessionOptions> = {},
): PerpsSession {
  return new PerpsSession({
    credential,
    owner,
    onClose: () => undefined,
    restUrl: production.perps.rest,
    accountWs: production.perps.accountWs,
    orderWs,
    ...options,
  });
}

const NO_RESPONSE = Symbol('NO_RESPONSE');

function mockCommandSession(
  responder: (frame: {
    op?: { args?: unknown; type?: string };
    req?: string;
  }) => unknown = responseForFrame,
): unknown[] {
  const frames: unknown[] = [];

  server.use(
    perps.addEventListener('connection', ({ client }) => {
      client.addEventListener('message', (event) => {
        const frame = JSON.parse(String(event.data));
        frames.push(frame);
        const response = responder(frame);
        if (response === NO_RESPONSE) return;
        client.send(
          JSON.stringify({
            id: frame.id,
            data: response,
          }),
        );
      });
    }),
  );

  return frames;
}

function mockOrderPlacementSession(request: {
  status: string;
  updateBeforeAck?: boolean;
  timeInForce?: PerpsTimeInForce;
}): unknown[] {
  const frames: unknown[] = [];

  server.use(
    perps.addEventListener('connection', ({ client }) => {
      client.addEventListener('message', (event) => {
        const frame = JSON.parse(String(event.data));
        frames.push(frame);

        if (frame.op?.type === 'createOrders') {
          const update = orderUpdate(
            request.status,
            clientOrderIdFromFrame(frame),
          );
          update.facts.tif = request.timeInForce ?? PerpsTimeInForce.GTC;
          if (request.updateBeforeAck) {
            account.publish([update]);
          }
          client.send(
            JSON.stringify({
              id: frame.id,
              data: responseForFrame(frame),
            }),
          );
          if (!request.updateBeforeAck) {
            setTimeout(() => account.publish([update]), 0);
          }
          return;
        }

        client.send(
          JSON.stringify({
            id: frame.id,
            data: responseForFrame(frame),
          }),
        );
      });
    }),
  );

  return frames;
}

function clientOrderIdFromFrame(frame: {
  op?: { args?: unknown; type?: string };
}): string {
  const [order] = Array.isArray(frame.op?.args) ? frame.op.args : [];
  if (
    typeof order !== 'object' ||
    order === null ||
    !('c' in order) ||
    typeof order.c !== 'string'
  ) {
    throw new Error('Expected Perps command client order ID.');
  }

  return order.c;
}

function responseForFrame(frame: {
  op?: { args?: unknown; type?: string };
  req?: string;
}) {
  if (frame.req === 'sub') return [{ status: 'ok' }];
  switch (frame.op?.type) {
    case 'auth':
      return { status: 'ok' };
    case 'createOrders': {
      const orders = Array.isArray(frame.op.args) ? frame.op.args : [undefined];
      if (
        'grp' in (frame.op ?? {}) &&
        (frame.op as { grp?: string }).grp === 'order'
      )
        return [
          {
            oid: '123',
            status: 'ok',
            leg_ids: orders.slice(1).map((_, index) => String(124 + index)),
          },
        ];
      return orders.map((order, index) => ({
        coid:
          typeof order === 'object' &&
          order !== null &&
          'c' in order &&
          typeof order.c === 'string'
            ? order.c
            : undefined,
        oid: String(123 + index),
        status: 'ok',
      }));
    }
    case 'updateLeverage':
      return { status: 'ok', instrument_id: 1, leverage: 5, cross: false };
    case 'updateLeverages':
      return [
        {
          status: 'ok',
          instrument_id: 1,
          leverage: 5,
          cross: false,
        },
        {
          status: 'ok',
          instrument_id: 2,
          leverage: 10,
          cross: true,
        },
      ];
    case 'updateMargin':
      return { status: 'ok' };
    case 'cancelOrdersCOID':
      return [
        {
          coid: '0123456789abcdef0123456789abcdef',
          oid: '123',
          status: 'ok',
        },
      ];
    default:
      return [{ status: 'ok' }];
  }
}

function mockSuccessfulSession(): unknown[] {
  const frames: unknown[] = [];

  server.use(
    perps.addEventListener('connection', ({ client }) => {
      client.addEventListener('message', (event) => {
        const frame = JSON.parse(String(event.data));
        frames.push(frame);
        const data =
          frame.req === 'sub' ? [{ status: 'ok' }] : { status: 'ok' };
        client.send(
          JSON.stringify({
            id: frame.id,
            data,
          }),
        );
      });
    }),
  );

  return frames;
}

function orderUpdate(status: string, clientOrderId: string) {
  return {
    family: 'order',
    facts: {
      buy: true,
      client_order_id: clientOrderId,
      created_timestamp: 1700000000000,
      updated_timestamp: 1700000000000,
      order_id: '123',
      instrument_id: 1,
      quantity: '1.5',
      price: '100.00',
      filled_quantity: status === 'filled' ? '1.5' : '0',
      resting_quantity: status === 'filled' ? '0' : '1.5',
      post_only: false,
      ro: false,
      status,
      tif: 'gtc',
    },
  };
}

const NOTIFICATION_ID = '0a5d8f1e-3b2c-5e4a-9f8b-1c2d3e4f5a6b';

function notificationUpdate(request: { sequence: number; type: string }) {
  return {
    ch: 'notifications',
    data: {
      avg_price: '64210',
      id: NOTIFICATION_ID,
      instrument_id: 1,
      leverage: 10,
      order_type: 'take_profit',
      side: 'long',
      size: '10.00',
      type: request.type,
    },
    ets: 1_699_999_999_000,
    sq: request.sequence,
    ts: 1_700_000_000_000,
  };
}

function notificationEntry(request: { ts: number }) {
  return {
    notification: {
      avg_price: '64210',
      id: NOTIFICATION_ID,
      instrument_id: 1,
      leverage: 10,
      side: 'long',
      size: '10.00',
      type: 'position_opened',
    },
    read_at: null,
    ts: request.ts,
  };
}

function accountFill(tradeId: number, timestamp: number) {
  return {
    fee: '0.01',
    fee_asset: 'USDC',
    hash: `0x${'1'.repeat(64)}`,
    instrument_id: 1,
    liquidation: false,
    adl: false,
    order_id: String(100 + tradeId),
    pnl: '0',
    previous_entry_price: '0',
    previous_size: '0',
    price: '100',
    quantity: '1',
    side: 'long',
    taker: true,
    timestamp,
    trade_id: String(tradeId),
  };
}

function mockPortfolioPosition(request: { size: string }) {
  return http.get(`${production.perps.rest}/v1/account/portfolio`, () =>
    HttpResponse.json({
      positions: [
        {
          cross: false,
          cumulative_funding: '0',
          adl_index: 0,
          entry_price: '100',
          initial_margin: '30',
          instrument_id: 1,
          leverage: 5,
          liquidation_price: '50',
          maintenance_margin: '10',
          position_value: '150',
          return_on_equity: '0',
          size: request.size,
          symbol: 'BTC-PERP',
          unrealized_pnl: '0',
        },
      ],
      margin: {
        total_account_value: '1000',
        available_order_margin: '970',
        total_initial_margin: '30',
        total_maintenance_margin: '10',
        total_position_value: '150',
      },
      withdrawable: '970',
      in_liquidation: false,
      fee_tier: 0,
      timestamp: 1_700_000_000_000,
    }),
  );
}

function builderApproval(
  builder: string,
  maxFeeRate: string,
  approvalVersion: number,
): PerpsBuilderApproval {
  return {
    trader: owner,
    builder: expectEvmAddress(builder),
    maxFeeRate: toDecimalString(maxFeeRate),
    approvalVersion,
    timestamp: toEpochMilliseconds(1_767_225_600_000),
    sequence: `${BigInt(approvalVersion)}`,
  };
}
