# @polymarket/bindings

## 1.0.0-next.2

### Minor Changes

- b13d690: Support directional events. `planCollateralReturn()` takes an optional request: `planCollateralReturn({ scope: 'directional' })` plans a collateral return from directional positions, and `{ scope: 'combo' }` is the explicit form of the default. `planDirectionalSplit({ maxSpend, conditionId? })` plans threshold splits; pass the `conditionId` of any market in a directional event to limit the plan to that event. `maxSpend` accepts at most six decimal places. A split operation that restores an earlier merge reports it as `sourceMerge`, with the merge's `transactionHash`, `logIndex`, `originalAmount` and `outstandingAmount`. `splitPosition()` and `mergePositions()` accept a directional threshold pair as `{ abovePositionId, belowPositionId }`; the split requires an explicit `amount`, and the merge defaults to the smaller of the two balances. `splitPosition`, `mergePositions` and `redeemPositions` also accept directional condition IDs, and directional split and merge activity rows parse with their `eventId`. `Event.moduleType` is `"directional"` for a directional event, and `Market.instrument` gives each market's `kind` and `index`, where index `1` is the lowest threshold. Adds the `ATOMIC_DIRECTIONAL` and `INCREMENTAL_DIRECTIONAL` resolution types. `planCollateralReturn()` accepts request options as its second argument.

  `executePlan()` executes collateral return, directional collateral return and directional split plans as one wallet transaction. It replaces `executeCollateralReturnPlan()`, which is deprecated and takes the same request: change `client.executeCollateralReturnPlan({ plan })` to `client.executePlan({ plan })`. `ExecuteCollateralReturnPlanRequest` and `ExecuteCollateralReturnPlanError` are deprecated in favor of `ExecutePlanRequest` and `ExecutePlanError`.

  `wait()` on a transaction sent directly through the viem or Privy signer now throws `TransactionFailedError` when the transaction reverts, instead of `TransportError`. Code that catches `TransportError` to detect a revert must catch `TransactionFailedError`.

- 2486ebf: Ordinary trades in `listActivity` now have an optional `eventSlug`. Check for it before building an event link.
- 48ed825: - Make the order book `hash` optional. It is a 40-character lowercase hex `OrderBookHash` when present; a missing, empty, `null` or unrecognized hash parses as `undefined` on the order book, `book` events and price changes.
  - Add `OrderResponseErrorCode.CANCELED`: an order the venue canceled at placement without filling, for example by self-trade prevention, is now rejected with the `canceled` code instead of an unknown failure.
  - Add `sequence` to market `book` events and price changes. Compare it across updates for each asset to detect missed book updates. The order book `hash` is legacy; use `sequence` instead.
  - Ignore a 404 from the balance and allowance refresh during order auto-approval.
- 79edc22: - Account trades and user `trade` events now return `matchedAt` with six fractional digits. It has microsecond precision when the trade has a microsecond match time, such as `2026-05-05T16:00:29.000042Z`. Otherwise it keeps second precision zero-padded to `.000000Z`, so `matchedAt` strings sort chronologically.
- 51b9f32: Expose optional typed `metadata` on `listPositions()` results. It identifies the token module and includes the instrument kind, index, and bucket count when available for directional positions.

## 0.22.0

### Minor Changes

- 51b9f32: Expose optional typed `metadata` on `listPositions()` results. It identifies the token module and includes the instrument kind, index, and bucket count when available for directional positions.

## 0.21.0

### Minor Changes

- b13d690: Support directional events. `planCollateralReturn()` takes an optional request: `planCollateralReturn({ scope: 'directional' })` plans a collateral return from directional positions, and `{ scope: 'combo' }` is the explicit form of the default. `planDirectionalSplit({ maxSpend, conditionId? })` plans threshold splits; pass the `conditionId` of any market in a directional event to limit the plan to that event. `maxSpend` accepts at most six decimal places. A split operation that restores an earlier merge reports it as `sourceMerge`, with the merge's `transactionHash`, `logIndex`, `originalAmount` and `outstandingAmount`. `splitPosition()` and `mergePositions()` accept a directional threshold pair as `{ abovePositionId, belowPositionId }`; the split requires an explicit `amount`, and the merge defaults to the smaller of the two balances. `splitPosition`, `mergePositions` and `redeemPositions` also accept directional condition IDs, and directional split and merge activity rows parse with their `eventId`. `Event.moduleType` is `"directional"` for a directional event, and `Market.instrument` gives each market's `kind` and `index`, where index `1` is the lowest threshold. Adds the `ATOMIC_DIRECTIONAL` and `INCREMENTAL_DIRECTIONAL` resolution types. `planCollateralReturn()` accepts request options as its second argument.

  `executePlan()` executes collateral return, directional collateral return and directional split plans as one wallet transaction. It replaces `executeCollateralReturnPlan()`, which is deprecated and takes the same request: change `client.executeCollateralReturnPlan({ plan })` to `client.executePlan({ plan })`. `ExecuteCollateralReturnPlanRequest` and `ExecuteCollateralReturnPlanError` are deprecated in favor of `ExecutePlanRequest` and `ExecutePlanError`.

  `wait()` on a transaction sent directly through the viem or Privy signer now throws `TransactionFailedError` when the transaction reverts, instead of `TransportError`. Code that catches `TransportError` to detect a revert must catch `TransactionFailedError`.

- 79edc22: - Account trades and user `trade` events now return `matchedAt` with six fractional digits. It has microsecond precision when the trade has a microsecond match time, such as `2026-05-05T16:00:29.000042Z`. Otherwise it keeps second precision zero-padded to `.000000Z`, so `matchedAt` strings sort chronologically.

## 1.0.0-next.1

### Minor Changes

- d9d105e: **Breaking:** Remove the legacy `comments`, `prices.crypto.binance`, `prices.crypto.chainlink`, `prices.crypto.chainlink.twap`, and `prices.equity.pyth` subscription topics, along with their subscription, event, and event-type exports such as `CommentsSubscription`, `CommentsEvent`, `CryptoPricesSubscription`, `CryptoPricesEvent`, `CryptoPricesChainlinkTwapSubscription`, `CryptoPricesChainlinkTwapEvent`, `EquityPricesSubscription`, and `EquityPricesEvent`. The deprecated `rtds` environment endpoint and fork option are also removed. Use `prices.crypto`, `prices.crypto.twap`, and `prices.equity` with a secure client; 30-second TWAP has no replacement. Use `listComments()` to read comments; live comment and reaction events are no longer available. See the [migration guide](https://docs.polymarket.com/api-reference/live-data/migrating-from-rtds#migrate-sdks-to-polybolt).
- 581a627: The secure client can migrate an account from its Safe or Proxy wallet to its Deposit Wallet: `fetchWalletMigration`, `previewWalletMigration`, `migrateWallet`, `cancelWalletMigration`, `fetchWalletLeftovers` and `sweepWalletLeftovers`. `migrateWallet` binds the Deposit Wallet to the session when the migration completes, and returns the current wallet and credentials for an account that needs no migration. `migrateWallet`, `sweepWalletLeftovers` and `cancelWalletMigration` accept an abort `signal`. The methods are experimental.

### Patch Changes

- def1fd6: Accept authentication responses that omit `tokenType`.
- b2d4b77: Combo RFQ runs on the bearer session alone. Without a builder API key, `requestComboQuote`, `acceptComboQuote`, `fetchRfqStatus` and `waitForComboFill` use the requester routes instead of rejecting the call. These RFQs have no builder attribution, their quotes carry the zero builder code, and EOA wallets aren't accepted. With a builder key, nothing changes. The builder RFQ response schema accepts a missing `builder_code` and reads it as the zero builder code.
- e61d9cf: Use `createSecureClient({ signer })` to sign in and read the bearer pair from `secureClient.credentials`. Read the signer and active wallet from `secureClient.account`. The experimental standalone bearer login is now internal.

  Pass `onRefreshFailed` to receive renewal errors, including scheduled renewals. `onCredentialsChanged` continues to receive new bearer pairs.

  With `authMode: 'cookie'`, `secureClient.credentials` is `null`, and login, migration, refresh, and bind also return `null`.

## 0.20.0

### Minor Changes

- 48ed825: - Make the order book `hash` optional. It is a 40-character lowercase hex `OrderBookHash` when present; a missing, empty, `null` or unrecognized hash parses as `undefined` on the order book, `book` events and price changes.
  - Add `OrderResponseErrorCode.CANCELED`: an order the venue canceled at placement without filling, for example by self-trade prevention, is now rejected with the `canceled` code instead of an unknown failure.
  - Add `sequence` to market `book` events and price changes. Compare it across updates for each asset to detect missed book updates. The order book `hash` is legacy; use `sequence` instead.
  - Ignore a 404 from the balance and allowance refresh during order auto-approval.

## 0.19.0

### Minor Changes

- d9d105e: **Breaking:** Remove the legacy `comments`, `prices.crypto.binance`, `prices.crypto.chainlink`, `prices.crypto.chainlink.twap`, and `prices.equity.pyth` subscription topics, along with their subscription, event, and event-type exports such as `CommentsSubscription`, `CommentsEvent`, `CryptoPricesSubscription`, `CryptoPricesEvent`, `CryptoPricesChainlinkTwapSubscription`, `CryptoPricesChainlinkTwapEvent`, `EquityPricesSubscription`, and `EquityPricesEvent`. The deprecated `rtds` environment endpoint and fork option are also removed. Use `prices.crypto`, `prices.crypto.twap`, and `prices.equity` with a secure client; 30-second TWAP has no replacement. Use `listComments()` to read comments; live comment and reaction events are no longer available. See the [migration guide](https://docs.polymarket.com/api-reference/live-data/migrating-from-rtds#migrate-sdks-to-polybolt).

## 0.18.2

### Patch Changes

- d53c77b: `fetchOrder` now throws `RequestRejectedError` with status `404` when the order is not found, instead of `UnexpectedResponseError`.

## 1.0.0-next.0

### Major Changes

- ab72845: **Breaking:** secure clients authenticate with bearer sessions from the unified API. `secureClient.credentials`, `publicClient.login`, `publicClient.migrateCredentials` and `onCredentialsChanged` use `{ accessToken, refreshToken }` pairs. Code that reads `.key`, `.secret` or `.passphrase` from `secureClient.credentials` must change. Save `secureClient.credentials` after creation and save renewals from `onCredentialsChanged`. See `docs/authentication-migration.md` before upgrading.

  - Saved L2 credentials are exchanged for a bearer session during client creation, without a new wallet signature. `publicClient.migrateCredentials` does the same on its own and takes the owner as `signerAddress`.
  - Saved credentials that no longer work reject `createSecureClient` with `RequestRejectedError` instead of falling back to a new signature. A saved bearer session ends after logout or when its refresh token expires (seven days without a renewal in production).
  - Restoring saved bearer credentials sends one renewal request before the client is returned.
  - Add `walletSetup` to `createSecureClient`, defaulting to `true`. With wallet setup, credentials without a wallet are bound to the requested wallet, or the default Deposit Wallet, without a new signature, and the default Deposit Wallet is deployed when needed. Pass `false` to use the session as it is, for example while the application runs its own onboarding.
  - Add `secureClient.upgradeCredentials({ wallet })` to bind a wallet to a session that has none, without a new signature. It updates the same client and returns the new credentials: `account` moves to the wallet and subscriptions stay open. Failures are reported as `UpgradeCredentialsError`.
  - Add `secureClient.refreshCredentials()` to renew the session on demand. A call made during a renewal joins it, and failures are reported as `RefreshCredentialsError`.
  - Renewal follows the token lifetime returned by the server rather than the device clock, and keeps the session through transport failures, rate limits and server errors. Only a rejected refresh token or an invalid renewal response ends it. A request rejected for an expired access token is renewed and replayed once.
  - When another client sharing the session binds a wallet, this client follows it on its next renewal.
  - Login signs only the expected `ClobAuth` ownership challenge for the signer and the configured chain, and rejects any other payload with `UnexpectedResponseError`. A wallet the signer cannot use is rejected with `UserInputError` before anything is signed.
  - `endAuthentication()` ends the bearer session and reports failures as `EndAuthenticationError`. It does not revoke L2 credentials migrated into the session, and issued access tokens stay valid until they expire.
  - `openRfqSession` rejects with `RequestRejectedError` when the quoter rejects the access token. `CreateSecureClientError` includes `RequestAbortedError`.

  If creation fails after opening a new session, the client logs it out and closes local resources while keeping the original error. Notifications for a new session are deferred until setup succeeds. Caller-supplied bearer sessions are not logged out when restoration fails.

### Minor Changes

- e6172b5: Add server-only `platformApiKey` and browser-compatible `remotePlatformApiKey` adapters with challenge-only proxying and the shared bearer session lifecycle. Add `createPlatformChallenge` to `@polymarket/client/node` for the backend challenge route. Keep builder or submission authorization alongside the platform key with `submissionApiKey`. Authentication transport errors stay generic for untyped failures and redact credential values.

## 0.18.1

### Patch Changes

- 39d458b: Prepare for the December 14 order-query changes. Open-order queries filtered by `assetId` or the deprecated `tokenId` alias now require a nonblank market condition ID in `market`; invalid queries throw `UserInputError` before sending a request. Unfiltered and market-only queries remain supported.

  Accept order responses without the deprecated `associate_trades` field, defaulting `associateTrades` to an empty array while preserving legacy values. Track cumulative fills with `sizeMatched` or individual fills with `listAccountTrades()`, matching `takerOrderId` or `makerOrders[].orderId` to the order ID. An empty `associateTrades` array does not mean an order has no fills.

## 0.18.0

### Minor Changes

- 0a59fc2: Add the optional `providerApiKey` price subscription option, used when `provider` is `PriceProvider.Chainlink`.

## 0.17.0

### Minor Changes

- cec0d2f: Add `listWalletOpenOrders` to list open orders across a Deposit Wallet, including orders placed by its session keys. Each order reports the `signerAddress` that placed it and a nullable `owner`. Filter by `market`, `assetId`, or 1 to 50 `signerAddresses`.

  Add `cancelWalletOrders({ orderIds })` and `cancelAllWalletOrders()` so the Deposit Wallet owner can cancel orders placed by any of its signers. `listOpenOrders`, `cancelOrder`, `cancelOrders`, and `cancelAll` still cover only orders placed with the client's own credentials.

  Allow session-key authorization with `relayerApiKey` as well as `builderApiKey` and `remoteBuilderSigning`. Account credentials alone remain insufficient for session-key authorization and revocation.

## 0.16.0

### Minor Changes

- 6b9f4e4: Add the range-event activity types `DIRECTIONAL_SPLIT`, `DIRECTIONAL_MERGE`, `THRESHOLD_COMPOSE` and `THRESHOLD_DECOMPOSE` to `ActivityType` and `Activity`, and accept them in the `listActivity` `type` filter. Threshold rows always carry the line's `conditionId` and report the moved line position as `shares`, since no collateral moves. Titles, slugs and outcome labels are optional on all four types.

  Activity rows with a type this SDK version does not list no longer fail the page. They carry only the shared account fields, and their `type` is an `OpaqueActivityType` that never matches an `ActivityType` member.

  This is a breaking type change, and code that reads `activity.type` may need a migration.

  Comparing `activity.type` with `ActivityType` members still narrows each row, but an exhaustive switch over `activity.type` needs cases for the new types and a `default` branch:

  ```ts
  switch (activity.type) {
    case ActivityType.TIP:
      console.log(activity.side);
      break;
    default:
      console.log(activity.wallet, activity.transactionHash);
  }
  ```

  `activity.type` is no longer assignable to `string` and can no longer index a record. Read the served type with `String(activity.type)`:

  ```ts
  const labels: Partial<Record<string, string>> = {
    [ActivityType.TRADE]: "Trade",
    [ActivityType.TIP]: "Tip",
  };

  // Before
  const type: string = activity.type;
  const label = labels[activity.type];

  // After
  const type = String(activity.type);
  const label = labels[type] ?? "Other";
  ```

### Patch Changes

- 458f5cd: Support Binance as an opt-in price provider and known price source. Binance serves USDT spot closes under canonical USD symbols on crypto spot subscriptions; omitted providers keep the existing default.
- 1ba55c0: Reduce retained heap after importing `@polymarket/client` by about 20%.
  Require `zod@^4.6.7` to address GHSA-mrhx-c7xc-m3w5.

  Input that exceeds a collection limit, such as more than 15 orders in
  `postOrders`, now fails on the limit alone, without per-item errors. When
  invalid input is closest to one accepted shape, `UserInputError` now lists
  only that shape's issues.

## 0.15.0

### Minor Changes

- c97b958: Round protected market BUY shares down so orders can match at `maxPrice` without increasing the signed spend. Validate the final fee-adjusted amounts against the finest supported price tick, refreshing market metadata once before rejecting an amount that cannot safely preserve the price bound.

  Export `MINIMUM_TICK_SIZE_VALUE` from `@polymarket/bindings` next to the tick-size schema.

- fd96979: Add `trading.takerDelayMs` for the taker delay in milliseconds. Deprecate `trading.secondsDelay` in favor of `trading.takerDelayMs`.

### Patch Changes

- 33c249a: Accept the `pre_ipo` Perps instrument category and preserve future category strings in instrument reads, category filters, and fee schedules so new categories cannot invalidate entire responses. Expose optional, nullable instrument fee overrides and funding multipliers with normalized field names.

  The experimental category enum is now `PerpsKnownInstrumentCategory`: replace `PerpsInstrumentCategory.Crypto` with `PerpsKnownInstrumentCategory.Crypto` (and likewise for other members). `PerpsInstrumentCategory` is the resilient type for known enum members and future category strings.

## 0.14.0

### Minor Changes

- c05ca40, f059b22: Add optional equity market status (`open`, `closed`, `unknown`) to spot/TWAP updates and snapshots; omission means not stated, never open. Status describes the provider's instrument. Spot status-only updates may repeat the price timestamp with `isCarriedForward: true`; do not deduplicate by timestamp alone. Older unstated spot frames retain the last stated snapshot status. Snapshots carry status at batch level and may retain an older closing price; TWAP status changes with a new price.
- 3bc5493: Breaking 0.x: `SplitActivity`, `MergeActivity` and `RedeemActivity` include Combo variants (`isCombo: true`, `ComboConditionId`, optional titles, no `slug`/`eventSlug`). Add `!activity.isCombo` to SPLIT/MERGE/REDEEM guards before accessing market URLs. Parsed ordinary rows use `isCombo: false`; ordinary object construction may omit it. Combo presentation metadata is optional; trade/redemption `outcome` and `outcomeIndex` preserve zero and normalize blank labels/index `999` to `undefined`. Automatic redemption remains REDEEM; `listComboActivity` is unchanged.
- 3d93028: Add one-shot authenticated order heartbeats with mismatch-ID recovery (`OrderHeartbeatMismatchError` retains `RequestRejectedError` inheritance and its own runtime name). The first accepted send enables API-key-wide timeout cancellation with no disarm operation. Callers own scheduling and ID serialization; cancellation after expiry is best effort.
- 8ae8885: Add Router v2 neg-risk workflows by market condition ID; low-level helpers retain explicit protocol event IDs.
- ef3d314: Add optional oracle event/request IDs, market resolution status, and discovery filters for these fields and protocol version, with pagination and backend ID-count limits.
- 8d0ecfb, bffb030, 66b441d: Add filtered/sorted reward-market cursor pagination (preserving selections, supported 24-hour volume keys, no removed tag-exclusion filter, ISO 8601 dates), current maker rebates by date/address (decimal-string amounts; empty results become `[]`), and direct outcome-asset reference lookup by decimal asset/condition selectors with nullable metadata.
- a2ebe7c, 84e07ef, bdcfad0, d79941a: Extend experimental Perps with fill instrument filters and ADL/liquidation details, portfolio available order margin/fee tier/position ADL index, and instrument UI live time/logos (advisory, not trading eligibility). Preserve server event horizons as `eventTimestamp: EpochMilliseconds | null` independently of send time; zero becomes `null`, and synthetic recovery invents no horizon.
- 3fd2412: Normalize native/upstream rejection envelopes and expose extensible known rejection codes, preserving transport fallbacks.

### Patch Changes

- d54c900, 24ec298: Normalize `gameStartTime` on new-market events/notifications to ISO 8601, empty values to `null`, and impossible dates/times to validation failures. Deliver user order websocket `INVALID` and `CANCELED_*` statuses instead of dropping them.
- 911574f, edf336f: Add optional native/sponsored earnings breakdowns and sponsored queries without changing defaults; retain taker-tier upgrade notifications (previous/current tier, rebate basis points and snapshot date).
- 7705d09: UMA lifecycle rows retain the initial RequestPrice log index, while their transaction hash may identify a later event; do not combine them as a log locator. Condition-resolution fallback rows retain their own event transaction/log metadata.
- Update `@polymarket/types` to `0.3.0` (removed `neverthrow` exports and `unwrap`; await SDK requests directly and import remaining `neverthrow` APIs from your own dependency).

## 0.13.0

### Minor Changes

- ea1237e: Read indexed trading approvals from the configured data endpoint, with no RPC fallback. Recent changes may lag; setup still checks on chain. Incomplete snapshots raise `UnexpectedResponseError`.
- 61f140f, d0be2fd, bbbcb20: Add 60-second equity TWAPs, Chainlink/Pyth provider selection, subscription confirmations, and price source metadata. Cached history resets when the source changes.
- b824569, 95766f8: Add Perps chase and TWAP execution lifecycles.
- 2eea382, d004008: Add Perps GTD orders and trailing stop losses with activation events.
- 04af7cc, d918f6a: Add public and authenticated Perps position snapshots and public registration lookup.
- 1e0b3dd: Expose Perps close-only state, settlement records, display labels, and settlement flags on trades and fills.
- ab1e3b2: Add `position_deleveraged` notifications. Exhaustive notification handlers must handle this variant; Perps remains experimental.
- 1a2e9ca, 8d7fccc: Add position acquisition time (`firstEntryAt`, epoch milliseconds) and `PositionSortBy.Price`. Redeemable and closed listings retain their existing ordering.
- 5976187: Add `expectedSettlementTime` and `settlementTimeBasis` as earliest settlement estimates, not guaranteed deadlines.

### Patch Changes

- 98adafb: Add ordered batch Perps leverage updates with per-instrument rejection results.
- ae8b4e8: Emit server notification resync signals with the catch-up sequence and timestamp. Backfill and deduplicate by notification ID.
- fcbe83c: Accept current terminal Perps order statuses so valid terminal updates resolve placement.

## 0.12.0

### Minor Changes

- 348977a: Add `REDEEMABLE_LOST` and `MERGEABLE` to `PositionStatus` as `listPositions` filters. `REDEEMABLE_LOST` lists still-held zero-payout positions and requires `user`, so a request without one now fails locally with `UserInputError`. `MERGEABLE` lists live complementary pairs a wallet can merge back to collateral, sorted by `TOKENS` by default. Without `user` it falls back to the broader `OPEN` listing. Rows still report only `OPEN`, `REDEEMABLE`, or `CLOSED`, so `Position.status` is now typed as `PositionRowStatus`. Lost rows report `REDEEMABLE` and mergeable rows report `OPEN`.
- 2393b48: Type known Perps cancellation rejections while preserving unrecognized identifiers, and retry transient `order_in_flight` results with configurable bounded backoff.

  When a later cancellation attempt fails, throw `PerpsCancelRetryError` with the last received results in original request order, the pending request indexes, and the underlying cause. Earlier confirmed outcomes remain available; pending entries describe the previous attempt and must be reconciled if the retry's response was lost. Initial-attempt failures keep their existing error types.

- a56f27f: `listComments` pages through a whole thread by server cursor when the read has no `holdersOnly` or `getPositions` and sorts by nothing, `id` or `createdAt`; the first page keeps today's newest-first order. Cursors carry the parent, order and direction they were minted for and are rejected before any request when reused for a different query. Reads with those options or another order stay on offset pages under the existing 200 cap, and cursors saved from earlier versions keep working with the same arguments. Adds `ListCommentsKeysetResponseSchema` to the bindings.

  `listEvents` cursors likewise carry the query they were minted for and are rejected before any request when reused for a different one; cursors saved from earlier versions keep working with the same arguments.

- e7b7af1: Add owner-signed Perps internal transfers and normalized transfer history.

  Preserve submillisecond transfers at history page boundaries. If a full
  millisecond cannot be paged safely, report an error instead of omitting records.

- f3ba735: Add Perps Builder Codes with explicit owner-signed fee approval and revocation.
  Approving a builder updates the session's attribution after confirmation; revoking
  clears it after confirmation. Approval versions are managed internally.
  Approval requires an explicit `maxFeeRate`, while the builder address defaults
  to the session's selected builder.

  An optional builder address at session setup reads the trader's saved approval.
  The lower of the approved maximum and builder cap applies consistently to single
  orders, batches, and TP/SL exits. Missing or revoked approval disables attribution
  without failing setup. The selected builder remains available for approval.
  New approvals refresh the builder cap
  and replace the session rate after confirmation. Setup never creates consent.

  Preserve builder terms on orders and expose `builderFee` and `totalFee` on fills;
  `fee` continues to mean the exchange fee. Legacy responses normalize to zero
  builder fee. Existing untagged order signatures are unchanged.

  Expose typed builder earnings reporting and opt-in builder receipts through the
  existing session iterator with `includeBuilderFills`. This extends the experimental
  `PerpsSessionEvent` union with `builderFill`. Historical reconciliation remains
  application-owned. Failed consent submissions are not automatically retried.

### Patch Changes

- 5e30528: Accept account trades without a transaction hash so a fill without one does not invalidate the entire page. Missing and empty hashes normalize to `undefined`; populated hashes are unchanged.
- a195c64: Preserve each sport's `name` on sports-list and event responses.
- 54337ed: Support `CONDITIONAL-V2` balance and allowance reads and refreshes. Use the Protocol
  V2 position selector for both allowance checks and post-approval refreshes when
  automatically recovering a Protocol V2 sell order. Export `AssetType` from
  `@polymarket/client` for explicit balance and allowance calls.

## 0.11.0

### Minor Changes

- 23b2cb0: Add authenticated PolyBolt price streams through `client.subscribe()`, using
  production automatically: `prices.crypto`, `prices.crypto.twap`, and
  `prices.equity`. Subscriptions include history snapshots and live updates with
  exact decimal prices, share connections, and reconnect automatically.
  Event `seq` values are scoped to one channel on one WebSocket connection and
  reset after reconnecting. Subscriptions with more than 64 filters use multiple
  connections, so their sequence values may interleave in the merged stream.

  Crypto topics require explicit canonical USD symbols such as `btcusd`;
  `btc/usd` and `btcusdt` are rejected. TWAP uses a fixed 60-second window with
  no window input. Returned TWAP events retain `windowSeconds: 60`.
  Server rejections use `RequestRejectedError` with a machine-readable `code`.

  Legacy RTDS price topics remain deprecated for compatibility, with removal
  planned one month after the 0.11.0 release. Migrating from Binance USDT prices
  changes the quote currency to USD as well as the feed source. The 30-second
  TWAP has no replacement in the new streams. See the [migration guide](https://docs.polymarket.com/api-reference/live-data/migrating-from-rtds#migrate-sdks-to-polybolt).

## 0.10.0

### Minor Changes

- 6e3ae8d: **Breaking**: migrate `listBuilderLeaderboard` and `fetchBuilderVolume` to their v2 contracts. Builder rankings now use server cursors and normalized `BuilderStanding` rows; builder volume returns complete date buckets as `BuilderVolumePoint` rows. Replace `timePeriod` with `window` or `interval`, and use `bucketLimit` to bound volume buckets.
- 8befd1f: Add the core pieces for the data `/v2` surface: `/v2` envelope schemas (paginated list with server-minted branded cursors, and single-object including null answers), a `withRateLimitRetry` pipeline helper that honors server-requested delays, and the `MIGRATION` activity type with its `MigrationActivity` variant. All additive — no existing API shape changes.
- 7b68c7a: **Breaking**: the feed surfaces are fully replaced — same names, new contracts. `listActivity`, `listComboActivity`, `listPositions`, and `listComboPositions` now serve exact cursor pagination with automatic rate-limit retry and the `condition`-id vocabulary. `conditionId` filters validate the service's shared selector cap client-side: at most 20 distinct ids per request (case-insensitive dedupe first), so an oversized list fails typed instead of as a service 400. `listPositions` bundles the whole lifecycle behind `status` (`OPEN`/`REDEEMABLE`/`CLOSED`) with `redeemable`/`mergeable` flags and fee-exclusive entry economics on every row — `listClosedPositions` and `listMarketPositions` are removed (use `listPositions` with `status`/a `conditionId` anchor). Every windowed method takes one `window` option (`'full' | { start?, end? }`, epoch seconds or `Date`) replacing raw `start`/`end`. Money, size, price, and PnL fields normalize to `DecimalString` (the wire's JSON numbers are stringified without loss at their 6-decimal grain, matching the v1 SDK surface), `endDate` is a typed `IsoCalendarDateString`, and `ComboPositionStatus` gains `Redeemable` (sole-value filter, also tolerated on rows); the `Activity` union, `Position`, `ComboPosition`, and `ComboActivity` rows are strict and normalized (epoch ms, empty-string/999-sentinel absence as `undefined`, `assetId` canonical with deprecated `tokenId` alias). Combo activity rows carry `positionId` on every row while dropping `transactionAt`/`logIndex`/`moduleId`. Request vocabularies are exported enums: trade direction reuses `OrderSide` (the standalone `Side` type is removed), and `SortDirection`, `TradeFilterType`, `PositionFilterType`, `PositionSortBy`, `ComboPositionSortBy`, and `TipSide` join `PositionStatus`/`ComboPositionStatus`. On the secure client, `listPositions` always binds the authenticated wallet (the `user: null` opt-out is removed); list a market's holders through a public client instead.
- 12935c4: **Breaking**: migrate `listMarketHolders` to its cursor-paginated `/v2` contract, using condition IDs, normalized holder fields, and optional position economics.
- d64f383: **Breaking**: migrate open-interest and live-volume reads to their v2 contracts. Replace `listOpenInterest` with `fetchOpenInterest`, use condition and event identifiers, and expose cumulative taker volume explicitly.
- 0df4f2b: **Breaking**: migrate `fetchPortfolioValue` to its `/v2` contract, returning one `PortfolioValue` with a decimal-string value and accepting `conditionIds` instead of the legacy `market` filter. Add `fetchUserStats` with decimal-string money, size, and PnL fields, and remove `fetchTradedMarketCount`; use `fetchUserStats().tradedMarketCount` for the exact distinct-market count. The accounting snapshot download remains available unchanged.
- 454c772: **Breaking**: replace `fetchPriceHistory` with cursor-paginated `listPriceHistory`, using token IDs, strict time selections, second-based bucket widths, and normalized price points.
- cb664fb: Add `fetchResolutions` for non-paginated resolution lifecycle lookups by question, condition, or event. Resolution rows normalize identity, lifecycle, oracle, payout, and finality fields, while unset wire sentinels become omitted SDK fields.
- 7992375: **Breaking**: migrate trader leaderboard reads to the cursor-paginated v2 contract, add a separate by-wallet standing method, and add biggest-winner pagination with explicit market and Combo variants.
- 7ed1af9: **Breaking**: `listTrades` is fully replaced — same name, new contract. It now serves exact continuation signals (`hasMore`/server-minted `nextCursor` — no page-size probing), re-sends the original filters with every page, has no offset vocabulary (`pageSize` default 100, max 1000 rejected-not-clamped), retries transient rate limits after the server-requested delay, and accepts partial `filterType`/`filterAmount` (the service fills the other half in). The `Trade` row is strict and normalized (numbers for `size`/`price`, epoch milliseconds, empty-string and unknown-sentinel absence as `undefined`). Following the service's naming remap, the request filter is `conditionId` (the wire's `condition`/`condition_id` — the old `market` key no longer exists upstream) and the row field parsed is `condition_id`. Bindings gain the reusable data envelope parsers (`dataPageSchema`, `dataEnvelopeSchema`) that turn the service's paginated envelope straight into the SDK page shape.
- d320dfa: Add `fetchUserPnl` and `fetchUserVolume` with normalized decimal-string amounts, cumulative PnL metadata, shared time-window inputs, and authenticated-wallet defaults.

### Patch Changes

- 5bdc101: Expose the yearly builder-volume bucket as `BuilderVolumeInterval.Year` while preserving the wire value `all`.
- b56a0a8: Normalize resolution timestamps, transaction metadata, and payout values into canonical SDK types.
- 6e5c293: Expose question, groupItemTitle, sportsMarketType, line, and outcomes on combo leg markets returned by listComboPositions and listComboActivity.
- e7882e8: Normalize protocol v2 market condition IDs for position and portfolio-value reads, share canonicalization in bindings, and clarify activity and trade history windows.

## 0.9.0

### Minor Changes

- 8a26d28: Accept protocol-neutral `assetId` inputs when estimating, preparing, creating, and placing market and limit orders, infer Polymarket V2 routing from the structured position-ID namespace, and retain `tokenId` as a deprecated input alias.
- 4486dee: Expose each market's Combo eligibility status as `market.state.comboStatus`,
  while passing newly introduced status values through as strings.
- 74ad47b: Expose protocol versions on markets and events.
- 01438a1: Remove legacy AMM-era fields that the API no longer returns: `marketMakerAddress`, `ammType`, `fpmmLive`, `volumeAmm`, `volume24hrAmm`, `volume1wkAmm`, `volume1moAmm`, `volume1yrAmm`, and `liquidityAmm` from the raw market schema, `liquidityAmm` from the raw event schema, `volumeAmm` from `MarketMetrics`, and `liquidityAmm` from `EventMetrics`. Also remove the internal `pagerDutyNotificationEnabled` market field and `requiresTranslation` from market, event, series, and tag models, and drop the `marketMakerAddresses` filter from `listMarkets`. Responses that still carry any of these fields keep parsing; the values are ignored.

### Patch Changes

- 663d79b: Preserve each team's `ordering` value on event and team-list responses.

## 0.8.0

### Minor Changes

- a8dba73: Expose pending Combo market status and avoid using pending markets when discovering live RFQ legs.
- a1959b6: Add protocol-neutral `assetId` fields across CLOB reads, filters, and realtime events, and `conditionId` fields across CLOB reads and realtime events, while retaining deprecated `tokenId`, `tokenIds`, and `market` compatibility aliases.
- 5c18246: Add protocol-neutral `assetId` and `conditionId` fields to Data API responses while retaining deprecated identifier aliases.

### Patch Changes

- 2fd5cc5: Normalize empty live-volume market identifiers to null.

## 0.7.0

### Minor Changes

- d754986: Type notification payloads: `Notification` is now a discriminated union on the new `NotificationType` enum, `owner` is the branded `ApiKey`, and each notification kind carries a typed `payload` instead of `unknown`.

  At runtime, notification kinds unknown to this SDK version are omitted from `fetchNotifications`, while recognized kinds whose payloads do not match their schemas reject the entire response.

  Malformed combo condition IDs, question IDs, EVM addresses, and transaction hashes now report schema validation failures instead of escaping parsing as raw errors.

- 0db340d: Add scoped Deposit Wallet session-key authorization, active-key fetching, revocation, and ordinary SecureClient support for authorized session signers. Known scopes have enum members, while newer scope strings remain accepted and preserved for forward compatibility. Authorizations default to `ALL` when scopes are omitted.

### Patch Changes

- aae2882: RequestRejectedError now exposes a typed restriction distinguishing matching-engine restarts (HTTP 425) from post-only mode (HTTP 503), its retryAfter value falls back to the retry_after_seconds response field when the Retry-After header is absent, and batch post-only rejections map to the post_only_mode order error code instead of unknown. The SDK still does not retry automatically.
- ccd6ef4: Remove unused CTF-specific runtime condition ID aliases in favor of the protocol-neutral condition ID APIs. The deprecated `CtfConditionId` type alias remains available for source compatibility.
- Updated dependencies [0db340d]
  - @polymarket/types@0.2.0

## 0.6.0

### Minor Changes

- 050331b: Add requester-side combo RFQ support: `client.requestComboQuote(...)`, `client.acceptComboQuote(...)`, and `client.waitForComboFill(...)`, plus the `fetchRfqStatus` action in `@polymarket/client/actions`. Requests authenticate with the client's Builder API Key (`builderApiKey(...)` or `remoteBuilderSigning(...)`), and winning quotes are self-contained JSON values that may be persisted or routed between processes before acceptance. SELL quotes expose exact post-fee collateral proceeds as `netReceive`. Business outcomes such as no quotes, a maker declining, or an expired acceptance window are returned as result values; gateway rejections throw the new `RfqRequestRejectedError` with a classified `RfqRejectionCode`.
- dd427eb: Expose PolyV2 position IDs alongside CTF token IDs on normalized market outcomes, preserve the deprecated market-level position ID array for compatibility, and introduce protocol-neutral condition ID APIs while retaining `CtfConditionId`, `CtfConditionIdSchema`, `OptionalCtfConditionIdSchema`, and `toCtfConditionId` as deprecated compatibility aliases.

### Patch Changes

- f2f1817: Return `null` when a token has no last trade.

## 0.5.0

### Minor Changes

- fb81779: Add perps auto-cancel (dead man's switch) support. `PerpsSession.armAutoCancel` schedules a signed one-shot cancel-all at a future time (at least 5 seconds ahead), `disarmAutoCancel` clears the schedule without firing, and `fetchAutoCancelStatus` reads the account's auto-cancel status, including the deadline (`null` when unarmed) and daily trigger usage. Arming past the daily trigger limit is rejected with the new `AutoCancelDailyLimitError`.

### Patch Changes

- 4c56d7b: Add a required `id` on Perps account funding payment records, matching the unique funding-record id the platform now returns on funding history and the realtime funding stream. The id is exposed as the branded `PerpsFundingPaymentId` type.

## 0.4.0

### Minor Changes

- 5a6b56c: Cache market configuration, platform fees, and builder fee rates used to prepare repeated orders. If cached tick metadata rejects a limit or protected price, the SDK fetches current metadata and validates once more before returning the input error. Unprotected market orders now derive price, tick size, and exchange selection from one live order-book response. Order-book tick sizes are normalized to supported numeric values. `maxSpend` is now documented as an estimated all-in spend target based on recently resolved fees rather than a strict cap.

### Patch Changes

- 2ba6be3: Type accepted order response IDs as `OrderId`.

## 0.3.0

### Minor Changes

- 0bb6a4b: Add typed 30-second and 60-second Chainlink TWAP realtime subscriptions.
- 40dc38d: Add Perps account notifications support: `session.listNotifications()` with SDK-owned keyset pagination (including a `sinceSeq` backfill bound pinned across pages), `session.fetchUnreadNotificationsCount()`, `session.markNotificationsRead()` by ids or `upTo` a notification, and the `notifications` session WebSocket channel emitting typed `notification` events.

### Patch Changes

- 28813f6: Add the DEPOSIT, WITHDRAWAL, and TAKER_REBATE activity types to the ActivityType enum, model them as typed account-level activities, and parse them in ActivitySchema so activity responses containing these rows no longer fail validation.
- 7463938: Open order `createdAt` and `expiresAt` now parse epoch-seconds wire timestamps correctly instead of treating them as milliseconds.
- c092352: Migrate Perps fills pagination to the API-native cursor and add a fills time sort direction option.
- 4ddf659: Expose the granular Combos RFQ quote-validation error codes.

## 0.3.0-beta.1

### Minor Changes

- 40dc38d: Add Perps account notifications support: `session.listNotifications()` with SDK-owned keyset pagination (including a `sinceSeq` backfill bound pinned across pages), `session.fetchUnreadNotificationsCount()`, `session.markNotificationsRead()` by ids or `upTo` a notification, and the `notifications` session WebSocket channel emitting typed `notification` events.

### Patch Changes

- c092352: Migrate Perps fills pagination to the API-native cursor and add a fills time sort direction option.

## 0.3.0-beta.0

### Minor Changes

- 0bb6a4b: Add typed 30-second and 60-second Chainlink TWAP realtime subscriptions.

### Patch Changes

- 28813f6: Add the DEPOSIT, WITHDRAWAL, and TAKER_REBATE activity types to the ActivityType enum, model them as typed account-level activities, and parse them in ActivitySchema so activity responses containing these rows no longer fail validation.
- 7463938: Open order `createdAt` and `expiresAt` now parse epoch-seconds wire timestamps correctly instead of treating them as milliseconds.
- 4ddf659: Expose the granular Combos RFQ quote-validation error codes.

## 0.2.0

### Minor Changes

- e3aafe4: Add `isolatedOnly` to `PerpsInstrument`, indicating whether the instrument supports only isolated margin.
- 3ae2f13: Add `client.waitForOrderFillSettlement(order)`, which waits until every fill listed in an order response reaches a terminal settlement outcome and returns the settlement transaction hashes. Matched order responses are no longer guaranteed to include `transactionsHashes`; use this method to obtain hashes reliably. `ClobTrade.status` is now typed as the shared `TradeStatus` enum instead of a bare string.

### Patch Changes

- dd8733f: Add Collateral Return plan/execute support: `planCollateralReturn` returns an inspectable plan and `executeCollateralReturnPlan` signs and submits the plan's exact Router call for Deposit Wallet, Safe, and Proxy accounts, returning a transaction handle.
- d29c369: Add `PerpsFeeTier` and a required `tiers` array on `PerpsFeeScheduleEntry`, matching the volume-based fee tiers (including negative maker rebate rates) in the updated `GET /v1/info/fees` contract.
- 9b13de2: Accept withdrawal statuses introduced after a client release instead of failing the response parse. Known statuses now live in the `PerpsKnownWithdrawalStatus` enum, which adds the `failed` status the withdrawal contract already includes, and `PerpsWithdrawalStatus` is widened so unrecognized statuses flow through as plain strings.

## 0.1.0

### Minor Changes

- 7c76b5a: Add confirmed combo trade broadcasts to RFQ quoter sessions.
- 15597df: Bootstrap beta prerelease publishing.
- de391df: Graduate the SDK to the stable 0.x release line, mark Perps APIs as experimental, and remove deprecated compatibility APIs.
- 1903b61: Expose `parentEventId` on `Event` so child events such as sports "more markets" events link back to their parent event. The value is normalized to the same `EventId` type as `Event.id`.
- b20773a: Add Perps SDK support with public market data reads/subscriptions, credential-backed private sessions, account reads, trading commands, approvals, deposits, withdrawals, and Perps bindings.

### Patch Changes

- 77fdb6e: Document order book level ordering and custom market subscription events.
- dccac9d: Add a `conditionId` alias to the CLOB order book, open order, trade, and builder trade shapes, carrying the same value as `market`, and mark `market` deprecated. `market` on these types holds a CTF condition id; `conditionId` names it consistently with the rest of the SDK. Additive and non-breaking: both fields are emitted.
- 2e091ef: Support CLOB order tick sizes `0.005` and `0.0025`.
- 7649a5e: Parse Combo lifecycle activity from the canonical API `type` field instead of the legacy `side` verb.
- 9233e69: Add Combo activity pagination with normalized activity types, server-cursor Combo position pagination, Combo position sync request fields, and Combo position outcome/redeemable fields.
- b2e487f: Normalize Combo data field names to use wallet, amount, and payout consistently with the existing activity and portfolio surfaces, and brand Combo activity row IDs.
- 84335f8: Add `listComboMarkets` for fetching Combo market catalog entries with typed response bindings and SDK-owned pagination.
- b982460: Add `RESOLVED_PARTIAL` to `ComboPositionStatus`. The data API emits this terminal status for combo positions that fully resolve at a fractional on-chain payout (e.g. a voided/50-50 leg). Without it, the zod schema rejected the response and combo-positions parsing failed.
- 02ad8fa: Add distinct CTF and combo condition ID brands, keeping the previous condition ID exports as deprecated CTF aliases.
- 3b9ef1d: Handle legacy multi-outcome markets in market responses. `listMarkets` now omits markets that cannot be represented by the binary `Market` model instead of aborting the whole page, and `fetchMarket` fails with a typed `UnexpectedResponseError` instead of a raw `TypeError`.
- 72dbe7b: Normalize empty-string decimal fields from order and trade responses: order `makingAmount`/`takingAmount` map `""` to `"0"`, and maker order `feeRateBps` maps `""` to `null`, matching py-sdk behavior.
- ba70f93: Surface missing trade and position market icons as null instead of an empty string.
- 6082a3e: Make pagination request cursor inputs infer the branded pagination cursor type.
- d230d3a: Preserve `groupItemTitle` on normalized market responses.
- d731b5b: Add `listMarketClarifications` for reading market clarification text, with SDK-owned offset pagination and market/event/state/question/tx filters.
- 8790a22: Normalize empty-string optional decimal fields on streamed market and trade events to null (for example a trade's `feeRateBps` and a price change's `bestBid`/`bestAsk`), so consumers never receive `''` where a decimal string or null is expected.
- ea844f3: Strengthen CLOB batch price read result types so midpoint, price, and spread lookups are keyed by `TokenId`. `fetchPrices` now returns partial `OrderSide` records containing decimal strings, while `fetchMidpoints` and `fetchSpreads` return token ID keyed decimal strings.
- 7633fad: Remove `RfqKnownInboundMessageSchema`. The loose `{ type }` base was extended and its `type` field overwritten by every concrete inbound message schema, so it added nothing; each message schema now declares its own object shape directly.
- e60eefc: Type CLOB cancellation results with a branded `OrderId`. `CancelOrdersResponse` now exposes `canceled` as `OrderId[]` and keys `notCanceled` by `OrderId` across `cancelOrder`, `cancelOrders`, `cancelMarketOrders`, and `cancelAll`. Runtime values and wire shapes are unchanged; the new `OrderId` type, `toOrderId`, and `OrderIdSchema` are exported from `@polymarket/bindings`.
- 0f25328: Remove the unreleased `QUOTE_VALIDATION_TIMEOUT_INTERNAL` member from `RfqKnownErrorCode`. The gateway now reports quote-validation timeouts as `SERVICE_UNAVAILABLE`; gateways still emitting the internal code during rollout flow through the open `RfqErrorCode` type as plain strings.
- c6e0285: Parse RFQ quote rejections that use the `SUBMISSION_WINDOW_CLOSED` gateway error code.
- 6e0f923: Add repository metadata required for npm trusted publishing provenance validation.
- 3bbdb26: Restore account trade listing to the legacy endpoint and parse legacy epoch-seconds timestamps correctly.
- e7a8858: Drop unsupported tag/series request params and response fields, and normalize related tag id fields to camelCase.
- 6516128: Add `listComboPositions` for fetching combo positions with typed response bindings and SDK-owned pagination.
- 0dc6339: Declare Node.js 24 as the minimum supported runtime for published SDK packages.
- 4c7ac45: Add `session.fetchStats()` for Perps account stats.
- cf34be0: Add Perps session support for cancelling all open orders.
- 81114f9: Normalize Perps trading commands to match the rest of the SDK: place and modify orders now use `OrderSide`, place, modify, and cancel return per-item acknowledgement unions, and leverage and margin updates return `void` while throwing `RequestRejectedError` when rejected. Clean up the `PerpsInstrument` type, including a typed `PerpsFundingInterval` string format.
- 330af57: Normalize placeholder Perps deposit update hashes to `undefined`.
- 1f27825: Remove Perps modify order methods from the session API, rename Perps cancel order return types from acknowledgements to results, and stop exporting raw response schema names from Perps and CLOB bindings.
- d28b989: Remove unsupported Perps margin updates and return the leverage update result.
- e2ce4f9: Tighten Perps order request input types and validation for time-in-force-specific price and post-only constraints.
- 91c9e63: Normalize Perps order reads to expose `side: OrderSide` instead of upstream `buy`.
- 7f7eefe: Rename duplicate Perps raw model and response schemas to the public schema names.
- b434b43: Support Perps fills frames containing a list of fills.
- a282c35: Add Perps TP/SL order metadata, lifecycle events, unified `placeOrder` TP/SL placement, and `placePositionTpSl` with position-side inference. Remove unsupported Perps margin updates and return the leverage update result.
- 1e707cd: Support Perps trades frames containing a list of trades.
- e1e5808: Add maker-side RFQ WebSocket support.
- 3a8d59a: chore: configure packages for public beta release.
- 0809105: Parse RFQ inbound websocket messages by their type discriminator.
- 90e76a4: Support new Combos RFQ websocket error codes for balance, allowance, and pre-execution reservation failures.
- feead94: Model activity trades as an `isCombo`-discriminated union so Combo trade activity rows parse without binary market metadata.
- d045298: Allow activity market icons to be null when the Data API returns sparse historical rows without an icon URL.
- 50d56ce: Harden RFQ quoter sessions:

  - Unknown error codes no longer fail the session; they flow through as plain strings via the now-open `RfqErrorCode` type (known codes moved to `RfqKnownErrorCode`).
  - Unsolicited connection loss now fails in-flight operations and the session iterator with the new `ConnectionLostError`, carrying the close `code` and `reason`.

- d144ca9: chore: empty changeset to test new release workflow
- Updated dependencies [15597df]
- Updated dependencies [700acc9]
- Updated dependencies [6e0f923]
- Updated dependencies [0dc6339]
- Updated dependencies [3a8d59a]
- Updated dependencies [d144ca9]
  - @polymarket/types@0.1.0

## 0.1.0-beta.16

### Patch Changes

- 7633fad: Remove `RfqKnownInboundMessageSchema`. The loose `{ type }` base was extended and its `type` field overwritten by every concrete inbound message schema, so it added nothing; each message schema now declares its own object shape directly.

## 0.1.0-beta.15

### Patch Changes

- 8790a22: Normalize empty-string optional decimal fields on streamed market and trade events to null (for example a trade's `feeRateBps` and a price change's `bestBid`/`bestAsk`), so consumers never receive `''` where a decimal string or null is expected.
- ea844f3: Strengthen CLOB batch price read result types so midpoint, price, and spread lookups are keyed by `TokenId`. `fetchPrices` now returns partial `OrderSide` records containing decimal strings, while `fetchMidpoints` and `fetchSpreads` return token ID keyed decimal strings.
- 0f25328: Remove the unreleased `QUOTE_VALIDATION_TIMEOUT_INTERNAL` member from `RfqKnownErrorCode`. The gateway now reports quote-validation timeouts as `SERVICE_UNAVAILABLE`; gateways still emitting the internal code during rollout flow through the open `RfqErrorCode` type as plain strings.
- b434b43: Support Perps fills frames containing a list of fills.
- 1e707cd: Support Perps trades frames containing a list of trades.
- 50d56ce: Harden RFQ quoter sessions:

  - Unknown error codes no longer fail the session; they flow through as plain strings via the now-open `RfqErrorCode` type (known codes moved to `RfqKnownErrorCode`).
  - Unsolicited connection loss now fails in-flight operations and the session iterator with the new `ConnectionLostError`, carrying the close `code` and `reason`.

## 0.1.0-beta.14

### Patch Changes

- b982460: Add `RESOLVED_PARTIAL` to `ComboPositionStatus`. The data API emits this terminal status for combo positions that fully resolve at a fractional on-chain payout (e.g. a voided/50-50 leg). Without it, the zod schema rejected the response and combo-positions parsing failed.

## 0.1.0-beta.13

### Patch Changes

- 7649a5e: Parse Combo lifecycle activity from the canonical API `type` field instead of the legacy `side` verb.

## 0.1.0-beta.12

### Patch Changes

- 9233e69: Add Combo activity pagination with normalized activity types, server-cursor Combo position pagination, Combo position sync request fields, and Combo position outcome/redeemable fields.
- b2e487f: Normalize Combo data field names to use wallet, amount, and payout consistently with the existing activity and portfolio surfaces, and brand Combo activity row IDs.

## 0.1.0-beta.11

### Patch Changes

- d731b5b: Add `listMarketClarifications` for reading market clarification text, with SDK-owned offset pagination and market/event/state/question/tx filters.
- cf34be0: Add Perps session support for cancelling all open orders.

## 0.1.0-beta.10

### Patch Changes

- 4c7ac45: Add `session.fetchStats()` for Perps account stats.
- a282c35: Add Perps TP/SL order metadata, lifecycle events, unified `placeOrder` TP/SL placement, and `placePositionTpSl` with position-side inference. Remove unsupported Perps margin updates and return the leverage update result.

## 0.1.0-beta.9

### Patch Changes

- 2e091ef: Support CLOB order tick sizes `0.005` and `0.0025`.
- 6082a3e: Make pagination request cursor inputs infer the branded pagination cursor type.
- d28b989: Remove unsupported Perps margin updates and return the leverage update result.
- 91c9e63: Normalize Perps order reads to expose `side: OrderSide` instead of upstream `buy`.

## 0.1.0-beta.8

### Patch Changes

- d230d3a: Preserve `groupItemTitle` on normalized market responses.
- 81114f9: Normalize Perps trading commands to match the rest of the SDK: place and modify orders now use `OrderSide`, place, modify, and cancel return per-item acknowledgement unions, and leverage and margin updates return `void` while throwing `RequestRejectedError` when rejected. Clean up the `PerpsInstrument` type, including a typed `PerpsFundingInterval` string format.
- 1f27825: Remove Perps modify order methods from the session API, rename Perps cancel order return types from acknowledgements to results, and stop exporting raw response schema names from Perps and CLOB bindings.
- e2ce4f9: Tighten Perps order request input types and validation for time-in-force-specific price and post-only constraints.
- 7f7eefe: Rename duplicate Perps raw model and response schemas to the public schema names.
- Updated dependencies [700acc9]
  - @polymarket/types@0.1.0-beta.4

## 0.1.0-beta.7

### Minor Changes

- 7c76b5a: Add confirmed combo trade broadcasts to RFQ quoter sessions.
- b20773a: Add Perps SDK support with public market data reads/subscriptions, credential-backed private sessions, account reads, trading commands, approvals, deposits, withdrawals, and Perps bindings.

### Patch Changes

- 330af57: Normalize placeholder Perps deposit update hashes to `undefined`.

## 0.1.0-beta.6

### Minor Changes

- 1903b61: Expose `parentEventId` on `Event` so child events such as sports "more markets" events link back to their parent event. The value is normalized to the same `EventId` type as `Event.id`.

### Patch Changes

- 3b9ef1d: Handle legacy multi-outcome markets in market responses. `listMarkets` now omits markets that cannot be represented by the binary `Market` model instead of aborting the whole page, and `fetchMarket` fails with a typed `UnexpectedResponseError` instead of a raw `TypeError`.
- 72dbe7b: Normalize empty-string decimal fields from order and trade responses: order `makingAmount`/`takingAmount` map `""` to `"0"`, and maker order `feeRateBps` maps `""` to `null`, matching py-sdk behavior.
- ba70f93: Surface missing trade and position market icons as null instead of an empty string.
- 90e76a4: Support new Combos RFQ websocket error codes for balance, allowance, and pre-execution reservation failures.
- feead94: Model activity trades as an `isCombo`-discriminated union so Combo trade activity rows parse without binary market metadata.

## 0.1.0-beta.5

### Patch Changes

- 84335f8: Add `listComboMarkets` for fetching Combo market catalog entries with typed response bindings and SDK-owned pagination.
- c6e0285: Parse RFQ quote rejections that use the `SUBMISSION_WINDOW_CLOSED` gateway error code.

## 0.1.0-beta.4

### Patch Changes

- 02ad8fa: Add distinct CTF and combo condition ID brands, keeping the previous condition ID exports as deprecated CTF aliases.
- 0809105: Parse RFQ inbound websocket messages by their type discriminator.

## 0.1.0-beta.3

### Patch Changes

- 77fdb6e: Document order book level ordering and custom market subscription events.
- 6e0f923: Add repository metadata required for npm trusted publishing provenance validation.
- 3bbdb26: Restore account trade listing to the legacy endpoint and parse legacy epoch-seconds timestamps correctly.
- e7a8858: Drop unsupported tag/series request params and response fields, and normalize related tag id fields to camelCase.
- 6516128: Add `listComboPositions` for fetching combo positions with typed response bindings and SDK-owned pagination.
- 0dc6339: Declare Node.js 24 as the minimum supported runtime for published SDK packages.
- e1e5808: Add maker-side RFQ WebSocket support.
- d045298: Allow activity market icons to be null when the Data API returns sparse historical rows without an icon URL.
- Updated dependencies [6e0f923]
- Updated dependencies [0dc6339]
  - @polymarket/types@0.1.0-beta.3

## 0.1.0-beta.2

### Patch Changes

- 3a8d59a: chore: configure packages for public beta release.
- Updated dependencies [3a8d59a]
  - @polymarket/types@0.1.0-beta.2

## 0.1.0-beta.1

### Patch Changes

- d144ca9: chore: empty changeset to test new release workflow
- Updated dependencies [d144ca9]
  - @polymarket/types@0.1.0-beta.1

## 0.1.0-beta.0

### Minor Changes

- 15597df: Bootstrap beta prerelease publishing.

### Patch Changes

- Updated dependencies [15597df]
  - @polymarket/types@0.1.0-beta.0
