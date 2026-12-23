---
'@polymarket/bindings': minor
'@polymarket/client': minor
'@polymarket/types': minor
---

Enable the experimental Perps market-maker gateway by setting `perps.provisioned: true` and pointing `perps.orderWs` at your provisioned gateway. Save the returned session credentials to reuse the additional wallet grant.

Provisioned accounts can refresh a relative lease with `session.armAutoCancel({ ttlMs })`. Opting into `openPerpsSession({ cancelOnDisconnect: true })` requests cancellation of orders attributed to that connection on disconnect, including intentional close.

Handle `status: 'unknown'` in `postOrders()`, `cancelOrders()`, `cancelOrder()` and `updateLeverages()`. Other batch results keep their original positions. Check account state before retrying an uncertain item.
