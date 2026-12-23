import { DirectionalConditionIdSchema } from '@polymarket/bindings/protocol';
import {
  ActivityType,
  CollateralReturnKnownOperationKind,
  MarketInstrumentKind,
  type PositionId,
  ProtocolVersion,
  type PublicClient,
  type SecureClient,
  type TransactionHandle,
} from '@polymarket/client';
import { vi } from 'vitest';
import {
  decodeErc20BalanceOfResult,
  decodeErc1155BalanceOfBatchResult,
  erc20BalanceOfCall,
  erc1155BalanceOfBatchCall,
  routerSplitDirectionalCall,
} from '../../src/abis';
import {
  deriveBucketYesPositionId,
  deriveOutcomePositionId,
  directionalEventIdOf,
} from '../../src/protocol';
import { describe, expect, it, runMeteredTests } from './fixtures';

const amount = 1_000_000n; // 1 pUSD per threshold

describe.runIf(runMeteredTests)('Directional round trip', () => {
  it('merges, plans a split and splits a threshold pair', {
    timeout: 600_000,
  }, async ({
    publicClient,
    secureClientWithDepositWallet: client,
    skip,
    annotate,
  }) => {
    const pair = await findUnusedPair(publicClient, client);
    if (!pair)
      return skip(
        'No active directional pair with empty wallet balances found',
      );
    const { low, high, eventId, ids, bucketIds } = pair;
    const abovePositionId = ids[0];
    const belowPositionId = ids[3];
    const request = { abovePositionId, belowPositionId, amount };
    annotate(
      `Directional event ${eventId}, lines ${low.line} and ${high.line}`,
    );

    const contracts = client.environment.contracts;
    const collateral = decodeErc20BalanceOfResult(
      await client.rpc.ethCall(
        erc20BalanceOfCall(contracts.collateralToken, client.account.wallet),
      ),
    );
    expect(
      collateral,
      'The round trip requires 2 pUSD before the first split',
    ).toBeGreaterThanOrEqual(2n * amount);
    await client.setupTradingApprovals();
    // A failed submit or wait may still settle. Never issue compensating
    // transactions while the outcome of a previous write is unknown.
    let pending = false;
    async function settle(transaction: Promise<TransactionHandle>) {
      pending = true;
      const result = await (await transaction).wait();
      pending = false;
      return result;
    }
    const opened: string[] = [];
    let merged = false;
    try {
      for (const { conditionId } of [low, high]) {
        await settle(client.splitPosition({ conditionId, amount }));
        opened.push(conditionId);
      }
      const outcome = await settle(client.mergePositions(request));
      merged = true;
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

      const plan = await client.planDirectionalSplit({
        maxSpend: 1,
        conditionId: low.conditionId,
      });
      expect(plan.operations).toHaveLength(1);
      expect(plan.operations[0]).toMatchObject({
        kind: CollateralReturnKnownOperationKind.SplitDirectional,
        eventId,
        lowLine: low.line,
        highLine: high.line,
        amount: '1',
        sourceMerge: { transactionHash: outcome.transactionHash },
      });
      const expected = routerSplitDirectionalCall(
        contracts.protocolV2Router,
        eventId,
        low.line,
        high.line,
        amount,
      );
      expect(plan.routerCalls).toHaveLength(1);
      expect(plan.routerCalls[0]?.data.toLowerCase()).toBe(
        expected.data.toLowerCase(),
      );
      expect(Number(plan.requiredPusdInput)).toBe(1);
      const execution = await settle(client.executePlan({ plan }));
      merged = false;
      annotate(`Split plan: ${execution.transactionHash}`);
      expect(await balances(client, ids)).toEqual([
        amount,
        amount,
        amount,
        amount,
      ]);

      await settle(client.mergePositions(request));
      merged = true;
      expect(await balances(client, ids)).toEqual([0n, amount, amount, 0n]);
      await settle(client.splitPosition(request));
      merged = false;
      expect(await balances(client, ids)).toEqual([
        amount,
        amount,
        amount,
        amount,
      ]);
    } finally {
      if (!pending) {
        // Restore the pair even if the activity or plan assertions failed.
        if (merged) await settle(client.splitPosition(request));
        for (const conditionId of opened) {
          await settle(client.mergePositions({ conditionId, amount }));
        }
      }
    }
    const allIds = [...ids, ...bucketIds];
    expect(await balances(client, allIds)).toEqual(allIds.map(() => 0n));
  });
});

// Gamma exposes moduleType on results only. Start with weather, then
// search the broader V2 catalog without scanning it unboundedly in CI.
async function findUnusedPair(
  publicClient: PublicClient,
  client: SecureClient,
) {
  for (const filter of [{ tagSlug: 'weather' }, {}]) {
    let pages = 0;
    for await (const page of publicClient.listEvents({
      ...filter,
      version: ProtocolVersion.V2,
      closed: false,
      pageSize: 100,
    })) {
      for (const event of page.items) {
        if (event.moduleType !== 'directional') continue;
        const thresholds = event.markets
          .flatMap(({ instrument, state, conditionId }) => {
            if (
              instrument?.kind !== MarketInstrumentKind.Threshold ||
              !state.active ||
              state.closed ||
              !state.acceptingOrders ||
              !state.endDate ||
              Date.parse(state.endDate) < Date.now() + 60 * 60 * 1000
            )
              return [];
            const id = DirectionalConditionIdSchema.parse(conditionId);
            expect(Number.parseInt(id.slice(-4), 16)).toBe(
              0x8000 | instrument.index,
            );
            return [{ line: instrument.index, conditionId: id }];
          })
          .sort((a, b) => a.line - b.line);
        for (const [index, low] of thresholds.entries()) {
          const high = thresholds[index + 1];
          // The merge mints one YES per intervening bucket. Prefer small ranges.
          if (!high || high.line <= low.line || high.line - low.line > 8)
            continue;
          const eventId = directionalEventIdOf(low.conditionId);
          expect(directionalEventIdOf(high.conditionId)).toBe(eventId);
          const ids = [
            deriveOutcomePositionId(low.conditionId, 0),
            deriveOutcomePositionId(low.conditionId, 1),
            deriveOutcomePositionId(high.conditionId, 0),
            deriveOutcomePositionId(high.conditionId, 1),
          ] as const;
          const bucketIds = Array.from(
            { length: high.line - low.line },
            (_, offset) =>
              deriveBucketYesPositionId(eventId, low.line + offset),
          );
          const allIds = [...ids, ...bucketIds];
          const held = await balances(client, allIds);
          expect(held).toHaveLength(allIds.length);
          if (held.every((value) => value === 0n))
            return { eventId, low, high, ids, bucketIds };
        }
      }
      if (++pages === 3) break;
    }
  }
  return undefined;
}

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
