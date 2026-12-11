---
'@polymarket/client': minor
'@polymarket/bindings': minor
---

- Account trades and user `trade` events now set `matchedAt` with microsecond precision when the trade has a microsecond match time, such as `2026-05-05T16:00:29.123456Z`. Other trades keep second precision.
