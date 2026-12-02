import { describe, expect, it } from 'vitest';
import {
  CollateralReturnPlanResponseSchema,
  DirectionalCollateralReturnPlanResponseSchema,
} from './plan';

const eventId = '0x0400112233445566778899aabbccddeeff000400000000000000000000';
const call = {
  to: '0x1111111111111111111111111111111111111111',
  data: '0x1122',
};
const basePlan = {
  plan_hash: `0x${'ab'.repeat(32)}`,
  chain_id: 137,
  wallet: '0x2222222222222222222222222222222222222222',
  block_number: '74000000',
  starting_pusd: '25.000000',
  net_pusd_out: '0.000000',
  final_pusd: '25.000000',
  operations: [],
  operation_count: 0,
  estimated_cost: 0,
  truncated: false,
  required_pusd_input: '0.000000',
  required_positions: [],
  candidate_position_ids: [],
};

describe('collateral return plan formats', () => {
  it('keeps the existing Combo response with a single call and no scope', () => {
    const plan = CollateralReturnPlanResponseSchema.parse({
      ...basePlan,
      router_call: call,
    });
    expect(plan).not.toHaveProperty('scope');
    expect(plan.routerCall).toEqual(call);
  });

  it('preserves ordered return calls and normalizes directional redemption metadata', () => {
    const calls = [call, { ...call, data: '0x3344' }];
    const response = {
      ...basePlan,
      scope: 'directional',
      router_calls: calls,
      operation_count: 2,
      operations: [
        {
          kind: 'merge_directional',
          event_id: `${eventId}000000`,
          low_line: 1,
          high_line: 3,
          amount: '1000000',
          pusd_out: '1000000',
        },
        {
          kind: 'redeem',
          event_id: `${eventId}000000`,
          condition_id: `${eventId}000100`,
          outcome: 0,
          amount: '1000000',
          pusd_out: '125000',
        },
      ],
    };
    const plan = DirectionalCollateralReturnPlanResponseSchema.parse(response);
    expect(plan.routerCalls).toEqual(calls);
    expect(plan.operations).toMatchObject([
      {
        kind: 'merge_directional',
        eventId,
        lowLine: 1,
        highLine: 3,
        amount: '1',
        pusdOut: '1',
      },
      {
        kind: 'redeem',
        eventId,
        conditionId: `${eventId}0001`,
        outcome: 0,
        pusdOut: '0.125',
      },
    ]);
    expect(
      CollateralReturnPlanResponseSchema.safeParse({
        ...response,
        router_call: call,
      }).success,
    ).toBe(false);
  });

  it('accepts empty split plans and preserves the exact collateral spend when a split exists', () => {
    const empty = { ...basePlan, scope: 'directional_split', router_calls: [] };
    expect(
      DirectionalCollateralReturnPlanResponseSchema.parse(empty).routerCalls,
    ).toEqual([]);

    const plan = DirectionalCollateralReturnPlanResponseSchema.parse({
      ...empty,
      net_pusd_out: '-1.250001',
      required_pusd_input: '1.250001',
      final_pusd: '23.749999',
      operation_count: 1,
      router_calls: [call],
      operations: [
        {
          kind: 'split_directional',
          event_id: `${eventId}000000`,
          low_line: 1,
          high_line: 2,
          amount: '1250001',
          pusd_in: '1250001',
          pusd_out: '0',
        },
      ],
    });
    expect(plan.netPusdOut).toBe('-1.250001');
    expect(plan.requiredPusdInput).toBe('1.250001');
    expect(plan.operations[0]).toMatchObject({
      amount: '1.250001',
      pusdIn: '1.250001',
      pusdOut: '0',
    });
  });
});
