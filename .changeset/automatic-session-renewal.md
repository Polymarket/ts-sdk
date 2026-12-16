---
'@polymarket/client': patch
---

Remove the experimental `secureClient.refreshCredentials()` method. The client renews its session automatically. Use `onCredentialsChanged` to persist renewed bearer credentials.
