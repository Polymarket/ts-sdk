---
'@polymarket/client': minor
'@polymarket/bindings': minor
---

- Make the order book `hash` optional. It stays a 40-character lowercase hex `OrderBookHash` when present; an omitted, empty or `null` hash is left out of the parsed book, `book` event and price change.
- Add `OrderResponseErrorCode.CANCELED`: an order the venue canceled at placement without filling, for example by self-trade prevention, is now rejected with the `canceled` code instead of an unknown failure.
- Ignore a 404 from the balance and allowance refresh during order auto-approval and in `updateBalanceAllowance`.
- Add `sequence` to market `book` events and price changes, with `checkOrderBookUpdate()` and `OrderBookUpdateAction` to detect missed book updates. The order book `hash` is legacy; use `sequence` instead.
