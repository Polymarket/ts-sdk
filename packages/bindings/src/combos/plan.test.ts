import { expectEvmAddress } from '@polymarket/types';
import { describe, expect, it } from 'vitest';
import {
  CollateralReturnPlanResponseSchema,
  DirectionalCollateralReturnPlanResponseSchema,
} from './plan';

const PLAN_HASH = `0x${'ab'.repeat(32)}`;
const WALLET = expectEvmAddress('0x2222222222222222222222222222222222222222');
const ROUTER_DATA = '0xdeadbeef';
type PlanWireOperation = {
  kind: string;
  condition_id?: string;
  event_id?: string;
  position_id?: string;
  condition_index?: number;
  amount: string;
};

const planWire = {
  plan_hash: PLAN_HASH,
  chain_id: 137,
  wallet: WALLET,
  block_number: '74000000',
  starting_pusd: '123.456789',
  net_pusd_out: '1.000000',
  final_pusd: '124.456789',
  operations: [
    {
      // The wire pads bytes31 condition IDs to 32 bytes.
      kind: 'merge',
      condition_id: `0x03${'ab'.repeat(29)}0100`,
      amount: '1000000',
    },
    {
      kind: 'extract',
      position_id: '123',
      condition_index: 2,
      amount: '500000',
    },
  ] as PlanWireOperation[],
  operation_count: 2,
  truncated: true,
  estimated_cost: 1240,
  required_pusd_input: '0.000000',
  required_positions: [{ position_id: '123', amount: '2000000' }],
  position_summary: {
    consumed: [{ position_id: '123', amount: '2000000' }],
    created: [{ position_id: '456', amount: '1500000' }],
  },
  candidate_position_ids: ['123'],
  router_call: {
    to: expectEvmAddress('0x5555555555555555555555555555555555555555'),
    data: ROUTER_DATA,
  },
};

describe('collateral return plan parsing', () => {
  it('normalizes padded condition IDs, base-unit amounts and the block number', () => {
    const plan = CollateralReturnPlanResponseSchema.parse(planWire);
    expect(plan.planHash).toBe(PLAN_HASH);
    expect(plan.blockNumber).toBe(74000000n);
    expect(plan.netPusdOut).toBe('1.000000');
    expect(plan.requiredPositions).toEqual([
      { positionId: '123', amount: '2' },
    ]);
    expect(plan.operations[0]).toMatchObject({
      kind: 'merge',
      conditionId: `0x03${'ab'.repeat(29)}01`,
      amount: '1',
    });
    expect(plan.routerCall).toEqual({
      to: planWire.router_call.to,
      data: ROUTER_DATA,
    });
  });
  it('keeps operation kinds introduced after the SDK release', () => {
    expect(
      CollateralReturnPlanResponseSchema.parse({
        ...planWire,
        operations: [{ kind: 'not_yet_known_kind', amount: '1000000' }],
      }).operations[0]?.kind,
    ).toBe('not_yet_known_kind');
  });
});
const DIRECTIONAL_EVENT_ID =
  '0x044f3ac2e5a585735d4292855e9eb6b238000600000000000000000000';
const MERGE_TRANSACTION_HASH = `0x${'cd'.repeat(32)}`;

const directionalSplitPlanWire = {
  plan_hash: PLAN_HASH,
  chain_id: 137,
  wallet: WALLET,
  scope: 'directional_split',
  block_number: '74000000',
  starting_pusd: '10.000000',
  net_pusd_out: '-2.000000',
  final_pusd: '8.000000',
  operations: [
    {
      kind: 'split_directional',
      // The wire pads the bytes29 event ID to 32 bytes.
      event_id: `${DIRECTIONAL_EVENT_ID}000000`,
      low_line: 1,
      high_line: 2,
      amount: '2000000',
      pusd_out: '0',
      pusd_in: '2000000',
      source_merge: {
        transaction_hash: MERGE_TRANSACTION_HASH,
        log_index: 3,
        original_amount: '5000000',
        outstanding_amount: '2000000',
      },
    },
  ],
  operation_count: 1,
  truncated: false,
  estimated_cost: 175000,
  required_pusd_input: '2.000000',
  required_positions: [],
  position_summary: { consumed: [], created: [] },
  candidate_position_ids: [],
  router_calls: [
    { to: planWire.router_call.to, data: ROUTER_DATA },
    { to: planWire.router_call.to, data: '0xfeedface' },
  ],
};

const directionalReturnPlanWire = {
  ...directionalSplitPlanWire,
  scope: 'directional',
  net_pusd_out: '2.000000',
  final_pusd: '12.000000',
  operations: [
    {
      kind: 'merge_directional',
      event_id: `${DIRECTIONAL_EVENT_ID}000000`,
      low_line: 1,
      high_line: 2,
      amount: '2000000',
      pusd_out: '2000000',
    },
  ],
  required_pusd_input: '0.000000',
};

describe('directional plans', () => {
  it('normalizes directional merge lines, event and output', () => {
    const plan = DirectionalCollateralReturnPlanResponseSchema.parse(
      directionalReturnPlanWire,
    );
    expect(plan.scope).toBe('directional');
    expect(plan.operations[0]).toMatchObject({
      eventId: DIRECTIONAL_EVENT_ID,
      lowLine: 1,
      highLine: 2,
      pusdOut: '2',
    });
  });
  it('preserves split provenance, signed output and call order', () => {
    const plan = DirectionalCollateralReturnPlanResponseSchema.parse(
      directionalSplitPlanWire,
    );
    expect(plan.scope).toBe('directional_split');
    expect(plan.routerCalls.map((call) => call.data)).toEqual([
      ROUTER_DATA,
      '0xfeedface',
    ]);
    expect(plan.netPusdOut).toBe('-2.000000');
    expect(plan.operations[0]).toMatchObject({
      eventId: DIRECTIONAL_EVENT_ID,
      amount: '2',
      pusdIn: '2',
      sourceMerge: {
        transactionHash: MERGE_TRANSACTION_HASH,
        logIndex: 3,
        originalAmount: '5',
        outstandingAmount: '2',
      },
    });
  });
});
