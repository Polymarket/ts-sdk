---
'@polymarket/client': minor
'@polymarket/bindings': minor
---

- Accept an empty order book `hash`.
- Add `OrderPostStatus.CANCELED`: an order canceled at placement now returns its order ID and fills instead of an unknown failure.
- Ignore a 404 from the balance and allowance refresh during order auto-approval and in `updateBalanceAllowance`.
- Add `sequence` to market `book` events and price changes, with `checkOrderBookUpdate()` and `OrderBookUpdateAction` to detect missed book updates.
- Deprecate `updateBalanceAllowance`; use `fetchBalanceAllowance` instead.
