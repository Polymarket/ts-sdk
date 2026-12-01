---
'@polymarket/client': minor
---

`relayerApiKey` is deprecated and no longer sends anything, because the session authorizes gasless actions. Existing configuration keeps working. A Platform API Key can no longer be combined with a builder key, so the `submissionApiKey` option of `platformApiKey` and `remotePlatformApiKey` is removed.
