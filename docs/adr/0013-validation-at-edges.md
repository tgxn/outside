# ADR 0013: Runtime validation only at the edges

- **Status:** accepted
- **Date:** 2026-12-01

## Context

We control both ends of most API calls (our web app and our mobile app), and shared TypeScript types already describe the contract. Validating every request with a runtime schema adds code for little benefit. Some inputs, though, come from outside our control or are expensive to get wrong.

## Decision

Shared TypeScript types in `@outside/shared` are the contract. **Runtime validation (zod) is used only at the edges:**

| Edge                                           | Why                                                                                                                               |
| ---------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| Env config (`config.ts`)                       | Fail fast on misconfiguration                                                                                                     |
| Ingest (`POST /ingest/points`)                 | Raw points are durable. A buggy app version could otherwise write garbage permanently. Validation is per point, with `rejected[]` |
| Sync (`POST /sync`)                            | Offline clients can be several app versions old                                                                                   |
| Importer output                                | External file formats are messy and change without notice                                                                         |
| Home Assistant messages and integration config | External system                                                                                                                   |
| Uploads (multipart metadata)                   | External input                                                                                                                    |

Everything else (CRUD from our own web app) relies on TypeScript types plus **database constraints** (NOT NULL, CHECK, FK, UNIQUE). Constraint violations map to `400` / `409` errors.

## Alternatives considered

- **Validate everything** (zod or OpenAPI on every route): more code and duplication for little gain at this scale.
- **Validate nothing:** risks permanent bad data in raw storage and silent import corruption.

## Consequences

- Less boilerplate. The validated edges are listed and easy to audit.
- A web bug can still send a wrong-shaped CRUD body. The database or service rejects it, at worst with a less friendly error.
