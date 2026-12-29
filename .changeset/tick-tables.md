---
"@polymarket/bindings": minor
"@polymarket/client": minor
---

Support markets whose price step depends on the price. `tickTable` is now on markets, market info, and the `tick_size_change` and `new_market` events, and limit orders are checked against the step at their price. Use `getTickTable`, `isValidPrice`, `roundToValidPrice`, `nextTick`, and `prevTick` to work with valid prices. On these markets the minimum tick size is the finest step, so not every multiple of it is a valid price.
