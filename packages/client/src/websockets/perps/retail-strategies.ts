import { OrderSide } from '@polymarket/bindings';
import {
  type PerpsInstrument,
  type PerpsPortfolio,
  PerpsRetailChaseReceiptSchema,
  PerpsRetailParentSchema,
  PerpsRetailReceiptSchema,
  PerpsRetailTriggerBatchSchema,
  PerpsRetailTwapParentSchema,
  PerpsRetailTwapReceiptSchema,
  PerpsTwapSchema,
} from '@polymarket/bindings/perps';
import { z } from 'zod';
import {
  RequestRejectedError,
  UnexpectedResponseError,
  UserInputError,
} from '../../errors';
import { parseUserInput } from '../../input';
import type { ServiceClient } from '../../ServiceClient';
import {
  type CancelPerpsChaseRequest,
  CancelPerpsChaseRequestSchema,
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
  type PausePerpsTwapRequest,
  TwapIdentityRequestSchema,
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
  return {
    twapId: receipt.order_id,
    ...(receipt.ts === undefined ? {} : { timestamp: receipt.ts }),
  };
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
  return {
    chaseId: receipt.parent_id,
    ...(receipt.ts === undefined ? {} : { timestamp: receipt.ts }),
  };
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

async function fetchParent(
  api: ServiceClient,
  kind: 'twap' | 'chase',
  id: string,
) {
  const parents = await api.get('/v1/account/parents', {
    params: new URLSearchParams({ kind, parent_id: id }),
    schema: z.array(PerpsRetailParentSchema),
  });
  const [parent, duplicate] = parents.filter((row) => row.parent_id === id);
  if (duplicate)
    throw new UnexpectedResponseError(
      'Perps returned an ambiguous strategy parent ID.',
    );
  if (!parent)
    throw new RequestRejectedError('Perps strategy parent was not found.', {
      status: 404,
    });
  return parent;
}
export async function cancelRetailChase(
  api: ServiceClient,
  request: CancelPerpsChaseRequest,
) {
  const input = parseUserInput(request, CancelPerpsChaseRequestSchema);
  const parent = await fetchParent(api, 'chase', input.chaseId);
  const receipt = await api.del('/v1/trade/chases', {
    retry: false,
    schema: PerpsRetailReceiptSchema,
    json: {
      iid: parent.market,
      chid: input.chaseId,
      exp: input.expiresAt?.toString(),
    },
  });
  if (!receipt.ok)
    throw new RequestRejectedError(receipt.code, { status: 200 });
}

export async function controlRetailTwap(
  api: ServiceClient,
  request: PausePerpsTwapRequest,
  action: 'pause' | 'resume' | 'cancel',
) {
  const input = parseUserInput(request, TwapIdentityRequestSchema);
  const parent = await fetchParent(api, 'twap', input.twapId);
  const cancel = action === 'cancel';
  const body = cancel
    ? { market_id: parent.market, parent_id: input.twapId }
    : {
        market_id: parent.market,
        target_parent_id: input.twapId,
        side: parent.side,
        client_order_id: randomClientOrderId(),
        action: action === 'pause' ? 2 : 3,
      };
  const receipt = await api.post(
    cancel ? '/v1/orders/cancel-parent' : '/v1/orders/twap',
    {
      retry: false,
      schema: PerpsRetailReceiptSchema,
      json: { ...body, exp: input.expiresAt?.toString() },
    },
  );
  if (!receipt.ok)
    throw new RequestRejectedError(receipt.code, { status: 200 });
}

function displayUnits(atoms: string, decimals: number) {
  const digits = atoms.padStart(decimals + 1, '0');
  if (!decimals) return digits;
  const fraction = digits.slice(-decimals).replace(/0+$/, '');
  const whole = digits.slice(0, -decimals);
  return fraction ? `${whole}.${fraction}` : whole;
}

export async function fetchRetailTwaps(
  api: ServiceClient,
  resolveInstrument: (
    id: number,
  ) => Promise<Pick<PerpsInstrument, 'priceDecimals' | 'quantityDecimals'>>,
) {
  const parents = await api.get('/v1/account/parents', {
    params: new URLSearchParams({ kind: 'twap' }),
    schema: z.array(PerpsRetailTwapParentSchema),
  });
  const active = parents.filter((parent) => parent.status === 'open');
  const instruments = new Map(
    await Promise.all(
      [...new Set(active.map((p) => p.market))].map(
        async (id) => [id, await resolveInstrument(id)] as const,
      ),
    ),
  );
  return active.map((parent) => {
    const terms = parent.execution;
    const progress = parent.twap;
    const market = instruments.get(parent.market);
    if (!terms || !progress || !market)
      throw new UnexpectedResponseError(
        'Perps did not return complete active TWAP terms.',
      );
    const start = BigInt(progress.start_at_ns);
    const duration = BigInt(progress.duration_ns);
    const milliseconds = (ns: bigint) => Number(ns / 1000000n);
    const coid = parent.client_order_id
      ?.map((byte) => byte.toString(16).padStart(2, '0'))
      .join('');
    return PerpsTwapSchema.parse({
      twid: parent.parent_id,
      iid: parent.market,
      buy: parent.side === 'buy',
      qty: displayUnits(parent.total, market.quantityDecimals),
      fill: displayUnits(parent.filled, market.quantityDecimals),
      dur: milliseconds(duration),
      ivl: milliseconds(BigInt(terms.twap.interval_ns)),
      rnd: progress.randomized,
      ro: terms.reduce_only,
      slip_bps: terms.slip_bps,
      min_px: displayUnits(progress.min_price_ticks, market.priceDecimals),
      max_px: displayUnits(progress.max_price_ticks, market.priceDecimals),
      st: progress.paused ? 'paused' : 'running',
      slices: progress.slices_sent,
      slice_count: progress.slice_count,
      sts: milliseconds(start),
      ets: milliseconds(start + duration),
      cts:
        parent.created_at_ns == null
          ? undefined
          : milliseconds(BigInt(parent.created_at_ns)),
      oid: progress.bound_child_id ?? undefined,
      coid: progress.source_client_order_id ?? coid,
    });
  });
}
