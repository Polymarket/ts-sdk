---
'@polymarket/bindings': minor
'@polymarket/client': minor
---

Support directional events. `planDirectionalCollateralReturn()` and `planSplit({ maxSpend, eventId? })` plan directional collateral return and threshold splits, and `executeCollateralReturnPlan()` executes them as one wallet transaction. `splitDirectional()` and `mergeDirectional()` act on an ABOVE/BELOW threshold pair. `splitPosition`, `mergePositions` and `redeemPositions` accept directional condition IDs, and directional split and merge activity rows parse with their `eventId`. Adds the `ATOMIC_DIRECTIONAL` and `INCREMENTAL_DIRECTIONAL` resolution types. `planCollateralReturn()` accepts request options.

Custom signing loops that switch exhaustively over `CompleteWorkflowRequest` must handle the new `sendSplitDirectionalTransaction` and `sendMergeDirectionalTransaction` kinds.
