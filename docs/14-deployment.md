# 14: Deployment

The deployment is one app container plus Postgres + PostGIS and Redis, optionally behind Traefik. Backups are handled at the server level by the operator, so they're out of scope here.

## Image

Releases publish it to **`ghcr.io/tgxn/outside`** (linux/amd64): `:0.2.0`, `:0.2` and `:latest` for a stable release, and only `:0.2.0-rc.1` for a pre-release ([Releases](#releases)). There is no image for unreleased commits; build one from source with `docker build -t outside .`.

There's a multi-stage `Dockerfile` at the repo root:

1. `node:24-alpine` installs what the server and web builds need (`yarn workspaces focus @outside/server @outside/web`). Only `apps/mobile/package.json` is copied in (so the workspace list matches `yarn.lock`); the app itself and `example-data/` are excluded by `.dockerignore`.
2. `@outside/web` is built with `vite build` → `apps/web/dist`.
3. `@outside/server` is bundled with `tsup`, including the internal packages → `apps/server/dist/index.js`. Third-party dependencies of those packages (e.g. `yauzl`, `stream-json`) stay external, like the server's own.
4. A `deps` stage runs `yarn workspaces focus @outside/server --production` to get the server's production `node_modules` only.
5. The runtime stage (`node:24-alpine`) copies those `node_modules`, the server `dist/` (which includes `migrations/`, copied there by tsup's `onSuccess`) and the web `dist/` → `/app/public` (`WEB_DIST`). The `APP_VERSION` build arg (the release tag's version; `0.0.0-dev` otherwise) is what `/health` reports.
6. The entrypoint (`docker/entrypoint.sh`) starts as root only to make `DATA_DIR` writable by the `node` user (uid 1000), then runs `CMD ["node", "dist/index.js"]` as `node` via `su-exec`. It's there because Compose creates a missing bind-mounted `./data` owned by root, which `node` can't write to, so the first upload would fail. If compose sets `user:`, the entrypoint leaves ownership alone and runs as that user. On start, the server runs migrations, then starts the API and/or the worker depending on `ROLE`. A `HEALTHCHECK` polls `/api/v1/health`.

The Dockerfile works with the legacy builder too (`docker build` without buildx), so it avoids BuildKit-only syntax such as `FROM --platform=$BUILDPLATFORM` and `COPY --chmod`.

In production, Express serves `/app/public` with an SPA fallback to `index.html` for client routes (extensionless paths only; a missing asset such as a stale chunk gets a 404), and `/api/v1/*` alongside it.

Verified 2026-12-01: the image builds (~210 MB), applies migrations, serves the SPA, and loads the argon2 native binary on Alpine (musl).

## Install with Docker Compose

These files live in `docker/`:

- **`compose.example.yml`** runs the published image (`ghcr.io/tgxn/outside:${OUTSIDE_VERSION:-latest}`), Postgres + PostGIS and Redis on the project's default network. Only the app is reachable, on port 3000; Postgres and Redis aren't published. Data lives next to the file in `./data`, `./postgres` and `./redis`. Every release attaches it as `compose.yml`.
- **`.env.example`** lists the variables the compose file reads (`POSTGRES_PASSWORD`, `APP_SECRET`, `PUBLIC_URL`, `OUTSIDE_VERSION`) with what each one is for. Every release attaches it as `env.example`. Compose refuses to start while either secret is empty.
- **`compose.override.example.yml`** puts it behind Traefik. It joins the app to an external `traefik-net`, stops publishing port 3000 (`ports: !reset []`, Compose 2.24+), sets `TRUST_PROXY=uniquelocal` (Traefik reaches the app over a private Docker network; give `traefik-net`'s subnet from `docker network inspect traefik-net` to trust it alone), and adds the router labels (an http → https redirect and an https router with a cert resolver). Change the host, entrypoints, middleware and resolver to match your Traefik.

```sh
mkdir outside && cd outside
curl -fsSLO https://github.com/tgxn/outside/releases/latest/download/compose.yml
curl -fsSLo .env https://github.com/tgxn/outside/releases/latest/download/env.example
# generate both secrets in .env, then set PUBLIC_URL in it:
sed -i "s|^POSTGRES_PASSWORD=.*|POSTGRES_PASSWORD=$(openssl rand -hex 24)|; s|^APP_SECRET=.*|APP_SECRET=$(openssl rand -base64 32)|" .env
# only if you use Traefik:
curl -fsSLo compose.override.yml https://raw.githubusercontent.com/tgxn/outside/main/docker/compose.override.example.yml
docker compose up -d
```

`PUBLIC_URL` is the address phones use to reach the server (it goes into pairing QR codes); behind Traefik it's the host in the router rule. The password is hex because it's embedded in `DATABASE_URL`, and Postgres keeps the one it was first started with. Docker Compose merges `compose.override.yml` into `compose.yml` automatically. From a clone of the repo the same works in `docker/` with `cp compose.example.yml compose.yml` and `cp .env.example .env` (your copies there are gitignored).

**Run your own build** with the same file: `docker build -t ghcr.io/tgxn/outside:local .` at the repo root, then `OUTSIDE_VERSION=local` in `.env`. Compose uses a local image when there is one and only pulls when it's missing.

Notes:

- **Home Assistant push (step 6):** the app must reach your MQTT broker. If the broker runs in another compose project, join the app to that project's network (commented out as `mqtt-net` in the override) and use the broker's service name, e.g. `mqtt://mosquitto:1883`.
- `docker/compose.dev.yml` runs only `postgres` and `redis`, with published ports, for local development.
- The SSE endpoint is long-lived. Traefik passes it through fine; keep response buffering off (the default).
- Multi-GB uploads: Traefik has no body size limit by default. Express streams uploads to disk, capped by `UPLOAD_MAX_BYTES`.

## Environment reference

| Variable                    | Default                                          | Purpose                                                                                                                                                                                                                                                                                                                                                                                       |
| --------------------------- | ------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `NODE_ENV`                  | `production` in the image                        | `development` \| `production` \| `test`                                                                                                                                                                                                                                                                                                                                                       |
| `PORT`                      | `3000`                                           | HTTP port                                                                                                                                                                                                                                                                                                                                                                                     |
| `DATABASE_URL`              | none (required)                                  | Postgres connection                                                                                                                                                                                                                                                                                                                                                                           |
| `REDIS_URL`                 | none (required)                                  | Redis connection                                                                                                                                                                                                                                                                                                                                                                              |
| `PUBLIC_URL`                | none (required)                                  | External base URL. Used in pairing QR codes and for cookie `Secure`                                                                                                                                                                                                                                                                                                                           |
| `APP_SECRET`                | none (required)                                  | At least 32 characters (use random bytes, base64). Will key AES-256-GCM encryption of integration secrets (step 6). **Changing it then makes stored integration secrets unreadable**                                                                                                                                                                                                          |
| `DATA_DIR`                  | `./data` (`/data` in the image)                  | Uploads (`uploads/`, deleted when an import finishes) and the import inbox (`inbox/`; symlinks inside it are followed)                                                                                                                                                                                                                                                                        |
| `ROLE`                      | `all`                                            | `api` \| `worker` \| `all`                                                                                                                                                                                                                                                                                                                                                                    |
| `TRUST_PROXY`               | `false`                                          | Which peers may set `X-Forwarded-For`/`-Proto` (Express `trust proxy`). Behind a proxy, **list it**: addresses, subnets or `loopback`/`linklocal`/`uniquelocal`, comma-separated (e.g. `172.18.0.0/16`); a hop count also works. `true` trusts every hop, `false` none: then everyone behind a proxy counts as one client. An entry that isn't an address, subnet or range name stops startup |
| `LOG_LEVEL`                 | `info`                                           | pino level                                                                                                                                                                                                                                                                                                                                                                                    |
| `SESSION_TTL_DAYS`          | `30`                                             | Sliding web session lifetime                                                                                                                                                                                                                                                                                                                                                                  |
| `UPLOAD_MAX_BYTES`          | `21474836480` (20 GB)                            | Cap on one upload request (all files together) and on a zip's extracted size                                                                                                                                                                                                                                                                                                                  |
| `AUTH_RATE_LIMIT`           | `10`                                             | Login, setup and pairing attempts per minute per client before 429 (`0` turns it off). Behind a proxy, set `TRUST_PROXY` so clients are told apart                                                                                                                                                                                                                                            |
| `KEEP_VERSIONS`             | `2`                                              | Old processing versions kept per track (besides the active one)                                                                                                                                                                                                                                                                                                                               |
| `TLS_PIN_SHA256`            | none                                             | Optional certificate fingerprint to include in pairing QR codes                                                                                                                                                                                                                                                                                                                               |
| `MAP_VECTOR_TILEJSON`       | OpenFreeMap planet TileJSON                      | Vector tile source for Light, Dark and Muted ([12](12-maps-and-themes.md))                                                                                                                                                                                                                                                                                                                    |
| `MAP_GLYPHS` / `MAP_SPRITE` | OpenFreeMap                                      | Font and sprite URLs                                                                                                                                                                                                                                                                                                                                                                          |
| `MAP_RASTER_OSM`            | `https://tile.openstreetmap.org/{z}/{x}/{y}.png` | OSM Standard raster source                                                                                                                                                                                                                                                                                                                                                                    |
| `WEB_DIST`                  | unset (`/app/public` in the image)               | Built web app to serve; unset in dev, where Vite serves it                                                                                                                                                                                                                                                                                                                                    |
| `MIGRATIONS_DIR`            | next to the bundle                               | Where the server finds its SQL migrations                                                                                                                                                                                                                                                                                                                                                     |
| `APP_VERSION`               | `0.0.0-dev` (build arg in the image)             | Reported by `/health`. Release images carry the tag's version                                                                                                                                                                                                                                                                                                                                 |

MQTT and Home Assistant connection details aren't environment variables. They're set in the web UI and stored encrypted in `integrations` ([13](13-home-assistant.md)).

## Phones, VPN and certificates

- Phones reach `PUBLIC_URL` on home Wi-Fi or over the VPN. Off-network, the tracker quietly queues ([07](07-mobile-app.md#upload)).
- If your certificates come from a private CA, install that CA on each phone once. If not, use certificate pinning at pairing ([05](05-auth-and-permissions.md#tls-private-ca-and-self-signed-endpoints)).

## Upgrades

1. `docker compose pull && docker compose up -d`. If you pin `OUTSIDE_VERSION` in `.env`, change it first. Check the release notes for changes to `compose.yml`.
2. Migrations run automatically on start. A failed migration stops startup, and the previous container keeps the data untouched.
3. If `@outside/pipeline`'s `PIPELINE_VERSION` changed, the worker re-processes every track in the background when it starts. Existing versions are served meanwhile.

### Upgrading from 0.3

0.4 started afresh ([ADR 0021](adr/0021-fresh-start.md)): it can't use a 0.3 database. Pointed at one, the server logs "database migration failed" and exits, leaving the database as it was.

1. **Keep what you want first.** On 0.3, **Tracks → Export** each track worth keeping (one JSON file per track). Collections and places aren't in those files: keep the files you imported them from (Google Takeout, My Maps KMZs, …).
2. **Remove the old data:** `docker compose down -v` (or delete the Postgres volume), then start 0.4 with `docker compose pull && docker compose up -d`. Set up the admin account again.
3. **Bring it back:** import the track files and your source files on the **Imports** page.
4. **Phones:** uninstall the 0.3 app (this deliberately discards anything it hadn't sent), install the 0.4 APK and pair again. A 0.3 app can still upload GPS points to 0.4, but can't sync notes and places.

## Releases

Merge into `main` as usual, then start a release by hand with its version. The version you give is the only place one is set, and the workflow creates the tag and the release ([ADR 0019](adr/0019-tag-driven-releases.md)):

- **On GitHub:** Actions → **Release** → **Run workflow**, leave the branch on `main`, enter the version (`0.2.0`; `0.2.0-rc.1` makes a pre-release; a leading `v` is fine).
- **From a terminal:** `gh workflow run release.yml -f version=0.2.0`.

The release is built from the commit `main` was at when the run started, and that's the commit tagged `v0.2.0`. The committed `package.json` files all say `0.0.0-dev`. `.github/workflows/release.yml` then:

1. **Checks** the version, that the run is on `main` and that the tag `v0.2.0` doesn't exist yet (or is already on this commit, when re-running). Then it runs CI (the same workflow as pushes to `main` and pull requests: typecheck, lint, format and tests against Postgres + Redis).
2. **Image:** stamps the version into every `package.json` (`scripts/set-version.mjs`), builds the Dockerfile with `APP_VERSION` set, and pushes `ghcr.io/tgxn/outside:0.2.0`, `:0.2` and `:latest` (a pre-release gets only its own tag).
3. **APK:** stamps the version the same way, so `app.config.ts` gives the APK that versionName, then builds the EAS `production` profile. By default that's `eas build --local` on the GitHub runner (no EAS build minutes); with the repository variable `APK_BUILD_ON_EAS=true` it builds on EAS's servers instead. Either way EAS supplies the signing keystore and the next versionCode. The job then checks the APK's package name, versionName and signing certificate before it's published.
4. **Tag and GitHub Release:** tags the commit `v0.2.0` and creates the release, titled `v0.2.0` like its tag, with `outside-0.2.0.apk`, `compose.yml` and `env.example` (copies of `docker/compose.example.yml` and `docker/.env.example`; GitHub renames assets that start with a dot) and `SHA256SUMS`, plus notes on installing and upgrading, followed by the changelog generated since the previous release.

Nothing is tagged until the image and the APK have built, so a run that fails before the last job leaves no tag behind. Re-run it from the Actions page, or start a new run with the same version. Re-running the release job on an existing release replaces its files. Pushing a `v*` tag yourself no longer starts a release.

One-time setup on GitHub:

- **Secret `EXPO_TOKEN`:** an Expo access token (expo.dev → Account settings → Access tokens) for an account that can build `@tgxn/outside`.
- **Variable `APK_CERT_SHA256`:** the SHA-256 fingerprint of the app's signing certificate, from `eas credentials -p android` or from the warning the first release prints. Once it's set, a release fails instead of publishing an APK that phones can't install over their current app.
- **Package visibility:** GHCR makes a new package private. After the first release, open the package (Your profile → Packages → `outside`) → Package settings → Change visibility → Public, or `docker compose pull` fails for everyone else.
- Keep an offline backup of the keystore (`eas credentials -p android` → download). If it's ever lost, no future APK can update an installed app.

## Observability

- pino JSON logs to stdout (`docker compose logs -f outside`). Each request and job logs a `reqId` or `jobId`.
- `GET /api/v1/health` for uptime checks.
- The web **Devices** page shows phone health (last seen, queue, permissions). The web **Imports** page and the track **Versions** tab show job status.
