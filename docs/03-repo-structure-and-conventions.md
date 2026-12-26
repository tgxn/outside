# 03: Repo structure & conventions

## Layout

```
outside/
├─ package.json                 # private, "workspaces": ["apps/*", "packages/*"]
├─ .yarnrc.yml                  # nodeLinker: node-modules
├─ tsconfig.base.json           # strict, ES2023, moduleResolution bundler
├─ eslint.config.js  .prettierrc
├─ CLAUDE.md  README.md
├─ docker/
│  ├─ compose.dev.yml           # postgis + redis for local dev
│  └─ compose.example.yml       # production example (see 14-deployment), + the Traefik override
├─ Dockerfile                   # multi-stage: build web + server → one image
├─ apps/
│  ├─ server/
│  │  ├─ drizzle.config.ts
│  │  └─ src/
│  │     ├─ index.ts            # entry: migrates, then starts the API and/or the worker (ROLE)
│  │     ├─ worker.ts           # queue processors and the 30 s processing tick
│  │     ├─ config.ts  context.ts  redis.ts
│  │     ├─ db/  schema/*.ts  migrations/  client.ts  geo.ts (PostGIS types)  points.ts (the points insert)
│  │     │     sql.ts (atMs/msOf time conversion, TOUCH, inTx, like, pageOf)
│  │     ├─ http/  app.ts  auth.ts (sessions, device tokens, CSRF guard)  errors.ts  rateLimit.ts
│  │     ├─ modules/<area>/  routes.ts (+ service.ts where there's logic to share)
│  │     │     auth, users, devices, tracks, ingest, live, sync, imports, processing, summaries,
│  │     │     query (/points), ranges (/days, /lines, /segments),
│  │     │     places (collections, folders, places, notes, lines & areas, styles), system
│  │     ├─ jobs/queues.ts      # Bee-Queue queues: import, process
│  │     ├─ live/               # SSE fan-out over Redis pub/sub
│  │     └─ lib/  body.ts (request checks)  errors.ts  ids.ts  ewkb.ts  logger.ts  passwords.ts  tokens.ts
│  ├─ web/src/                  # by what the app shows (11-web-frontend.md#code-layout-appswebsrc)
│  │     map/  tracks/  collections/  devices/  imports/  processing/  admin/  auth/
│  │     layout/  components/  lib/ (pure helpers)  api.ts (client, query keys)  queries.ts  live.ts
│  └─ mobile/
│     ├─ app.config.ts  eas.json
│     ├─ app/                   # Expo Router: (paired)/map, settings, places, layers; pair, edit, debug
│     ├─ src/                   # db.ts, content.ts (local CRUD + outbox), sync.ts, session.tsx, …, lib/ (pure helpers)
│     ├─ plugins/               # config plugin (network security config, permissions)
│     └─ modules/outside-tracker/
│        ├─ expo-module.config.json
│        ├─ index.ts            # typed JS API
│        └─ android/src/main/java/net/tgxn/outside/tracker/
└─ packages/
   ├─ shared/     src/ types.ts  constants.ts  time.ts  ranges.ts  calendar.ts  lines.ts  client.ts  validators.ts
   ├─ pipeline/   src/ stages/  config.ts  run.ts  live.ts  geo.ts  fixture.ts   test/fixtures/
   ├─ importers/  src/ registry.ts  types.ts  <importer>/  util/   test/fixtures/
   └─ map-styles/ src/ config.ts  palette.ts  vector.ts  overlays.ts  markers.ts  markerRaster.ts  index.ts
```

## Internal packages

- Each package's `package.json` has `"name": "@outside/<x>"`, `"private": true`, `"type": "module"`, and `"exports": { ".": "./src/index.ts" }`.
- Consumers import TypeScript source directly. Vite, Metro and `tsx` all handle that. The production server image is bundled with `tsup`, which inlines internal packages.
- Dependencies between packages use `"@outside/shared": "workspace:*"`.
- Allowed dependency directions:

  ```
  shared  ←  pipeline  ←  importers, server, web, mobile
  shared  ←  importers ←  server
  map-styles ← web, mobile
  ```

  `pipeline` must never import `importers` or anything Node-only.

## Root scripts

| Script                                       | Does                                                                              |
| -------------------------------------------- | --------------------------------------------------------------------------------- |
| `yarn dev`                                   | `server` (tsx watch, ROLE=all) + `web` (vite, proxy `/api` → server) concurrently |
| `yarn test`                                  | Vitest across workspaces                                                          |
| `yarn lint` / `yarn format`                  | ESLint / Prettier                                                                 |
| `yarn typecheck`                             | `tsc --noEmit` per workspace                                                      |
| `yarn workspace @outside/server db:generate` | `drizzle-kit generate` (creates a SQL migration from the schema diff)             |
| `yarn workspace @outside/server db:migrate`  | Apply migrations (also runs automatically on server start)                        |

## Code conventions

- **Server modules** by area: `routes.ts` (Express router, auth guards, request checks with `lib/body.ts`) and, where logic is shared or long, `service.ts` (business logic, transactions, SQL).
- **Errors:** throw an `AppError(status, code, message, details?)` from `lib/errors.ts` (helpers: `badRequest`, `notFound`, `conflict`, …). The error middleware maps it to `{ error: { code, message, details } }`. Unknown errors become `500 internal` and are logged with the request ID.
- **Logging:** pino, one child logger per request (`req.log`) and one per job (`{ job, trackId }`). Never log tokens, password hashes or HA tokens.
- **Validation at the edges only** ([ADR 0013](adr/0013-validation-at-edges.md)):
  - **validated with zod:** `config.ts`, `ingest`, `sync`, external file parsing (and HA messages, step 6);
  - **shape-checked only** (`lib/body.ts`): ordinary bodies from our own web app, the import run request included. They're typed through `@outside/shared` and checked by DB constraints.
- **SQL:** use Drizzle for CRUD. Use the `sql` template tag or parameterised raw SQL for PostGIS (`ST_*`), bulk operations and range queries; never concatenate values into SQL. Shared pieces are in `db/sql.ts`: `atMs(param)` / `msOf(column)` convert between epoch ms and `timestamptz`, `TOUCH` bumps a synced row, `inTx` runs a transaction, `pageOf` reads `limit`/`offset`.
- **Time:** convert at the boundary. API ms ↔ `timestamptz` (SQL builds `timestamptz` from integer ms). Helpers live in `@outside/shared` (`dayKey(ts, tz)`, `dayRange`, `zonedTime`, `isDayKey`).
- **Naming:**
  - DB: `snake_case` tables and columns.
  - TS: `camelCase` properties.
  - JSON API: `camelCase`.
  - Ingest points use short keys for payload size (`ts`, `lat`, `lon`, `acc`, …; see [06 API](06-api.md#ingest)).
- **Web:** a folder per part of the app, pure helpers in `src/lib/`, every query key in `qk` (`src/api.ts`), queries several pages share in `src/queries.ts` ([11 Web frontend](11-web-frontend.md#code-layout-appswebsrc)).

## Testing

- **pipeline:** fixture-driven. `test/fixtures/<name>.json` holds raw points for a real (anonymised) day plus the expected flags and segments. Fixtures can be exported from the processing editor ([09 Processing](09-processing.md#fixtures)).
- **importers:** small sample files per format in `test/fixtures/`, checking the parsed records.
- **server:** integration tests against real Postgres + Redis from `docker/compose.dev.yml`, using a separate database (`outside_test`). Each test file truncates the tables it uses.
- **web:** unit tests for the pure helpers in `src/lib/` and the map's colouring maths (`apps/web/test/`).
- **mobile:** unit tests for the pure helpers in `src/lib/` (`apps/mobile/test/`: track lines, markers, motion, the range title, weeks of a year). Planned: the JS sync and outbox logic, and JVM tests for the fix store and uploader. The manual reliability test plan is in [07 Mobile app](07-mobile-app.md#reliability-test-plan).

## Git

- `main` is always deployable. Each change is a short-lived feature branch and one pull request, and the PR updates the docs it touches and its line in [15](15-build-order.md). CI (checks and tests) and security scanning (CodeQL, OSV-Scanner, Trivy; `.github/workflows/security.yml`) run on pushes to `main` and on pull requests into it.
- Releases are started by hand on `main` with a version; the release workflow stamps it in, builds, and creates the `vX.Y.Z` tag. Committed versions stay `0.0.0-dev` ([14 Deployment](14-deployment.md#releases)).
- Commit messages: imperative, scoped (`server: add ingest endpoint`).
- Never commit: `.env*`, keystores, `DATA_DIR` contents, `apps/mobile/android/` (generated by prebuild).
