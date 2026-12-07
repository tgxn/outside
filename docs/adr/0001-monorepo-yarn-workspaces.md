# ADR 0001: Monorepo with Yarn 4 workspaces

- **Status:** accepted
- **Date:** 2026-12-01

## Context

Server, web, mobile and shared logic (API types, the processing pipeline, map styles) must stay in sync. The pipeline runs both in the worker and in the browser, and the map styles are used by both web and mobile. You already use Yarn.

## Decision

One repository with **Yarn 4 workspaces** (`apps/*`, `packages/*`) and `nodeLinker: node-modules`. Internal packages are named `@outside/<name>` and export TypeScript source directly (`"exports": "./src/index.ts"`), with no per-package build. The production server is bundled with `tsup`. There's no Turborepo or Nx for now: plain workspace scripts are enough.

## Alternatives considered

- **Separate repos:** the shared types and pipeline would need publishing and versioning. Too much ceremony for one developer.
- **pnpm:** excellent, but its symlinked layout needs extra Metro configuration, and you already use Yarn.
- **Yarn PnP:** Expo, Metro and some native tooling still assume a `node_modules` folder.

## Consequences

- A single `yarn install` and a single lockfile. Atomic changes across server, web and mobile.
- Consumers must be able to compile TS from workspace packages. Vite, Metro and tsx all can.
- If build times grow, Turborepo can be added later without restructuring.
