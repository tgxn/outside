# 14: Deployment

The deployment is one app container plus Postgres + PostGIS and Redis, optionally behind Traefik. Backups are handled at the server level by the operator, so they're out of scope here.

## Image

There's a multi-stage `Dockerfile` at the repo root:

1. `node:24-alpine` installs what the server and web builds need (`yarn workspaces focus @outside/server @outside/web`). Only `apps/mobile/package.json` is copied in (so the workspace list matches `yarn.lock`); the app itself and `example-data/` are excluded by `.dockerignore`.
2. `@outside/web` is built with `vite build` → `apps/web/dist`.
3. `@outside/server` is bundled with `tsup`, including the internal packages → `apps/server/dist/index.js`. Third-party dependencies of those packages (e.g. `yauzl`, `stream-json`) stay external, like the server's own.
4. A `deps` stage runs `yarn workspaces focus @outside/server --production` to get the server's production `node_modules` only.
5. The runtime stage (`node:24-alpine`, user `node`) copies those `node_modules`, the server `dist/` (which includes `migrations/`, copied there by tsup's `onSuccess`) and the web `dist/` → `/app/public` (`WEB_DIST`).
6. `CMD ["node", "dist/index.js"]`. On start, the server runs migrations, then starts the API and/or the worker depending on `ROLE`. A `HEALTHCHECK` polls `/api/v1/health`.

In production, Express serves `/app/public` with an SPA fallback to `index.html` for client routes (extensionless paths only; a missing asset such as a stale chunk gets a 404), and `/api/v1/*` alongside it.

Verified 2026-12-01: the image builds (~210 MB), applies migrations, serves the SPA, and loads the argon2 native binary on Alpine (musl).

## Compose files (`docker/`)

Two examples, meant to be copied rather than edited in place (your copies are gitignored):

- **`compose.example.yml`** runs the app, Postgres + PostGIS and Redis on the project's default network. Only the app is reachable, on port 3000; Postgres and Redis aren't published. Data lives next to the file in `./data`, `./postgres` and `./redis`.
- **`compose.override.example.yml`** puts it behind Traefik. It joins the app to an external `traefik-net`, stops publishing port 3000 (`ports: !reset []`, Compose 2.24+), sets `TRUST_PROXY=true`, and adds the router labels (an http → https redirect and an https router with a cert resolver). Change the host, entrypoints, middleware and resolver to match your Traefik.

```sh
cd docker
cp compose.example.yml compose.yml
cp compose.override.example.yml compose.override.yml   # only if you use Traefik
cat > .env <<EOF
POSTGRES_PASSWORD=$(openssl rand -hex 24)
APP_SECRET=$(openssl rand -base64 32)
PUBLIC_URL=https://outside.example.int
EOF
docker compose up -d --build
```

`PUBLIC_URL` is the address phones use to reach the server (it goes into pairing QR codes); behind Traefik it's the host in the router rule. The password is hex because it's embedded in `DATABASE_URL`. Docker Compose merges `compose.override.yml` into `compose.yml` automatically.

Notes:

- **Home Assistant push (step 6):** the app must reach your MQTT broker. If the broker runs in another compose project, join the app to that project's network (commented out as `mqtt-net` in the override) and use the broker's service name, e.g. `mqtt://mosquitto:1883`.
- `docker/compose.dev.yml` runs only `postgres` and `redis`, with published ports, for local development.
- The SSE endpoint is long-lived. Traefik passes it through fine; keep response buffering off (the default).
- Multi-GB uploads: Traefik has no body size limit by default. Express streams uploads to disk, capped by `UPLOAD_MAX_BYTES`.

## Environment reference

| Variable                    | Default                                          | Purpose                                                                                                                                                                              |
| --------------------------- | ------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `NODE_ENV`                  | `production` in the image                        | `development` \| `production` \| `test`                                                                                                                                              |
| `PORT`                      | `3000`                                           | HTTP port                                                                                                                                                                            |
| `DATABASE_URL`              | none (required)                                  | Postgres connection                                                                                                                                                                  |
| `REDIS_URL`                 | none (required)                                  | Redis connection                                                                                                                                                                     |
| `PUBLIC_URL`                | none (required)                                  | External base URL. Used in pairing QR codes and for cookie `Secure`                                                                                                                  |
| `APP_SECRET`                | none (required)                                  | At least 32 characters (use random bytes, base64). Will key AES-256-GCM encryption of integration secrets (step 6). **Changing it then makes stored integration secrets unreadable** |
| `DATA_DIR`                  | `./data` (`/data` in the image)                  | Uploads (`uploads/`, deleted when an import finishes) and the import inbox (`inbox/`; symlinks inside it are followed)                                                               |
| `ROLE`                      | `all`                                            | `api` \| `worker` \| `all`                                                                                                                                                           |
| `TRUST_PROXY`               | `true`                                           | Express `trust proxy` (behind Traefik)                                                                                                                                               |
| `LOG_LEVEL`                 | `info`                                           | pino level                                                                                                                                                                           |
| `SESSION_TTL_DAYS`          | `30`                                             | Sliding web session lifetime                                                                                                                                                         |
| `UPLOAD_MAX_BYTES`          | `21474836480` (20 GB)                            | Cap on one upload request (all files together) and on a zip's extracted size                                                                                                         |
| `KEEP_VERSIONS`             | `2`                                              | Old processing versions kept per track (besides the active one)                                                                                                                      |
| `TLS_PIN_SHA256`            | none                                             | Optional certificate fingerprint to include in pairing QR codes                                                                                                                      |
| `MAP_VECTOR_TILEJSON`       | OpenFreeMap planet TileJSON                      | Vector tile source for Light, Dark and Muted ([12](12-maps-and-themes.md))                                                                                                           |
| `MAP_GLYPHS` / `MAP_SPRITE` | OpenFreeMap                                      | Font and sprite URLs                                                                                                                                                                 |
| `MAP_RASTER_OSM`            | `https://tile.openstreetmap.org/{z}/{x}/{y}.png` | OSM Standard raster source                                                                                                                                                           |
| `WEB_DIST`                  | unset (`/app/public` in the image)               | Built web app to serve; unset in dev, where Vite serves it                                                                                                                           |
| `MIGRATIONS_DIR`            | next to the bundle                               | Where the server finds its SQL migrations                                                                                                                                            |
| `APP_VERSION`               | `0.1.0-dev` (build arg in the image)             | Reported by `/health`                                                                                                                                                                |

MQTT and Home Assistant connection details aren't environment variables. They're set in the web UI and stored encrypted in `integrations` ([13](13-home-assistant.md)).

## Phones, VPN and certificates

- Phones reach `PUBLIC_URL` on home Wi-Fi or over the VPN. Off-network, the tracker quietly queues ([07](07-mobile-app.md#upload)).
- If your certificates come from a private CA, install that CA on each phone once. If not, use certificate pinning at pairing ([05](05-auth-and-permissions.md#tls-private-ca-and-self-signed-endpoints)).

## Upgrades

1. Pull or build the new image, then `docker compose up -d outside`.
2. Migrations run automatically on start. A failed migration stops startup, and the previous container keeps the data untouched.
3. If `@outside/pipeline`'s `PIPELINE_VERSION` changed, the daily cron re-processes tracks in the background. Existing versions are served meanwhile.

## Observability

- pino JSON logs to stdout (`docker compose logs -f outside`). Each request and job logs a `reqId` or `jobId`.
- `GET /api/v1/health` for uptime checks.
- The web **Devices** page shows phone health (last seen, queue, permissions). The web **Imports** page and the track **Versions** tab show job status.
