import { describe, expectTypeOf, it } from 'vitest';
import {
  type CollateralReturnPlanResponse,
  type DirectionalCollateralReturnPlanResponse,
  type DirectionalSplitPlanResponse,
  type MergeDirectionalWorkflow,
  type PrepareComposeThresholdRequest,
  type PrepareConvertPositionRequest,
  type PrepareDecomposeThresholdRequest,
  type PrepareMergeEventPositionsRequest,
  type PrepareSplitEventPositionsRequest,
  type SecureWalletActions,
  type SplitDirectionalWorkflow,
  ThresholdSide,
  type TransactionHandle,
} from '../index';

const eventId = '0x0400112233445566778899aabbccddeeff000400000000000000000000';

describe('directional public input types', () => {
  it('accepts plain protocol identifiers and separates split amounts from balance snapshots', () => {
    const plainEventId: string = eventId;
    const plainPositionId: string = '123';
    const eventMerge = {
      eventId: plainEventId,
      amount: 'max',
    } satisfies PrepareMergeEventPositionsRequest;
    const conversion = {
      positionId: plainPositionId,
      amount: 1n,
    } satisfies PrepareConvertPositionRequest;
    void eventMerge;
    void conversion;

    const invalidEventSplit = {
      eventId,
      // @ts-expect-error Splitting a complete event requires an explicit collateral amount.
      amount: 'max',
    } satisfies PrepareSplitEventPositionsRequest;
    void invalidEventSplit;
  });

  it('uses the exported threshold-side enum for both threshold operations', () => {
    expectTypeOf<PrepareDecomposeThresholdRequest>().toEqualTypeOf<PrepareComposeThresholdRequest>();
    const compose = {
      eventId,
      line: 2,
      side: ThresholdSide.Above,
      amount: 'max',
    } satisfies PrepareComposeThresholdRequest;
    const decompose = {
      eventId,
      line: 2,
      side: ThresholdSide.Below,
      amount: 1n,
    } satisfies PrepareDecomposeThresholdRequest;
    const invalidSide = {
      eventId,
      line: 2,
      // @ts-expect-error Pass a ThresholdSide enum member.
      side: 'ABOVE',
      amount: 1n,
    } satisfies PrepareComposeThresholdRequest;
    void compose;
    void decompose;
    void invalidSide;
  });
});

describe('directional wallet method types', () => {
  it('returns a transaction handle from each method', () => {
    function consume(client: SecureWalletActions) {
      const eventSplit: PrepareSplitEventPositionsRequest = {
        eventId,
        amount: 1n,
      };
      const eventMerge: PrepareMergeEventPositionsRequest = {
        eventId,
        amount: 'max',
      };
      const conversion: PrepareConvertPositionRequest = {
        positionId: '123',
        amount: 'max',
      };
      const threshold: PrepareComposeThresholdRequest = {
        eventId,
        line: 2,
        side: ThresholdSide.Below,
        amount: 'max',
      };

      expectTypeOf(client.splitEventPositions(eventSplit)).toEqualTypeOf<
        Promise<TransactionHandle>
      >();
      expectTypeOf(client.mergeEventPositions(eventMerge)).toEqualTypeOf<
        Promise<TransactionHandle>
      >();
      expectTypeOf(client.convertPosition(conversion)).toEqualTypeOf<
        Promise<TransactionHandle>
      >();
      expectTypeOf(client.composeThreshold(threshold)).toEqualTypeOf<
        Promise<TransactionHandle>
      >();
      expectTypeOf(client.decomposeThreshold(threshold)).toEqualTypeOf<
        Promise<TransactionHandle>
      >();
      expectTypeOf(client.splitDirectional('123', '456', 1n)).toEqualTypeOf<
        Promise<TransactionHandle>
      >();
      expectTypeOf(client.mergeDirectional('123', '456', 'max')).toEqualTypeOf<
        Promise<TransactionHandle>
      >();
    }
    expectTypeOf(consume).toBeFunction();
  });

  it('accepts two plain position IDs in either order with optional base-unit amounts', () => {
    function consume(
      client: SecureWalletActions,
      positionIdA: string,
      positionIdB: string,
    ) {
      expectTypeOf(
        client.mergeDirectional(positionIdA, positionIdB),
      ).toEqualTypeOf<Promise<TransactionHandle>>();
      expectTypeOf(
        client.splitDirectional(positionIdB, positionIdA),
      ).toEqualTypeOf<Promise<TransactionHandle>>();
      expectTypeOf(
        client.mergeDirectional(positionIdB, positionIdA, 1_000_000n),
      ).toEqualTypeOf<Promise<TransactionHandle>>();
      expectTypeOf(
        client.splitDirectional(positionIdA, positionIdB, 'max'),
      ).toEqualTypeOf<Promise<TransactionHandle>>();
      expectTypeOf(
        client.prepareMergeDirectional(positionIdA, positionIdB),
      ).toEqualTypeOf<Promise<MergeDirectionalWorkflow>>();
      expectTypeOf(
        client.prepareMergeDirectional(positionIdB, positionIdA, 'max'),
      ).toEqualTypeOf<Promise<MergeDirectionalWorkflow>>();
      expectTypeOf(
        client.prepareSplitDirectional(positionIdB, positionIdA, 1n),
      ).toEqualTypeOf<Promise<SplitDirectionalWorkflow>>();
      expectTypeOf(
        client.prepareSplitDirectional(positionIdA, positionIdB),
      ).toEqualTypeOf<Promise<SplitDirectionalWorkflow>>();

      // @ts-expect-error Both position IDs are required.
      client.mergeDirectional(positionIdA);
      // @ts-expect-error Both position IDs are required.
      client.splitDirectional(positionIdA);
      // @ts-expect-error Amounts use bigint base units, never a number.
      client.mergeDirectional(positionIdA, positionIdB, 1);
      // @ts-expect-error Amounts use bigint base units, never a number.
      client.splitDirectional(positionIdA, positionIdB, 1);
      // @ts-expect-error The event/line request object has been replaced by two position IDs.
      client.mergeDirectional({ eventId, lowLine: 1, highLine: 3 });
      // @ts-expect-error The event/line request object has been replaced by two position IDs.
      client.splitDirectional({ eventId, lowLine: 1, highLine: 3 });
      // @ts-expect-error Custom signing also requires two position IDs.
      client.prepareMergeDirectional({ eventId, lowLine: 1, highLine: 3 });
      // @ts-expect-error Custom signing also requires bigint base units.
      client.prepareSplitDirectional(positionIdA, positionIdB, '1');
    }
    expectTypeOf(consume).toBeFunction();
  });
});

describe('scoped collateral plans', () => {
  it('preserves the Combo return type and exposes ordered directional calls', () => {
    async function consume(client: SecureWalletActions) {
      expectTypeOf(client.planCollateralReturn()).toEqualTypeOf<
        Promise<CollateralReturnPlanResponse>
      >();
      const plan = await client.planCollateralReturn({ scope: 'directional' });
      expectTypeOf(
        plan,
      ).toEqualTypeOf<DirectionalCollateralReturnPlanResponse>();
      expectTypeOf(client.executeCollateralReturnPlan({ plan })).toEqualTypeOf<
        Promise<TransactionHandle>
      >();
      expectTypeOf(
        client.planCollateralReturn({
          scope: 'directional_split',
          maxPusdInput: '1',
          eventId,
        }),
      ).toEqualTypeOf<Promise<DirectionalCollateralReturnPlanResponse>>();

      const splitPlan = await client.planSplit(
        { maxPusdInput: '1', eventId },
        { retries: 0 },
      );
      expectTypeOf(splitPlan).toEqualTypeOf<DirectionalSplitPlanResponse>();
      expectTypeOf(client.executeSplitPlan({ plan: splitPlan })).toEqualTypeOf<
        Promise<TransactionHandle>
      >();

      expectTypeOf(
        client.planSplit({ scope: 'directional_split', maxPusdInput: '1' }),
      ).toEqualTypeOf<Promise<DirectionalSplitPlanResponse>>();

      // @ts-expect-error Directional return plans cannot execute as splits.
      client.executeSplitPlan({ plan });
      // @ts-expect-error A return scope cannot select a split plan.
      client.planSplit({ scope: 'directional', maxPusdInput: '1' });
      // @ts-expect-error A split requires an explicit pUSD spend limit.
      client.planSplit({});
      // @ts-expect-error The limit is a decimal string.
      client.planSplit({ maxPusdInput: 1 });
    }
    expectTypeOf(consume).toBeFunction();
  });
});
