---
'@polymarket/client': patch
---

Service client requests now resolve to `undefined` for HTTP 204 No Content without requiring `responseType: 'empty'`. If you supply a response schema, it still validates the result.
