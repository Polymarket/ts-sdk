---
'@polymarket/client': patch
---

When an authenticated request returns 401 and refresh rejects the refresh token, report the original access-token error. Other refresh failures retain their own error.
