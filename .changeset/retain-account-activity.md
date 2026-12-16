---
"@polymarket/bindings": minor
"@polymarket/client": minor
---

Keep account-level rows in `listActivity` when their unused market identifier is invalid. Ordinary trades can also return without an `eventSlug` when one is unavailable. Check for `eventSlug` before building an event link.
