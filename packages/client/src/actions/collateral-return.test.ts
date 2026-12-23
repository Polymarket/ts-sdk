import { CollateralReturnScope } from '@polymarket/bindings/combos';
import { DirectionalConditionIdSchema } from '@polymarket/bindings/protocol';
import { expectEvmAddress, expectHexString } from '@polymarket/types';
import { describe, expect, it } from 'vitest';
import { production } from '../environments';
import { UnexpectedResponseError } from '../errors';
import { planCalls, planRequest } from './collateral-plan';

const wallet = expectEvmAddress('0x2222222222222222222222222222222222222222');
const eventId = '0x044f3ac2e5a585735d4292855e9eb6b238000600000000000000000000';

describe('collateral plan requests', () => {
  it('keeps Combo plans on the collateral return route', () => {
    expect(planRequest({ wallet })).toEqual({
      path: '/v1/collateral-return/plan',
      json: { wallet },
    });
  });
  it('requests directional returns on the positions route', () => {
    expect(
      planRequest({ wallet, scope: CollateralReturnScope.Directional }),
    ).toEqual({
      path: '/v1/positions/plan',
      json: { wallet, operation: 'collateral_return', scope: 'directional' },
    });
  });
  it('scopes a budgeted split to the event containing the condition', () => {
    const conditionId = DirectionalConditionIdSchema.parse(`${eventId}8001`);
    expect(
      planRequest({
        wallet,
        scope: CollateralReturnScope.DirectionalSplit,
        conditionId,
        maxSpend: 2.5,
      }),
    ).toEqual({
      path: '/v1/positions/plan',
      json: {
        wallet,
        operation: 'split',
        scope: 'directional',
        max_pusd_input: '2.5',
        event_id: `${eventId}000000`,
      },
    });
  });
  it('rejects a foreign router even after a valid first call', () => {
    const router = production.contracts.protocolV2Router;
    const data = expectHexString('0xdeadbeef');
    expect(() =>
      planCalls(
        [
          { to: router, data },
          { to: wallet, data },
        ],
        CollateralReturnScope.DirectionalSplit,
        router,
      ),
    ).toThrow(UnexpectedResponseError);
  });
});
