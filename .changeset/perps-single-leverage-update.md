---
'@polymarket/client': patch
---

`PerpsSession.updateLeverage` no longer throws `TransportError` after a successful update. It now returns the leverage and margin mode it applied.
