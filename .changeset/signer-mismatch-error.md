---
'@polymarket/client': patch
---

`createSecureClient()` now throws `SignerMismatchError` when the saved session belongs to a different signer. Read `error.sessionSigner` for the saved signer's address.
