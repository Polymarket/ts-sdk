---
'@polymarket/client': minor
'@polymarket/bindings': minor
---

- Make the order book `hash` optional. It is a 40-character lowercase hex `OrderBookHash` when present; a missing, empty, `null` or unrecognized hash parses as `undefined` on the order book, `book` events and price changes.
- Add `OrderResponseErrorCode.CANCELED`: an order the venue canceled at placement without filling, for example by self-trade prevention, is now rejected with the `canceled` code instead of an unknown failure.
- Add `sequence` to market `book` events and price changes. Compare it across updates for each asset to detect missed book updates. The order book `hash` is legacy; use `sequence` instead.
- Ignore a 404 from the balance and allowance refresh during order auto-approval.
- Export `MarketBookEvent`, `PriceChange` and `OrderBookSequence` from `@polymarket/client`.
