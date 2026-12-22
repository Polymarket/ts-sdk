# AGENTS.md

## Quick orientation

- SDK packages: `packages/`
- Main client package: `packages/client`
- Shared primitives: `packages/types`
- API bindings: `packages/bindings`
- Runnable examples: `examples/*`

## Required workflow

- Commit messages follow [Conventional Commits](https://www.conventionalcommits.org/): `type(scope): subject`, such as `fix(client): handle empty markets`.
- Before finishing, run `pnpm lint` and `pnpm typecheck`. If lint reports fixable issues, run `pnpm lint:fix`, review the edits, and rerun `pnpm lint`.
- Workspace packages are consumed through built `dist` outputs. For cross-package changes, build changed dependencies before targeted verification (for example `pnpm --filter @polymarket/bindings build` before `pnpm test:client`). When unsure, run root-level `pnpm build` and `pnpm test`.

## Product and API guardrails

- This repo holds Polymarket's TypeScript SDKs. `@polymarket/client` is the first shipping target; `@polymarket/react` is future work on the same core model.
- `@polymarket/client` presents one cohesive, workflow-first interface over Polymarket's APIs and hides service boundaries. Do not mirror the shape of underlying APIs, older SDKs, migration notes, or ticket wording when a better public SDK shape exists. Do not expose every endpoint just because it exists.
- Wire-level code belongs in `packages/bindings`: schemas for upstream HTTP responses, websocket frames, and raw field shapes, plus field normalization and branded IDs. Large surfaces get `packages/bindings/src/<surface>/` with a barrel and subpath export, like `clob`, `data`, `gamma`, and `subscriptions`.
- `packages/client` composes bindings into workflows, actions, decorators, clients, auth, pagination, and transactions. Its own schemas validate only SDK user input or client-owned options.
- When changing exported APIs, start from the user intent. Prefer intent-based options over implementation-detail options. Preserve legacy behavior when needed, but not the legacy API shape automatically.
- Before settling a public shape for a common SDK pattern (fees, slippage, pagination, signing, balances/allowances, idempotency, retries), look at comparable SDKs or ask a short question.
- For order construction, expose order intent and execution constraints. Do not ask callers for account state or cached backend data only so the SDK can infer intent.
- Defaults are part of the API. Choose the least surprising default for the common workflow, make it explicit, and document how to opt out.
- Make asymmetric trading semantics explicit where they matter: BUY vs SELL, maker vs taker, platform vs builder fees, fees on top vs deducted.
- Naming: use JS-style `...Id` (`orderId`, `tokenId`, `marketId`). Use `assetId` for exchange assets, whether a CTF token or a Polymarket V2 position. Translate legacy `...ID` and wire variants in bindings.
- A `SecureClient` serves one signer and one account wallet at a time. The wallet changes only through explicit calls such as `bindCredentials` or `migrateWallet`. Per-action APIs must not accept alternate wallet or user overrides. EOA, Proxy, and Safe wallets stay supported; Deposit Wallet is the default for new setups.
- Every action in `packages/client/src/actions/` has a bound method in `packages/client/src/decorators/`. When an action's signature, types, TSDoc, or examples change, update the decorator method too; it is the surface most consumers see. The root entry point exports decorators, so new public additions must be re-exported there.
- Actions use flat signatures, `action(client, request)`, bound with `action.bind(null, client)`. Curry only when partial application is a real requirement, and keep that local.
- HTTP reads accept an optional trailing `options: RequestOptions` (`signal`, `retries`, `timeout`), as `action(client, request, options)` or `action(client, options)`. Reads retry twice by default (`retries` 0 to 5). Mutations are not retried, except one replay after an `expired_access_token` 401 once the session renews. Adding a request parameter to an options-only read is breaking, so decide on filters before release.
- Perps is experimental. Every public Perps surface (actions, decorator methods, websocket classes, types, bindings, re-exports) carries an `@experimental` TSDoc tag saying it may break in any release, including patches. Tag the original declaration and confirm the generated `.d.ts` keeps it.
- Keep `ky` inside `ServiceClient`. Expose Polymarket abstractions, never `ky` instances, types, or options.
- Wallet-library integrations stay in their own entry points and optional peer dependencies. Code outside the `viem` entry point must not import `viem`; the same applies to future Ethers, Privy, Safe SDK, or Turnkey entry points.

## Platform invariants

- A market's minimum tick size can become finer (`0.01` to `0.001`) but never coarser. Caching and recovery may rely on this; do not handle coarsening.
- A Perps order submitted with a client order ID gets that same ID echoed on every private order update. Placement workflows may rely on it for pre-acknowledgement correlation.
- Polymarket V2 position IDs reserve bits 40 through 103 as zero. Routing may classify a valid uint256 asset ID as V2 when all 64 reserved bits are zero; registered CTF token IDs never use this namespace. This is a routing rule, not full validation; CLOB still validates that the asset exists.

## TypeScript config

- `tsconfig.build.json` files drive build and typecheck; fix build issues there. Root and package `tsconfig.json` files are for editor tooling only.
- When adding an entry point to a low-level package, add its alias to `compilerOptions.paths` in the root `tsconfig.json`.

## Pagination and naming

- `list*` returns normalized `Paginated<T>` / `Page<T>`. `fetch*` returns a direct item or collection with no SDK pagination.
- Never expose upstream envelopes (`{ data, more }`, `{ results, next }`, offsets, page numbers, service cursors) from `packages/client`. Bindings may model them for validation.
- If an upstream endpoint is paginated, either normalize it into `Paginated<T>` or return a direct collection named `fetch*`. Document the choice on the action and decorator types.

## Code conventions

- Prefer `type` over `interface` unless a class implements it or declaration merging is intended.
- Prefer function declarations over arrow functions unless an arrow has a clear reason.
- Colocate one-off definitions (params, request schemas, error unions, guards) directly above the function that uses them. Promote them only when reused or part of the public model.
- Never use indexed-access types like `SomeType['field']` in code, public APIs, examples, TSDoc, or docs. Define a named type.
- Validate consumer input at the narrowest public action boundary with Zod via `parseUserInput`. Lower layers trust typed input. Validate a whole batch before side effects.
- Prefer TypeScript enums with `z.enum(MyEnum)` over unions of `z.literal`. Do not use `z.nativeEnum`.
- Use branded types for meaningful domain values. Request types accept plain primitives; brand internally. Returned models may expose brands.
- Keep public types readable in generated declarations and IDE hovers. Avoid composition used only to remove field repetition, and inspect the `.d.ts` when changing exported types.
- Prefer simple, local code. Accept small duplication over abstractions whose callers must prepare descriptors, callbacks, or placeholder values.
- Actions pass their response schema and full per-operation options to `ServiceClient` once; response validation lives there. No Result adapters.
- When translating an error at an action boundary, catch only the error the action owns, preserve its metadata, and rethrow others unchanged.
- Every public function exports a deduped, flattened `...Error` union of its public thrown errors (never `InvariantError`) and references it with `@throws` in TSDoc. When an action starts calling something new that can throw, update its union and `makeErrorGuard(...)`.
- Public TSDoc describes the unified SDK and must not mention Gamma, CLOB, Data API, or relayer. `@example` blocks contain no imports.
- Keep policy in the layer that owns it. Bindings normalize wire data, caches store reusable data, actions own workflow decisions and recovery. Use one source of truth for related values, and cache only when bounded staleness cannot break the public contract.

## Testing

- Default client tests to integration style with real clients and live APIs. Observing the network with a `fetch` spy is fine; replacing responses is not, unless explicitly requested.
- Never build client fixtures just to satisfy a signature: no partial objects cast to `BaseClient` or `BaseSecureClient`, and no real clients with dummy config when the behavior doesn't need one.
- Prove request counts, caching, retries, and pagination in `packages/client/tests/integration`.
- When stateful policy needs controlled time or failures, extract it behind a domain-typed seam and unit test it without clients, transports, or wire fixtures. Do not add production exports or seams only to test a private schema or predicate.
- Write async-iterator tests with `for await` as consumers would.
- Add tests that protect public contracts, boundaries, or likely regressions. Skip tests that only restate a Zod refinement or a new error-union member; prefer extending an existing high-signal suite.

## Response contract

Be concise.
