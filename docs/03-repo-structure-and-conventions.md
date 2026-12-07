# 03: Repo structure & conventions

## Layout

```
outside-trackie/
├─ package.json                 # private, "workspaces": ["apps/*", "packages/*"]
├─ .yarnrc.yml                  # nodeLinker: node-modules
├─ tsconfig.base.json           # strict, ES2023, moduleResolution bundler
├─ eslint.config.js  .prettierrc
├─ CLAUDE.md  README.md
├─ docker/
│  ├─ compose.dev.yml           # postgis + redis for local dev
│  └─ compose.example.yml       # production example (see 14-deployment)
├─ Dockerfile                   # multi-stage: build web + server → one image
├─ apps/
│  ├─ server/
│  │  ├─ drizzle.config.ts
│  │  └─ src/
│  │     ├─ index.ts            # entry: reads ROLE, starts api and/or worker
│  │     ├─ config.ts           # zod-validated env
│  │     ├─ db/  schema/*.ts  migrations/*.sql  client.ts  geo.ts (custom PostGIS types)
│  │     ├─ redis.ts
│  │     ├─ http/  app.ts  middleware/(auth, errors, upload)  sse.ts
│  │     ├─ modules/<feature>/  routes.ts  service.ts  repo.ts
│  │     │     auth, users, devices, tracks, ingest, query, ranges, sync, places (custom
│  │     │     maps, places, notes, lines & areas), imports, processing, summaries, live
│  │     ├─ jobs/  queues.ts  import.ts  process.ts  ha.ts  cron.ts
│  │     └─ lib/  logger.ts  errors.ts  ids.ts  ewkb.ts  crypto.ts
│  ├─ web/
│  │  └─ src/  main.tsx  routes/  features/<feature>/  map/(layers registry, MapView)  api/
│  └─ mobile/
│     ├─ app.config.ts  eas.json
│     ├─ app/                   # Expo Router: (tabs)/map, notes, tracking, settings
│     ├─ src/  db/  sync/  map/  tracker/ (JS wrapper over native module)
│     ├─ plugins/               # config plugins (network security config, permissions)
│     └─ modules/outside-tracker/
│        ├─ expo-module.config.json
│        ├─ index.ts            # typed JS API
│        └─ android/src/main/java/.../outsidetracker/
└─ packages/
   ├─ shared/     src/ types/ constants/ client/ validators/
   ├─ pipeline/   src/ stages/ live/ lod/ h3/ playback/   test/fixtures/
   ├─ importers/  src/ registry.ts  types.ts  <importer-id>/   test/fixtures/
   └─ map-styles/ src/ config.ts  palette.ts  vector.ts  overlays.ts  index.ts
```

## Internal packages

- Each package's `package.json` has `"name": "@outside/<x>"`, `"private": true`, `"type": "module"`, and `"exports": { ".": "./src/index.ts" }`.
- Consumers import TypeScript source directly. Vite, Metro and `tsx` all handle that. The production server image is bundled with `tsup`, which inlines internal packages.
- Dependencies between packages use `"@outside/shared": "workspace:*"`.
- Allowed dependency directions:

  ```
  shared  ←  pipeline  ←  server, web, mobile
  shared  ←  importers ←  server
  map-styles ← web, mobile
  ```

  `pipeline` must never import `importers` or anything Node-only.

## Root scripts (planned)

| Script                                       | Does                                                                              |
| -------------------------------------------- | --------------------------------------------------------------------------------- |
| `yarn dev`                                   | `server` (tsx watch, ROLE=all) + `web` (vite, proxy `/api` → server) concurrently |
| `yarn test`                                  | Vitest across workspaces                                                          |
| `yarn lint` / `yarn format`                  | ESLint / Prettier                                                                 |
| `yarn typecheck`                             | `tsc --noEmit` per workspace                                                      |
| `yarn workspace @outside/server db:generate` | `drizzle-kit generate` (creates a SQL migration from the schema diff)             |
| `yarn workspace @outside/server db:migrate`  | Apply migrations (also runs automatically on server start)                        |

## Code conventions

- **Feature modules** on the server: `routes.ts` (Express router, auth guards, parsing), `service.ts` (business logic, transactions), `repo.ts` (Drizzle queries and raw SQL for PostGIS).
- **Errors:** throw `AppError(code, message, status, details?)` from `lib/errors.ts`. The error middleware maps it to `{ error: { code, message, details } }`. Unknown errors become `500 internal` and are logged with the request ID.
- **Logging:** pino, one child logger per request (`req.log`) and one per job (`{ job, trackId }`). Never log tokens, password hashes or HA tokens.
- **Validation at the edges only** ([ADR 0013](adr/0013-validation-at-edges.md)):
  - **validated with zod:** `config.ts`, `ingest`, `sync`, every importer's parser output, HA messages;
  - **not validated:** ordinary CRUD bodies from our own web app. They're typed through `@outside/shared` and checked by DB constraints.
- **SQL:** use Drizzle for CRUD. Use the `sql` template tag for PostGIS (`ST_*`), bulk operations and range queries. Never build SQL by string concatenation.
- **Time:** convert at the boundary. API ms ↔ `Date` ↔ `timestamptz`. Helpers live in `@outside/shared` (`toMs`, `fromMs`, `dayKey(ts, tz)`).
- **Naming:**
  - DB: `snake_case` tables and columns.
  - TS: `camelCase` properties.
  - JSON API: `camelCase`.
  - Ingest points use short keys for payload size (`ts`, `lat`, `lon`, `acc`, …; see [06 API](06-api.md#ingest)).
- **Web features** live in `src/features/<feature>/` (components, hooks, API calls). The map layer registry lives in `src/map/layers/` ([11 Web frontend](11-web-frontend.md#map-layer-registry)).

## Testing

- **pipeline:** fixture-driven. `test/fixtures/<name>.json` holds raw points for a real (anonymised) day plus the expected flags and segments. Fixtures can be exported from the processing editor ([09 Processing](09-processing.md#fixtures)).
- **importers:** small sample files per format in `test/fixtures/`, checking the parsed records.
- **server:** integration tests against real Postgres + Redis from `docker/compose.dev.yml`, using a separate database (`outside_test`). Each test file truncates the tables it uses.
- **mobile:** unit tests for JS sync and outbox logic. The Kotlin module gets JVM unit tests for the fix store and uploader state machine, plus the manual reliability test plan in [07 Mobile app](07-mobile-app.md#reliability-test-plan).

## Git

- `main` is always deployable. Short-lived feature branches. CI (checks and tests) and security scanning (CodeQL, OSV-Scanner, Trivy; `.github/workflows/security.yml`) run on pushes to `main` and on pull requests into it.
- Releases are `vX.Y.Z` tags; the tag sets the version, and committed versions stay `0.0.0-dev` ([14 Deployment](14-deployment.md#releases)).
- Commit messages: imperative, scoped (`server: add ingest endpoint`).
- Never commit: `.env*`, keystores, `DATA_DIR` contents, `apps/mobile/android/` (generated by prebuild).
