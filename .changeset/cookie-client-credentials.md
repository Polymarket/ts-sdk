---
"@polymarket/bindings": patch
"@polymarket/client": minor
---

Add cookie-mode public and secure clients. Cookie login, migration, and wallet binding return `null`. Read the signer and bound wallet from `secureClient.identity`. Clients use server-issued identity and expiry for both delivery modes. Order submission reads the optional CLOB key ID from that identity.

The experimental standalone bearer login is now internal. Use `createSecureClient({ signer })` and read `secureClient.credentials` instead.
