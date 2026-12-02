---
"@polymarket/bindings": patch
"@polymarket/client": minor
---

Add cookie-mode public and secure clients. Cookie login, migration, and wallet binding return `null`. Read the signer and bound wallet from `secureClient.identity`.

The experimental standalone bearer login is now internal. Use `createSecureClient({ signer })` and read `secureClient.credentials` instead. The SDK no longer accepts a `verificationToken` in challenge, login, or migration inputs.
