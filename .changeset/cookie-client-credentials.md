---
"@polymarket/bindings": patch
"@polymarket/client": minor
---

Add cookie-mode public and secure clients. Cookie login, migration, and wallet binding return `null`. When the session lookup returns 401, cookie-mode restoration refreshes once and repeats the lookup. Read the signer and bound wallet from `secureClient.identity`. Authenticated requests check the server-issued expiry before sending. A 401 with `expired_access_token` triggers one refresh and one replay in either delivery mode. Order submission reads the optional CLOB key ID from that identity.

The experimental standalone bearer login is now internal. Use `createSecureClient({ signer })` and read `secureClient.credentials` instead.

Pass `onRefreshFailed(error)` to `createSecureClient` to learn when a renewal fails, including a scheduled renewal in a bearer or cookie session. The callback fires once per outage and again if the server rejects the session. `onCredentialsChanged` continues to receive successfully renewed bearer credentials.
