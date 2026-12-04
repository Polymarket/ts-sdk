---
'@polymarket/client': patch
'@polymarket/bindings': patch
---

Read the session's account, including its wallet type, from authentication responses when the server includes it, and from the access token otherwise. A wallet type the server does not state, or one this version does not know, falls back to the SDK's own classification. Token responses no longer require `refreshExpiresIn`, and a renewal is checked against the session's signer only.
