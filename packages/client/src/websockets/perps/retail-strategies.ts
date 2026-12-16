import { OrderSide } from '@polymarket/bindings';
import {
  type PerpsInstrument,
  type PerpsPortfolio,
  PerpsRetailChaseReceiptSchema,
  PerpsRetailTriggerBatchSchema,
  PerpsRetailTwapReceiptSchema,
} from '@polymarket/bindings/perps';
import {
  RequestRejectedError,
  UnexpectedResponseError,
  UserInputError,
} from '../../errors';
import { parseUserInput } from '../../input';
import type { ServiceClient } from '../../ServiceClient';
import {
  type CreatePerpsChaseRequest,
  CreatePerpsChaseRequestSchema,
} from './actions/chases';
import {
  type PlacePerpsPositionTpSlRequest,
  PlacePerpsPositionTpSlRequestSchema,
  type PlacePerpsPositionTpSlResult,
  positionTpSlExitBuy,
  randomClientOrderId,
} from './actions/trading';
import {
  type CreatePerpsTwapRequest,
  CreatePerpsTwapRequestSchema,
} from './actions/twaps';

function units(value: string, decimals: number, maximum: bigint): string {
  if (!Number.isInteger(decimals) || decimals < 0 || decimals > 255)
    throw new UnexpectedResponseError('Invalid Perps instrument precision.');
  const [whole, fraction = ''] = value.split('.');
  const digits = fraction.padEnd(decimals, '0');
  if (
    !whole ||
    !/^[0-9]+$/.test(whole) ||
    !/^[0-9]*$/.test(fraction) ||
    /[1-9]/.test(digits.slice(decimals))
  )
    throw new UserInputError(
      'Value is not exactly representable at the Perps instrument precision.',
    );
  const scaled = BigInt(whole + digits.slice(0, decimals));
  if (scaled > maximum)
    throw new UserInputError('Value exceeds the Perps instrument range.');
  return scaled.toString();
}

export async function startRetailTwap(
  api: ServiceClient,
  request: CreatePerpsTwapRequest,
  resolveInstrument: (
    id: number,
  ) => Promise<Pick<PerpsInstrument, 'priceDecimals' | 'quantityDecimals'>>,
) {
  const params = parseUserInput(request, CreatePerpsTwapRequestSchema);
  const market = await resolveInstrument(params.instrumentId);
  const ticks = (value: string | undefined) =>
    value === undefined
      ? undefined
      : units(value, market.priceDecimals, 0x7fffffffffffffffn);
  const receipt = await api.post('/v1/orders/twap', {
    retry: false,
    schema: PerpsRetailTwapReceiptSchema,
    json: {
      market_id: params.instrumentId,
      client_order_id: params.clientOrderId ?? randomClientOrderId(),
      side: params.side === OrderSide.BUY ? 'buy' : 'sell',
      total_lots: units(
        params.quantity,
        market.quantityDecimals,
        0xffffffffffffffffn,
      ),
      duration_ns: (BigInt(params.durationMs) * 1000000n).toString(),
      interval_ns:
        params.intervalMs === undefined
          ? undefined
          : (BigInt(params.intervalMs) * 1000000n).toString(),
      min_price_ticks: ticks(params.minPrice),
      max_price_ticks: ticks(params.maxPrice),
      slip_bps: params.slippageBps,
      reduce_only: params.reduceOnly,
      randomize: params.randomize,
      exp: params.expiresAt?.toString(),
    },
  });
  if (!receipt.ok)
    throw new RequestRejectedError(receipt.code, { status: 200 });
  return receipt;
}

export async function startRetailChase(
  api: ServiceClient,
  request: CreatePerpsChaseRequest,
) {
  const params = parseUserInput(request, CreatePerpsChaseRequestSchema);
  const receipt = await api.post('/v1/trade/chases', {
    retry: false,
    schema: PerpsRetailChaseReceiptSchema,
    json: {
      iid: params.instrumentId,
      buy: params.side === OrderSide.BUY,
      qty: params.quantity,
      lim: params.limitPrice,
      max_dist: params.maxDistance,
      max_dist_bps: params.maxDistanceBps,
      po: params.postOnly,
      ro: params.reduceOnly,
      coid: params.clientOrderId ?? randomClientOrderId(),
      exp: params.expiresAt?.toString(),
    },
  });
  if (!receipt.ok)
    throw new RequestRejectedError(receipt.code, { status: 200 });
  return receipt;
}

export async function placeRetailTrailingStop(
  api: ServiceClient,
  request: PlacePerpsPositionTpSlRequest,
  fetchPortfolio: () => Promise<PerpsPortfolio>,
  resolveInstrument: (
    id: number,
  ) => Promise<Pick<PerpsInstrument, 'priceDecimals' | 'quantityDecimals'>>,
): Promise<PlacePerpsPositionTpSlResult> {
  const input = parseUserInput(request, PlacePerpsPositionTpSlRequestSchema);
  const stop = input.stopLoss;
  if (!stop || stop.trailingBps === undefined)
    throw new UserInputError('Expected a trailing position stop.');
  const [portfolio, market] = await Promise.all([
    fetchPortfolio(),
    resolveInstrument(input.instrumentId),
  ]);
  const side = positionTpSlExitBuy(portfolio, input.instrumentId)
    ? 'buy'
    : 'sell';
  const leg = (quantity: string | undefined) => ({
    type: 'place_trigger',
    client_trigger_id: '0',
    market_id: input.instrumentId,
    scope: 'position',
    side,
    quantity_lots: units(
      quantity ?? '0',
      market.quantityDecimals,
      0xffffffffffffffffn,
    ),
  });
  const ticks = (value: string) =>
    units(value, market.priceDecimals, 0x7fffffffffffffffn);
  const items = [];
  if (input.takeProfit)
    items.push({
      ...leg(input.takeProfit.quantity),
      kind: 'take_profit',
      trigger_price_ticks: ticks(input.takeProfit.triggerPrice),
    });
  items.push({
    ...leg(stop.quantity),
    kind: 'stop_loss',
    trail_bps: stop.trailingBps,
    act:
      stop.activationPrice === undefined
        ? undefined
        : ticks(stop.activationPrice),
  });
  const requestId = new DataView(
    crypto.getRandomValues(new Uint8Array(4)).buffer,
  ).getUint32(0);
  const reply = await api.post('/v1/orders/batch', {
    retry: false,
    schema: PerpsRetailTriggerBatchSchema,
    json: {
      request_id: requestId,
      items,
      command_deadline_ns:
        input.expiresAt === undefined
          ? undefined
          : (BigInt(input.expiresAt) * 1000000n).toString(),
    },
  });
  if (reply.results.length !== items.length)
    throw new UnexpectedResponseError(
      'Incomplete position protection receipt.',
    );
  const tpSl: PlacePerpsPositionTpSlResult['tpSl'] = {};
  for (const [index, item] of reply.results.entries()) {
    if (item.index !== index)
      throw new UnexpectedResponseError(
        'Unexpected position protection receipt index.',
      );
    const outcome = item.terminal ?? item;
    if (item.error || outcome.status !== 'accepted')
      throw new RequestRejectedError(
        item.error ??
          item.terminal?.reject_label ??
          outcome.status ??
          'Position protection was refused.',
        { status: 200 },
      );
    if (!outcome.order_id)
      throw new UnexpectedResponseError(
        'Missing committed position protection ID.',
      );
    if (input.takeProfit && index === 0)
      tpSl.takeProfit = { orderId: outcome.order_id };
    else tpSl.stopLoss = { orderId: outcome.order_id };
  }
  return { tpSl };
}
