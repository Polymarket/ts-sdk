---
'@polymarket/bindings': minor
'@polymarket/client': minor
---

Support directional events. `planCollateralReturn()` takes an optional request: `planCollateralReturn({ scope: 'directional' })` plans a collateral return from directional positions, and `{ scope: 'combo' }` is the explicit form of the default. `planDirectionalSplit({ maxSpend, conditionId? })` plans threshold splits; pass the `conditionId` of any market in a directional event to limit the plan to that event. `maxSpend` accepts at most six decimal places. A split operation that restores an earlier merge reports it as `sourceMerge`, with the merge's `transactionHash`, `logIndex`, `originalAmount` and `outstandingAmount`. `splitPosition()` and `mergePositions()` accept a directional threshold pair as `{ abovePositionId, belowPositionId }`; the split requires an explicit `amount`, and the merge defaults to the smaller of the two balances. `splitPosition`, `mergePositions` and `redeemPositions` also accept directional condition IDs, and directional split and merge activity rows parse with their `eventId`. Adds the `ATOMIC_DIRECTIONAL` and `INCREMENTAL_DIRECTIONAL` resolution types. `planCollateralReturn()` accepts request options as its second argument.

`executePlan()` executes collateral return, directional collateral return and directional split plans as one wallet transaction. It replaces `executeCollateralReturnPlan()`, which is deprecated and takes the same request: change `client.executeCollateralReturnPlan({ plan })` to `client.executePlan({ plan })`. `ExecuteCollateralReturnPlanRequest` and `ExecuteCollateralReturnPlanError` are deprecated in favor of `ExecutePlanRequest` and `ExecutePlanError`.

`wait()` on a transaction sent directly through the viem or Privy signer now throws `TransactionFailedError` when the transaction reverts, instead of `TransportError`. Code that catches `TransportError` to detect a revert must catch `TransactionFailedError`.
