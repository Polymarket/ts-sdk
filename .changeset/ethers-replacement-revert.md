---
'@polymarket/client': patch
---

Fix Ethers v5 `wait()` to throw `TransactionFailedError` when a repriced transaction reverts. The transaction handle keeps the replacement hash for inspection.
