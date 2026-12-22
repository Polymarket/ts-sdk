---
'@polymarket/client': patch
---

When the saved session belongs to a different signer, `createSecureClient()` now throws `SignerMismatchError` instead of `UserInputError`. Read `error.sessionSigner` for the saved signer's address.
