---
'@polymarket/client': minor
'@polymarket/bindings': minor
---

- Add `matchedAtMicros` to account trades and user `trade` events: the match time in Unix epoch microseconds as a decimal string, absent on older trades.
