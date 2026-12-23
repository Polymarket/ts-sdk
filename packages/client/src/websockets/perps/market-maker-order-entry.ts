import {
  PerpsChaseIdSchema,
  type PerpsInstrument,
  PerpsTwapIdSchema,
} from '@polymarket/bindings/perps';
import type { z } from 'zod';
import {
  RequestRejectedError,
  TransportError,
  UnexpectedResponseError,
} from '../../errors';
import { parseUserInput } from '../../input';
import {
  type CancelPerpsChaseRequest,
  CancelPerpsChaseRequestSchema,
  type CreatePerpsChaseRequest,
} from './actions/chases';
import type {
  PerpsCommandRequest,
  RawPerpsOrderInput,
} from './actions/trading';
import type {
  CreatePerpsTwapRequest,
  PausePerpsTwapRequest,
} from './actions/twaps';
import { type GatewayOptions, MarketMakerSocket } from './market-maker-socket';
import { type OrderEntryOptions, PerpsOrderEntry } from './order-entry';
import {
  buildChase,
  buildTwap,
  buildTwapControl,
  fetchParent,
  units,
} from './retail-strategies';

function ns(ms?: string | number) {
  return ms === undefined ? undefined : (BigInt(ms) * 1000000n).toString();
}
function invalid(): never {
  throw new UnexpectedResponseError('Inconsistent market-maker receipt.');
}
function accountFields() {
  return {
    ts: Date.now(),
    salt: crypto.getRandomValues(new Uint32Array(1))[0],
  };
}
type Precision = Pick<PerpsInstrument, 'priceDecimals' | 'quantityDecimals'>;
function orderFields([
  market_id,
  buy,
  ,
  ,
  tif,
  postOnly,
  reduceOnly,
  client_order_id,
  ,
  expiry,
  builder,
]: RawPerpsOrderInput) {
  return {
    market_id,
    side: buy ? 'buy' : 'sell',
    tif,
    // Cancel-maker self-trade prevention, post-only and reduce-only.
    flags: 8 | (postOnly ? 1 : 0) | (reduceOnly ? 2 : 0),
    client_order_id,
    expires_at_ns: ns(expiry),
    builder: builder && { address: builder[0], fee_rate: builder[1] },
  };
}
function nativeFields(order: RawPerpsOrderInput, market: Precision) {
  const ticks = (value?: string) =>
    value === undefined
      ? undefined
      : units(value, market.priceDecimals, 0x7fffffffffffffffn);
  const quantity_lots = units(
    order[3],
    market.quantityDecimals,
    0xffffffffffffffffn,
  );
  const trigger = order[8];
  if (!trigger)
    return {
      ...orderFields(order),
      price_ticks: ticks(order[2]),
      quantity_lots,
    };
  return {
    type: 'place_trigger',
    scope: 'position',
    market_id: order[0],
    side: order[1] ? 'buy' : 'sell',
    client_trigger_id: '0',
    ...legFields(order, market),
  };
}
function legFields(order: RawPerpsOrderInput, market: Precision) {
  const trigger = order[8];
  if (!trigger) return invalid();
  const ticks = (value?: string) =>
    value === undefined
      ? undefined
      : units(value, market.priceDecimals, 0x7fffffffffffffffn);
  return {
    kind: trigger[2] === 'tp' ? 'take_profit' : 'stop_loss',
    trigger_price_ticks: ticks(trigger[1]),
    quantity_lots: units(
      order[3],
      market.quantityDecimals,
      0xffffffffffffffffn,
    ),
    limit_ticks: ticks(order[2]),
    trail_bps: trigger[3],
    act: ticks(trigger[4]),
  };
}

export class MarketMakerOrderEntry extends PerpsOrderEntry {
  readonly #socket: MarketMakerSocket;
  constructor(options: OrderEntryOptions, gateway: GatewayOptions) {
    super(options);
    this.#socket = new MarketMakerSocket(options.url, options.headers, gateway);
  }
  connect() {
    return this.#socket.connect();
  }
  protected closeSocket() {
    return this.#socket.close();
  }

  async executeCommand<T>(
    request: PerpsCommandRequest,
    schema: z.ZodType<T>,
  ): Promise<T> {
    const parsed = schema.safeParse(await this.#execute(request));
    if (!parsed.success) return invalid();
    return parsed.data;
  }

  async #batch(command: object, length: number) {
    const reply = await this.#socket.request(command);
    if (reply.type !== 'batch_result' || reply.results.length !== length)
      return invalid();
    const results = reply.results.sort((a, b) => a.index - b.index);
    if (results.some((result, i) => result.index !== i)) return invalid();
    return results;
  }

  async #orders(
    type: 'batch_place' | 'batch_cancel',
    items: readonly {
      client_order_id?: string;
      order_id?: string;
      market_id: number;
    }[],
    command_deadline_ns?: string,
  ) {
    const results = await this.#batch(
      { type, items, command_deadline_ns },
      items.length,
    );
    return results.map(({ index, error, terminal, client_order_id }) => {
      const item = items[index];
      if (
        !item ||
        (client_order_id !== undefined &&
          item.client_order_id !== undefined &&
          client_order_id !== item.client_order_id)
      )
        return invalid();
      const coid = item.client_order_id ?? client_order_id;
      if (error === 'outcome_unknown')
        return { status: 'unknown', oid: item.order_id, coid };
      if (error !== undefined || terminal?.status !== 'accepted') {
        if (!error && !terminal) return invalid();
        return {
          status: 'err',
          error:
            error ??
            terminal?.reject_label ??
            String(terminal?.outcome_code ?? terminal?.status),
          oid: item.order_id,
          coid,
        };
      }
      const oid =
        type === 'batch_cancel' && terminal.order_id?.toString() === '0'
          ? item.order_id
          : (terminal.order_id ?? item.order_id);
      if (item.order_id && oid !== item.order_id) return invalid();
      return { status: 'ok', oid, coid };
    });
  }

  async #execute(request: PerpsCommandRequest) {
    const [type, args, group] = request.op;
    const command_deadline_ns = ns(request.expiresAt);
    switch (type) {
      case 'createOrders': {
        if (request.batch || group === 'position') {
          const markets = new Map(
            await Promise.all(
              [...new Set(args.map((order) => order[0]))].map(
                async (id) =>
                  [id, await this.options.resolveInstrument(id)] as const,
              ),
            ),
          );
          return this.#orders(
            'batch_place',
            args.map((order) =>
              nativeFields(order, markets.get(order[0]) ?? invalid()),
            ),
            command_deadline_ns,
          );
        }
        const [parent, ...children] = args;
        if (!parent) return invalid();
        const market = children.length
          ? await this.options.resolveInstrument(parent[0])
          : undefined;
        const legs = market
          ? children.map((order) => legFields(order, market))
          : undefined;
        const reply = await this.#socket.request({
          type: 'place',
          ...orderFields(parent),
          price: parent[2],
          quantity: parent[3],
          legs,
          command_deadline_ns,
        });
        if (
          reply.type !== 'order_placed' ||
          reply.market_id !== parent[0] ||
          (parent[7] !== undefined && reply.client_order_id !== parent[7]) ||
          (reply.leg_ids?.length ?? 0) !== children.length
        )
          return invalid();
        return [
          {
            status: 'ok',
            oid: reply.order_id,
            coid: reply.client_order_id,
            leg_ids: reply.leg_ids,
          },
        ];
      }
      case 'cancelOrders':
      case 'cancelOrdersCOID':
        return this.#orders(
          'batch_cancel',
          args.map((a) => ({
            market_id: a.iid,
            ...('oid' in a ? { order_id: a.oid } : { client_order_id: a.coid }),
          })),
          command_deadline_ns,
        );
      case 'cancelAll': {
        const reply = await this.#socket.control({
          type: 'cancel_all',
          market_id: args[0],
          command_deadline_ns,
        });
        if (reply.type !== 'cancel_all_accepted' || reply.market_id !== args[0])
          return invalid();
        return { status: 'ok' };
      }
      case 'updateLeverage':
      case 'updateLeverages': {
        const updates = type === 'updateLeverage' ? [args] : args;
        const results = await this.#batch(
          {
            type: 'updateLeverages',
            args: updates.map(([iid, lev, cross]) => ({ iid, lev, cross })),
            ...accountFields(),
            command_deadline_ns,
          },
          updates.length,
        );
        const receipts = results.map(
          ({ index, status, error, outcome_code }) => {
            const [instrument_id, leverage, cross] =
              updates[index] ?? invalid();
            if (error === 'outcome_unknown') {
              if (type === 'updateLeverage')
                throw new TransportError(
                  'Leverage update outcome unknown. Check the instrument before retrying.',
                );
              return { status: 'unknown', instrument_id };
            }
            if (status === 'accepted')
              return { status: 'ok', instrument_id, leverage, cross };
            if (!status && !error) return invalid();
            const reason = error ?? String(outcome_code ?? status);
            if (type === 'updateLeverage')
              throw new RequestRejectedError(reason, { status: 200 });
            return { status: 'err', instrument_id, error: reason };
          },
        );
        return type === 'updateLeverage' ? receipts[0] : receipts;
      }
      case 'updateMargin': {
        const reply = await this.#socket.control({
          type: 'update_margin',
          iid: args[0],
          amt: args[1],
          ...accountFields(),
          command_deadline_ns,
        });
        if (reply.type !== 'update_margin_accepted') return invalid();
        return { status: 'ok' };
      }
    }
  }

  async #parent(
    type: 'place_twap' | 'place_chase' | 'cancel_parent',
    market: number,
    body: object,
    expiry?: string | number,
  ) {
    const reply = await this.#socket.control({
      type,
      ...body,
      command_deadline_ns: ns(expiry),
    });
    if (
      reply.type !== 'parent_accepted' ||
      reply.operation !== type ||
      reply.market_id !== market
    )
      return invalid();
    return reply;
  }
  async createTwap(request: CreatePerpsTwapRequest) {
    const { exp, ...body } = await buildTwap(
      request,
      this.options.resolveInstrument,
    );
    const reply = await this.#parent('place_twap', body.market_id, body, exp);
    const id = PerpsTwapIdSchema.safeParse(reply.parent_id);
    if (!id.success) return invalid();
    return {
      twapId: id.data,
      ...(reply.ts === undefined ? {} : { timestamp: reply.ts }),
    };
  }
  async createChase(request: CreatePerpsChaseRequest) {
    const { exp, ...body } = buildChase(request);
    const reply = await this.#parent('place_chase', body.iid, body, exp);
    const id = PerpsChaseIdSchema.safeParse(reply.parent_id);
    if (!id.success) return invalid();
    return {
      chaseId: id.data,
      ...(reply.ts === undefined ? {} : { timestamp: reply.ts }),
    };
  }
  async controlTwap(
    request: PausePerpsTwapRequest,
    action: 'pause' | 'resume' | 'cancel',
  ) {
    const { body, cancel, input } = await buildTwapControl(
      this.options.api,
      request,
      action,
    );
    await this.#parent(
      cancel ? 'cancel_parent' : 'place_twap',
      body.market_id,
      body,
      input.expiresAt,
    );
  }
  async cancelChase(request: CancelPerpsChaseRequest) {
    const input = parseUserInput(request, CancelPerpsChaseRequestSchema);
    const parent = await fetchParent(this.options.api, 'chase', input.chaseId);
    await this.#parent(
      'cancel_parent',
      parent.market,
      { market_id: parent.market, parent_id: input.chaseId },
      input.expiresAt,
    );
  }
}
