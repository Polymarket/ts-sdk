---
'@polymarket/bindings': minor
'@polymarket/client': minor
---

Support directional events. `planDirectionalCollateralReturn()` and `planDirectionalSplit({ maxSpend, conditionId? })` plan directional collateral return and threshold splits; pass the `conditionId` of any market in a directional event to limit a split plan to that event. `executePlan()`, an alias of `executeCollateralReturnPlan()`, executes any plan as one wallet transaction. `splitDirectional()` and `mergeDirectional()` act on an ABOVE/BELOW threshold pair; `splitDirectional()` requires an explicit `amount`. `splitPosition`, `mergePositions` and `redeemPositions` accept directional condition IDs, and directional split and merge activity rows parse with their `eventId`. Adds the `ATOMIC_DIRECTIONAL` and `INCREMENTAL_DIRECTIONAL` resolution types. `planCollateralReturn()` accepts request options.

`wait()` on a transaction sent directly through the viem or Privy signer now throws `TransactionFailedError` when the transaction reverts, instead of `TransportError`.
