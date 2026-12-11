---
'@polymarket/client': minor
'@polymarket/bindings': minor
---

- Account trades and user `trade` events now return `matchedAt` with six fractional digits. It has microsecond precision when the trade has a microsecond match time, such as `2026-05-05T16:00:29.000042Z`. Otherwise it keeps second precision zero-padded to `.000000Z`, so `matchedAt` strings sort chronologically.
