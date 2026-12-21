---
'@polymarket/bindings': minor
'@polymarket/client': minor
'@polymarket/types': minor
---

Migrate experimental Perps trading and public market data to retail v2.

- Replace `perps.ws` with `perps.accountWs` in custom environments and set `perps.orderWs` to open a trading session.
- Save the `PerpsCredentials` returned by `openPerpsSession()`. Valid v2 credentials resume without another wallet signature. Passing saved v1 credentials starts a fresh wallet authorization. To revoke, call `revokePerpsCredentials({ credentials })`. The saved expiry is an ISO date-time string and `expiresIn` is in milliseconds.
- Treat order, trade, TWAP and chase IDs and account sequences as integer strings. Include `instrumentId` on each single or batch cancellation target. Use fixed triggers for attached stops. Standalone trailing stops remain available.
- `placeOrder()` rejects before submission while the account feed is unavailable. A terminal account disconnect closes the session and fails the event iterator.
- If only one of two requested position triggers is accepted, `placePositionTpSl()` throws `PerpsPartialProtectionError`. Check `accepted`, `rejectedLeg` and `reason` before retrying.
- Handle `null` for position `adlIndex` and `liquidationPrice`, absent fill hashes, and a missing acceptance timestamp on a chase receipt. Account iterators can report removed deposits.
- Keep the same six `client.subscribe()` calls. Book, trade and candle prices and quantities remain decimal strings. Handle nullable book and trade timestamps, omitted trade counts, pending candle images, exact bar trade counts, and nullable ticker prices and funding times.
- The old `PerpsProxyKey` metadata, proxy response schemas, and v1-only frame and acknowledgement parsers have been removed. Only server notification resyncs report a sequence, available as `sequence`.
- Import the shared `BigIntString` and `Ed25519PrivateKey` types from `@polymarket/types`.
- `listFundingPayments` accepts inclusive `startPeriod` and `endPeriod` IDs and returns `periodId` and `periodRate`. Equity and realized PnL keep their existing point types. Resume account history with a cursor issued by the v2 SDK.
- `listInternalTransfers` returns an exact string `transferId`, `assetId` and `amountAtoms`. The display amount, type and counterparty can be null. The `transferPerpsCollateral` write method has been removed.
- `fetchPerpsInstruments()` returns `null` for `maxLimitNotional` or `maxMarketNotional` when the instrument has no cap for that order type. Both fields are required.
