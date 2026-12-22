import {
  ActivityType,
  type PositionId,
  production,
  type SecureClient,
} from '@polymarket/client';
import { vi } from 'vitest';
import {
  decodeErc1155BalanceOfBatchResult,
  erc1155BalanceOfBatchCall,
} from '../../src/abis';
import { describe, environment, expect, it, runMeteredTests } from './fixtures';

const runDirectionalTests =
  runMeteredTests &&
  new URL(environment.predictions.rest).hostname !==
    new URL(production.predictions.rest).hostname &&
  environment.rpc !== production.rpc;

const amount = 1_000_000n;
const eventId = process.env.POLYMARKET_DCR_EVENT_ID?.slice(0, 60).toLowerCase();
const lowLine = 1;
const highLine = 2;

// Threshold conditions set the high bit of their uint16 descriptor.
function thresholdConditionId(event: string, line: number): string {
  return `${event}${(0x8000 | line).toString(16).padStart(4, '0')}`;
}

function positionId(conditionId: string, outcomeIndex: 0 | 1): PositionId {
  return (
    BigInt(`${conditionId}00`) | BigInt(outcomeIndex)
  ).toString() as PositionId;
}

// One pair requires at least three buckets. Use a dedicated funded staging
// Deposit Wallet that holds none of this event's positions.
describe.runIf(runDirectionalTests)('Directional staging round trip', () => {
  it('merges, plans a split and splits a threshold pair', {
    timeout: 600_000,
  }, async ({ secureClientWithDepositWallet: client, skip, annotate }) => {
    if (!eventId) {
      return skip('POLYMARKET_DCR_EVENT_ID is not set');
    }

    const low = thresholdConditionId(eventId, lowLine);
    const high = thresholdConditionId(eventId, highLine);
    const abovePositionId = positionId(low, 0);
    const belowPositionId = positionId(high, 1);
    const ids = [
      abovePositionId,
      positionId(low, 1),
      positionId(high, 0),
      belowPositionId,
    ];
    expect(await balances(client, ids)).toEqual([0n, 0n, 0n, 0n]);

    await client.setupTradingApprovals();
    await (await client.splitPosition({ conditionId: low, amount })).wait();
    await (await client.splitPosition({ conditionId: high, amount })).wait();

    const merge = await client.mergePositions({
      abovePositionId,
      belowPositionId,
    });
    const outcome = await merge.wait();
    annotate(`Directional merge: ${outcome.transactionHash}`);
    expect(await balances(client, ids)).toEqual([0n, amount, amount, 0n]);

    // The activity row keys `condition_id` on the 29-byte event ID.
    await vi.waitFor(
      async () => {
        const page = await client
          .listActivity({
            user: client.account.wallet,
            type: [ActivityType.DIRECTIONAL_MERGE],
          })
          .firstPage();
        expect(
          page.items.find(
            (row) => row.transactionHash === outcome.transactionHash,
          ),
        ).toMatchObject({ type: ActivityType.DIRECTIONAL_MERGE, eventId });
      },
      { timeout: 30_000, interval: 1_000 },
    );

    // Execute a server-planned split: the event's only splittable range is
    // the pair just merged, so the plan rebuilds it from pUSD and bucket YES.
    const plan = await client.planDirectionalSplit({
      maxSpend: 1,
      conditionId: low,
    });
    expect(plan.routerCalls.length).toBeGreaterThan(0);
    const execution = await client.executePlan({ plan });
    annotate(`Split plan: ${(await execution.wait()).transactionHash}`);
    expect(await balances(client, ids)).toEqual([
      amount,
      amount,
      amount,
      amount,
    ]);
    await (
      await client.mergePositions({ abovePositionId, belowPositionId })
    ).wait();
    expect(await balances(client, ids)).toEqual([0n, amount, amount, 0n]);

    await (
      await client.splitPosition({
        abovePositionId,
        belowPositionId,
        amount,
      })
    ).wait();
    expect(await balances(client, ids)).toEqual([
      amount,
      amount,
      amount,
      amount,
    ]);

    await (await client.mergePositions({ conditionId: low, amount })).wait();
    await (await client.mergePositions({ conditionId: high, amount })).wait();
    expect(await balances(client, ids)).toEqual([0n, 0n, 0n, 0n]);
  });
});

async function balances(
  client: SecureClient,
  ids: readonly PositionId[],
): Promise<readonly bigint[]> {
  return decodeErc1155BalanceOfBatchResult(
    await client.rpc.ethCall(
      erc1155BalanceOfBatchCall(
        client.environment.contracts.positionManager,
        client.account.wallet,
        ids,
      ),
    ),
  );
}
