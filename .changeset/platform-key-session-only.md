---
'@polymarket/client': minor
---

A `SecureClient` configured with `platformApiKey` sends the key only while establishing its session: challenge creation, login, wallet binding and L2 credential migration. Requests made on the session carry the session token without `X-API-Key`; the session keeps the application attribution. `PublicClient` still sends the key on each request.
