---
'@polymarket/bindings': minor
'@polymarket/client': minor
---

Support directional events. `planDirectionalCollateralReturn()` and `planDirectionalSplit({ maxSpend, conditionId? })` plan directional collateral return and threshold splits; pass the `conditionId` of any market in a directional event to limit a split plan to that event. `maxSpend` accepts at most six decimal places. `splitDirectional()` and `mergeDirectional()` act on an ABOVE/BELOW threshold pair; `splitDirectional()` requires an explicit `amount`. `splitPosition`, `mergePositions` and `redeemPositions` accept directional condition IDs, and directional split and merge activity rows parse with their `eventId`. Adds the `ATOMIC_DIRECTIONAL` and `INCREMENTAL_DIRECTIONAL` resolution types. `planCollateralReturn()` accepts request options.

`executePlan()` executes collateral return, directional collateral return and directional split plans as one wallet transaction. It replaces `executeCollateralReturnPlan()`, which is deprecated and takes the same request: change `client.executeCollateralReturnPlan({ plan })` to `client.executePlan({ plan })`. `ExecuteCollateralReturnPlanRequest` and `ExecuteCollateralReturnPlanError` are deprecated in favor of `ExecutePlanRequest` and `ExecutePlanError`.

`wait()` on a transaction sent directly through the viem or Privy signer now throws `TransactionFailedError` when the transaction reverts, instead of `TransportError`. Code that catches `TransportError` to detect a revert must catch `TransactionFailedError`.
