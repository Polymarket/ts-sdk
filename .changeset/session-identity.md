---
'@polymarket/client': patch
'@polymarket/bindings': patch
---

Read the session's account from authentication responses when the server includes it, and from the access token otherwise. Token responses no longer require `refreshExpiresIn`, and a renewal is checked against the session's signer only.
