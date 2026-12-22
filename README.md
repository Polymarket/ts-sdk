# Polymarket TypeScript SDK

This repository is the home for Polymarket's official TypeScript SDK packages.

## Repository Structure

This repository is organized as a pnpm workspace with SDK packages and examples.

| Package                                    | Description                                                    |
| ------------------------------------------ | -------------------------------------------------------------- |
| [`packages/client`](./packages/client)     | Official TypeScript client for building on Polymarket          |
| [`packages/types`](./packages/types)       | Shared TypeScript types for SDK packages                       |
| [`packages/bindings`](./packages/bindings) | Internal generated API bindings; not intended for direct usage |
| [`examples/scripts`](./examples/scripts)   | Runnable TypeScript scripts for common SDK workflows           |

For installation and usage, see [`packages/client`](./packages/client).

## API Compatibility

The SDK follows semantic versioning. Breaking changes ship in major releases,
with a deprecation path whenever possible. APIs marked `@experimental`, including
Perps, may change in any release.

## Local Development

### Requirements

- Node.js `>=24`
- pnpm `>=10`

Install dependencies:

```bash
nvm use
corepack install
pnpm install
```

Set up local environment variables:

```bash
cp .env.example .env
```

Then open `.env` and fill in the fields.

Build all workspace packages:

```bash
pnpm build
```

### Development Scripts

The root scripts are:

- `pnpm build` - build all workspace packages that expose a build script
- `pnpm clean` - remove package build output from `packages/*/dist`

## Contributing

We welcome bug reports, feature requests, and feedback through GitHub Issues.
See [CONTRIBUTING.md](./CONTRIBUTING.md) before proposing code changes.

## Maintainer Notes

### Publishing

Publishing is managed by the Changesets GitHub Action. Packages are published to npm through trusted publishing.

## License

This project is licensed under the [MIT License](./LICENSE).
