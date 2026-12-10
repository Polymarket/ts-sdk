---
"@polymarket/bindings": patch
"@polymarket/client": minor
---

Use `createSecureClient({ signer })` to sign in and read the bearer pair from `secureClient.credentials`. Read the signer and active wallet from `secureClient.account`. The experimental standalone bearer login is now internal.

Pass `onRefreshFailed` to receive renewal errors, including scheduled renewals. `onCredentialsChanged` continues to receive new bearer pairs.

With `authMode: 'cookie'`, `secureClient.credentials` is `null`, and login, migration, refresh, and bind also return `null`.
