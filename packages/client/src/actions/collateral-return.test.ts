import { WalletType } from '@polymarket/bindings/gamma';
import { expectEvmAddress, type HexString } from '@polymarket/types';
import { describe, expect, it, type MockInstance, vi } from 'vitest';
import { encodeProxyCall } from '../abis';
import type { BaseSecureClient } from '../clients';
import { forkEnvironmentConfig, production } from '../environments';
import { RequestRejectedError, UserInputError } from '../errors';
import { ServiceClient } from '../ServiceClient';
import type { Signer } from '../types';
import { SignerType } from '../wallet';
import {
  CollateralReturnScope,
  executePlan,
  planCollateralReturn,
  planDirectionalSplit,
} from './collateral-return';

const SIGNER = expectEvmAddress('0x1111111111111111111111111111111111111111');
const WALLET = expectEvmAddress('0x2222222222222222222222222222222222222222');
const RELAY = expectEvmAddress('0x3333333333333333333333333333333333333333');
const SIGNATURE = `0x${'11'.repeat(65)}`;
const PLAN_HASH = `0x${'ab'.repeat(32)}`;
const ROUTER_DATA = '0xdeadbeef';

const environment = forkEnvironmentConfig({
  name: 'test',
  relayerPollFrequencyMs: 0,
});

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
    to: production.contracts.protocolV2Router,
    data: ROUTER_DATA,
  },
};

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
    { to: production.contracts.protocolV2Router, data: ROUTER_DATA },
    { to: production.contracts.protocolV2Router, data: '0xfeedface' },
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

const SUBMIT_PATHS = [
  '/v1/wallets/collateral-return/submit',
  '/v1/wallets/positions/plan/submit',
];

const executeParamsWire = { address: RELAY, nonce: '7' };
const submitResponseWire = {
  state: 'STATE_NEW',
  transactionHash: null,
  transactionID: 'tx-1',
};

describe('planCollateralReturn', () => {
  it('parses the plan response', async () => {
    const { client } = createClient();

    const plan = await planCollateralReturn(client);

    expect(plan.planHash).toBe(PLAN_HASH);
    expect(plan.blockNumber).toBe(74000000n);
    expect(plan.netPusdOut).toBe('1.000000');
    expect(plan.requiredPositions).toEqual([
      { positionId: '123', amount: '2' },
    ]);
    // Wire condition IDs arrive padded to 32 bytes and amounts in base units.
    expect(plan.operations[0]).toMatchObject({
      kind: 'merge',
      conditionId: `0x03${'ab'.repeat(29)}01`,
      amount: '1',
    });
    expect(plan.routerCall).toEqual({
      to: production.contracts.protocolV2Router,
      data: ROUTER_DATA,
    });
  });

  it('passes unknown operation kinds through', async () => {
    const { client } = createClient({
      planOverrides: {
        operations: [{ kind: 'not_yet_known_kind', amount: '1000000' }],
      },
    });

    const plan = await planCollateralReturn(client);

    expect(plan.operations[0]?.kind).toBe('not_yet_known_kind');
  });

  it('rejects EOA-bound accounts', async () => {
    const { client } = createClient({ walletType: WalletType.EOA });

    await expect(planCollateralReturn(client)).rejects.toThrow(
      /Deposit Wallet, Safe Wallet, and Proxy Wallet accounts/,
    );
  });
});

describe('executePlan', () => {
  it('signs and submits the planned router call', async () => {
    const { client, collateralReturnPost, signTypedData } = createClient();
    const plan = await planCollateralReturn(client);

    const handle = await executePlan(client, { plan });

    expect(handle.transactionId).toBe('tx-1');
    expect(signTypedData).toHaveBeenCalledTimes(1);
    expect(submitPaths(collateralReturnPost)).toEqual([
      '/v1/wallets/collateral-return/submit',
    ]);
    expect(findSubmitPayload(collateralReturnPost)).toMatchObject({
      plan_hash: PLAN_HASH,
      envelope: {
        type: 'WALLET',
        depositWalletParams: {
          calls: [
            {
              target: production.contracts.protocolV2Router,
              value: '0',
              data: ROUTER_DATA,
            },
          ],
        },
      },
    });
  });

  it('rejects EOA-bound accounts', async () => {
    const { client } = createClient();
    const plan = await planCollateralReturn(client);
    const { client: eoaClient } = createClient({ walletType: WalletType.EOA });

    await expect(executePlan(eoaClient, { plan })).rejects.toThrow(
      /Deposit Wallet, Safe Wallet, and Proxy Wallet accounts/,
    );
  });

  it('submits a Safe envelope carrying the router call for Safe accounts', async () => {
    const { client, collateralReturnPost, signMessage } = createClient({
      walletType: WalletType.GNOSIS_SAFE,
    });
    const plan = await planCollateralReturn(client);

    const handle = await executePlan(client, { plan });

    expect(handle.transactionId).toBe('tx-1');
    expect(signMessage).toHaveBeenCalledTimes(1);
    expect(findSubmitPayload(collateralReturnPost)).toMatchObject({
      plan_hash: PLAN_HASH,
      envelope: {
        type: 'SAFE',
        to: production.contracts.protocolV2Router,
        data: ROUTER_DATA,
      },
    });
  });

  it('submits a Proxy envelope wrapping the router call for proxy accounts', async () => {
    const { client, collateralReturnPost, signMessage } = createClient({
      walletType: WalletType.POLY_PROXY,
    });
    const plan = await planCollateralReturn(client);

    const handle = await executePlan(client, { plan });

    expect(handle.transactionId).toBe('tx-1');
    expect(signMessage).toHaveBeenCalledTimes(1);
    expect(findSubmitPayload(collateralReturnPost)).toMatchObject({
      plan_hash: PLAN_HASH,
      envelope: {
        type: 'PROXY',
        data: encodeProxyCall([
          {
            data: ROUTER_DATA as HexString,
            to: production.contracts.protocolV2Router,
            value: 0n,
          },
        ]),
      },
    });
  });

  it('rejects a plan created for a different wallet', async () => {
    const { client } = createClient();
    const plan = await planCollateralReturn(client);

    await expect(
      executePlan(client, {
        plan: { ...plan, wallet: SIGNER },
      }),
    ).rejects.toThrow(UserInputError);
  });

  it('rejects a plan created for a different chain', async () => {
    const { client } = createClient();
    const plan = await planCollateralReturn(client);

    await expect(
      executePlan(client, {
        plan: { ...plan, chainId: 80002 },
      }),
    ).rejects.toThrow(UserInputError);
  });

  it('does not retry plan rejections', async () => {
    const { client, collateralReturnPost } = createClient({
      submitResults: [
        new RequestRejectedError(
          'fresh plan required: router inputs do not match the current program',
          { status: 409 },
        ),
      ],
    });
    const plan = await planCollateralReturn(client);

    await expect(executePlan(client, { plan })).rejects.toThrow(
      RequestRejectedError,
    );
    expect(countSubmitCalls(collateralReturnPost)).toBe(1);
  });

  it('re-signs and resubmits after a transient relayer rejection', async () => {
    const { client, collateralReturnPost, signTypedData } = createClient({
      submitResults: [
        new RequestRejectedError(
          'wallet busy: another active action is in flight',
          { status: 400 },
        ),
        jsonResponse(submitResponseWire),
      ],
    });
    const plan = await planCollateralReturn(client);

    const handle = await executePlan(client, { plan });

    expect(handle.transactionId).toBe('tx-1');
    expect(signTypedData).toHaveBeenCalledTimes(2);
    expect(countSubmitCalls(collateralReturnPost)).toBe(2);
  });

  it('re-signs with the nonce from a submit nonce rejection and resubmits once', async () => {
    const { client, collateralReturnPost } = createClient({
      submitResults: [
        new RequestRejectedError(
          'batch nonce 7 does not match on-chain nonce 9 (https://combos-rfq-collateral-return.polymarket.com/v1/collateral-return/submit)',
          { status: 400 },
        ),
        jsonResponse(submitResponseWire),
      ],
    });
    const plan = await planCollateralReturn(client);

    const handle = await executePlan(client, { plan });

    expect(handle.transactionId).toBe('tx-1');
    const payloads = submitPayloads(collateralReturnPost);
    expect(payloads).toHaveLength(2);
    expect(payloads[1]).toMatchObject({ envelope: { nonce: '9' } });
  });
});

describe('planCollateralReturn with the directional scope', () => {
  it('requests a collateral return on the positions plan route', async () => {
    const { client, planRequests } = createClient();

    const plan = await planCollateralReturn(client, { scope: 'directional' });

    expect(planRequests).toEqual([
      {
        path: '/v1/wallets/positions/plan',
        body: {
          wallet: WALLET,
          operation: 'collateral_return',
          scope: 'directional',
        },
      },
    ]);
    expect(plan.scope).toBe(CollateralReturnScope.Directional);
    expect(plan.operations[0]).toMatchObject({
      eventId: DIRECTIONAL_EVENT_ID,
      lowLine: 1,
      highLine: 2,
      pusdOut: '2',
    });
  });

  it('keeps Combo plans on the collateral return route', async () => {
    const { client, planRequests } = createClient();

    await planCollateralReturn(client);

    expect(planRequests).toEqual([
      { path: '/v1/wallets/collateral-return/plan', body: { wallet: WALLET } },
    ]);
  });
});

describe('planDirectionalSplit', () => {
  it('requests a split on the positions plan route', async () => {
    const { client, planRequests } = createClient();

    const plan = await planDirectionalSplit(client, {
      maxSpend: 2.5,
      // Threshold line 1 of the event.
      conditionId: `${DIRECTIONAL_EVENT_ID}8001`,
    });

    expect(planRequests).toEqual([
      {
        path: '/v1/wallets/positions/plan',
        body: {
          wallet: WALLET,
          operation: 'split',
          scope: 'directional',
          max_pusd_input: '2.5',
          event_id: `${DIRECTIONAL_EVENT_ID}000000`,
        },
      },
    ]);
    expect(plan.scope).toBe(CollateralReturnScope.DirectionalSplit);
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

  it('submits every call of the plan with its scope', async () => {
    const { client, collateralReturnPost, signTypedData } = createClient();
    const plan = await planDirectionalSplit(client, { maxSpend: 2.5 });

    await executePlan(client, { plan });

    expect(signTypedData).toHaveBeenCalledTimes(1);
    expect(submitPaths(collateralReturnPost)).toEqual([
      '/v1/wallets/positions/plan/submit',
    ]);
    expect(findSubmitPayload(collateralReturnPost)).toMatchObject({
      plan_hash: PLAN_HASH,
      scope: 'directional_split',
      envelope: {
        depositWalletParams: {
          calls: [{ data: ROUTER_DATA }, { data: '0xfeedface' }],
        },
      },
    });
  });
});

type CreateClientOptions = {
  walletType?: WalletType;
  planOverrides?: Partial<typeof planWire>;
  submitResults?: Array<Response | RequestRejectedError>;
};

function createClient(options: CreateClientOptions = {}) {
  const plan = { ...planWire, ...options.planOverrides };
  const submitQueue = [...(options.submitResults ?? [])];

  const planRequests: Array<{ path: string; body: unknown }> = [];

  const collateralReturnService = new ServiceClient({
    root: 'https://collateral-return.test',
    fetch: async (input) => {
      const request = new Request(input);
      if (request.method === 'GET') return jsonResponse(executeParamsWire);
      const path = new URL(request.url).pathname;
      switch (path) {
        case '/v1/wallets/collateral-return/plan':
          planRequests.push({ path, body: await request.json() });
          return jsonResponse(plan);
        case '/v1/wallets/positions/plan': {
          const body = (await request.json()) as { operation: string };
          planRequests.push({ path, body });
          return jsonResponse(
            body.operation === 'split'
              ? directionalSplitPlanWire
              : directionalReturnPlanWire,
          );
        }
        case '/v1/wallets/collateral-return/submit':
        case '/v1/wallets/positions/plan/submit': {
          const result =
            submitQueue.shift() ?? jsonResponse(submitResponseWire);
          if (result instanceof Error) throw result;
          return result;
        }
        default:
          throw new Error(`Unexpected request to ${path}`);
      }
    },
  });
  const collateralReturnPost = vi.spyOn(collateralReturnService, 'post');
  const ethEstimateGas = vi.fn(async () => 500_000n);
  const signTypedData = vi.fn(async () => SIGNATURE);
  const signMessage = vi.fn(async () => SIGNATURE);

  const signer = {
    getAddress: async () => SIGNER,
    signMessage,
    signTypedData,
    sendTransaction: vi.fn(),
  } as unknown as Signer;

  const client = {
    isSecureClient: () => false,
    account: {
      signer: SIGNER,
      signerType: SignerType.OWNER,
      wallet: WALLET,
      walletType: options.walletType ?? WalletType.DEPOSIT_WALLET,
    },
    predictions: collateralReturnService,
    environment,
    rpc: { ethEstimateGas },
    signer,
  } as unknown as BaseSecureClient;

  return {
    client,
    collateralReturnPost,
    planRequests,
    signMessage,
    signTypedData,
  };
}

function findSubmitPayload(collateralReturnPost: MockInstance): unknown {
  const submitCall = collateralReturnPost.mock.calls.find(([path]) =>
    SUBMIT_PATHS.includes(path),
  );
  expect(submitCall).toBeDefined();

  return (submitCall?.[1] as { json?: unknown } | undefined)?.json;
}

function submitPaths(collateralReturnPost: MockInstance): unknown[] {
  return collateralReturnPost.mock.calls
    .map(([path]) => path)
    .filter((path) => SUBMIT_PATHS.includes(path));
}

function countSubmitCalls(collateralReturnPost: MockInstance): number {
  return collateralReturnPost.mock.calls.filter(([path]) =>
    SUBMIT_PATHS.includes(path),
  ).length;
}

function submitPayloads(collateralReturnPost: MockInstance): unknown[] {
  return collateralReturnPost.mock.calls
    .filter(([path]) => SUBMIT_PATHS.includes(path))
    .map(([, options]) => (options as { json?: unknown } | undefined)?.json);
}

function jsonResponse(payload: unknown): Response {
  return new Response(JSON.stringify(payload), {
    headers: { 'content-type': 'application/json' },
  });
}
