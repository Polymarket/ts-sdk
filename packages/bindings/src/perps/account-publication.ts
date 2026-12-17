import { z } from 'zod';
import { EpochMillisecondsSchema } from '../shared';
import type { PerpsSessionEvent } from '../subscriptions/perps';
import {
  PerpsAccountFundingPaymentSchema,
  PerpsBalanceSchema,
  PerpsPortfolioSchema,
} from './account';
import { PerpsOrderIdSchema, PerpsUint64Schema } from './common';
import { PerpsWithdrawalUpdateSchema } from './funds';
import { PerpsAccountFillSchema, PerpsOrderSchema } from './orders';
import {
  PerpsAccountDepositChangeSchema,
  type PerpsAccountPublication,
} from './push';

const fields = z.record(z.string(), z.unknown());
const rows = z.array(fields);
const legStates = {
  waiting_parent: 'untriggered',
  armed: 'armed',
  child_pending: 'activated',
  child_resting: 'activated',
  consumed: 'activated',
  cancelled: 'cancelled',
  expired: 'expired',
} as const;
const legSchema = z.object({
  market: z.uint32(),
  leg_id: PerpsOrderIdSchema,
  state: z.enum(Object.keys(legStates) as (keyof typeof legStates)[]),
});

function portfolio(source: unknown, timestamp: number) {
  const p = fields.parse(source);
  const positions = rows.parse(p.positions);
  if (
    p.fee_tier === null ||
    positions.some(
      (pos) =>
        pos.adl_index === null ||
        pos.liquidation_price === null ||
        pos.accumulated_funding === null ||
        pos.leverage === null ||
        pos.symbol === null,
    )
  )
    return undefined;
  return PerpsPortfolioSchema.parse({
    ...p,
    timestamp,
    positions: positions.map((pos) => ({
      ...pos,
      instrument_id: pos.market,
      cumulative_funding: pos.accumulated_funding,
    })),
    margin: {
      total_account_value: p.equity,
      available_order_margin: p.available_order_margin,
      total_initial_margin: p.initial_margin,
      total_maintenance_margin: p.maintenance_margin,
      total_position_value: p.total_position_value,
    },
  });
}

/** @experimental This API may change in a breaking way in any release, including patch releases. */
export function accountPublicationEvents(
  frame: PerpsAccountPublication,
): PerpsSessionEvent[] {
  const result: PerpsSessionEvent[] = [];
  const timestamp = EpochMillisecondsSchema.parse(frame.timestamp);
  const meta = {
    timestamp,
    eventTimestamp: timestamp || null,
    sequence: frame.seq,
  };
  function emitPortfolio(raw: unknown) {
    const payload = portfolio(raw, timestamp);
    if (payload)
      result.push({
        ...meta,
        type: 'portfolio',
        channel: 'portfolio',
        payload,
      });
    else
      result.push({
        type: 'resync',
        channel: 'portfolio',
        reason: 'sequence_gap',
      });
  }
  function emitLeg(raw: unknown) {
    const leg = legSchema.parse(raw);
    result.push({
      ...meta,
      type: 'tpsl',
      channel: `tpsl::${leg.market}`,
      payload: {
        orderId: leg.leg_id,
        status: legStates[leg.state],
        reason: undefined,
      },
    });
  }
  if (frame.delivery === 'snapshot') {
    for (const order of rows.parse(frame.orders))
      result.push({
        ...meta,
        type: 'order',
        channel: 'orders',
        payload: PerpsOrderSchema.parse(order),
      });
    for (const balance of rows.parse(frame.balances)) {
      if (
        balance.symbol == null ||
        balance.balance == null ||
        balance.value == null
      ) {
        result.push({
          type: 'resync',
          reason: 'sequence_gap',
          channel: 'balances',
        });
        continue;
      }
      result.push({
        ...meta,
        type: 'balance',
        channel: 'balances',
        payload: PerpsBalanceSchema.parse({
          ...balance,
          asset: balance.symbol,
        }),
      });
    }
    for (const leg of rows.parse(frame.protection_legs ?? [])) emitLeg(leg);
    if (frame.portfolio) emitPortfolio(frame.portfolio);
  }
  for (const change of frame.changes ?? []) {
    switch (change.family) {
      case 'order':
        result.push({
          ...meta,
          type: 'order',
          channel: 'orders',
          payload: PerpsOrderSchema.parse(change.facts),
        });
        break;
      case 'fill': {
        const facts = fields.parse(change.facts);
        const f = PerpsAccountFillSchema.parse({
          ...facts,
          instrument_id: facts.market,
          builder: facts.builder ?? undefined,
          hash: facts.hash ?? undefined,
        });
        result.push({
          ...meta,
          type: 'fill',
          channel: 'fills',
          payload: [
            {
              ...f,
              clientOrderId:
                z.string().nullish().parse(facts.client_order_id) ?? undefined,
            },
          ],
        });
        break;
      }
      case 'deposit':
        if (change.status === 'confirmed' && change.amount == null) {
          result.push({
            type: 'resync',
            channel: 'deposits',
            reason: 'sequence_gap',
          });
          break;
        }
        result.push({
          ...meta,
          type: 'deposit',
          channel: 'deposits',
          payload: PerpsAccountDepositChangeSchema.parse(change),
        });
        break;
      case 'withdrawal': {
        const row = fields.parse(change);
        if (row.amount == null || row.fee == null) {
          result.push({
            type: 'resync',
            reason: 'sequence_gap',
            channel: 'withdrawals',
          });
          break;
        }
        result.push({
          ...meta,
          type: 'withdrawal',
          channel: 'withdrawals',
          payload: PerpsWithdrawalUpdateSchema.parse({
            ...row,
            asset: row.asset ?? row.token,
            hash: row.hash ?? undefined,
          }),
        });
        break;
      }
      case 'protection':
        emitLeg(change.facts);
        break;
      case 'portfolio':
        emitPortfolio(change.facts);
        break;
      case 'funding': {
        const f = fields.parse(change.facts);
        const ms = Number(
          BigInt(PerpsUint64Schema.parse(f.timestamp_ns)) / 1000000n,
        );
        result.push({
          ...meta,
          type: 'funding',
          channel: 'funding',
          payload: PerpsAccountFundingPaymentSchema.parse({
            id: f.receipt_id,
            instrument_id: f.market_id,
            size: f.position_size,
            funding_rate: f.effective_funding_rate,
            funding_asset: f.funding_asset,
            funding: f.funding_payment,
            timestamp: ms,
          }),
        });
        break;
      }
    }
  }
  return result;
}
