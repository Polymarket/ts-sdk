---
'@polymarket/client': minor
'@polymarket/bindings': minor
---

- Accept an empty order book `hash`.
- Add `OrderPostStatus.CANCELED`: an order canceled at placement without filling, for example by self-trade prevention, now returns its order ID instead of an unknown failure.
- Add an optional `orderId` to `RejectedOrderResponse`, set when the venue assigned an ID before the order ended.
- Ignore a 404 from the balance and allowance refresh during order auto-approval and in `updateBalanceAllowance`.
- Add `sequence` to market `book` events and price changes, with `checkOrderBookUpdate()` and `OrderBookUpdateAction` to detect missed book updates. The order book `hash` is legacy and can be empty; use `sequence` instead.
