# Outside

Outside is a self-hosted system for recording, cleaning and exploring where you've been.

- **Android app.** Records location reliably and never drops a point. It holds every fix until the server can be reached. The app is map-first, with location notes and places that work offline.
- **Server.** Express and TypeScript, backed by Postgres + PostGIS, with Redis for sessions, job queues and live data. It stores raw points durably and refines each track in the background. It serves fast queries over a day, a month or several years.
- **Web app.** React, Vite and MapLibre. It shows tracks, playback, places, notes, overlay layers, a heatmap and fog of war. It's also where you import data and tune the processing.
- **Imports.** OwnTracks recorder exports, Google Takeout and on-device Timeline, Google Maps saved places, GPX, KML, GeoJSON, FIT and TCX files, Strava exports, and Home Assistant history.
- **Home Assistant.** Outside pushes the cleaned live position to HA over MQTT, and can pull HA trackers in as their own tracks.

## Status

**Build steps 1, 3 and 3b done; step 2 (the Android app) built and in phone testing.** Done so far:

- **Server:** auth, users, tracks (one per device), device pairing, idempotent ingest, live positions over SSE, offline sync for notes and places, the full Postgres schema.
- **Imports:** Google Takeout (Records.json, Semantic History, saved lists, My Maps), on-device Google Timeline, Google Maps places, OwnTracks recorder store, GPX, TCX, FIT, Strava, KML/KMZ, GeoJSON and CSV, with a web Imports page (analyse, map sources to tracks, run, undo).
- **Maps & library:** a personal map plus your own maps of tracks, visits and trips, layers and place lists; imported devices that hand off are grouped into one track.
- **Web app:** setup/login, maps with four themes (a day's raw points per track, overlays, days-with-data in the date picker), the library, imports, plus track (with sharing), device and user management.
- **Android app:**
  - our own Kotlin tracker (foreground service, on-phone queue, WorkManager uploader, restart after boot)
  - pairing by QR, code or login
  - Tracking tab with a health checklist
  - Map tab showing today's track plus unsent points
  - offline notes and places that sync

What's left for step 2 is the reliability tests on a real phone; step 4 (processing) is next. See [docs/15-build-order.md](docs/15-build-order.md).

The design lives in [docs/](docs/README.md). Start with [00 Vision & scope](docs/00-vision-and-scope.md), then [01 Architecture](docs/01-architecture.md).

## Install

Each [release](https://github.com/tgxn/outside/releases) has the server image, a compose file and the Android APK.

**Server (Docker):** needs Docker with Compose.

```sh
mkdir outside && cd outside
curl -fsSLO https://github.com/tgxn/outside/releases/latest/download/compose.yml
curl -fsSLo .env https://github.com/tgxn/outside/releases/latest/download/env.example
sed -i "s|^POSTGRES_PASSWORD=.*|POSTGRES_PASSWORD=$(openssl rand -hex 24)|; s|^APP_SECRET=.*|APP_SECRET=$(openssl rand -base64 32)|" .env
# set PUBLIC_URL in .env to the address phones will use, e.g. http://192.168.1.10:3000
docker compose up -d
```

Open `PUBLIC_URL` and create the first admin. Traefik, upgrades and every setting: [docs/14-deployment.md](docs/14-deployment.md).

**Android app:** download `outside-<version>.apk` from the release on the phone and install it. To update, install the new APK over the old one. **Never uninstall first**: that deletes the points the phone hasn't sent yet.

## Quick start (development)

Needs Node 22+ and Docker.

```sh
yarn install
yarn db:up                                    # Postgres + PostGIS (:55432) and Redis (:56379)
cp apps/server/.env.example apps/server/.env
yarn dev                                      # API on :3000, web on http://localhost:5173
```

1. Open http://localhost:5173 and create the first admin. The setup screen only appears while there are no users.
2. On **Devices**, click **Add device**. This creates the device and its track (same name) and shows a pairing QR code. Pair the Android app by scanning it, or use the curl commands in the same dialog to pair and send a test point. Points appear on the map live.
3. Share a track with another user from **Tracks → Edit & share**.
4. Bring in history on **Imports**: drop a Google Takeout zip, a folder or files (the page lists what it understands and where to get each export).

Checks: `yarn test` (server tests need `yarn db:up`), `yarn typecheck`, `yarn lint`, `yarn format:check`.

**Android app:** building it, installing it on a phone and the dev loop are in [apps/mobile/README.md](apps/mobile/README.md).

## Repository layout

```
apps/server          @outside/server      Express API + background workers         ✅
apps/web             @outside/web         React + Vite web app                     ✅
apps/mobile          @outside/mobile      Expo Android app + outside-tracker       ✅ (phone testing)
packages/shared      @outside/shared      API types, constants, typed client       ✅
packages/map-styles  @outside/map-styles  MapLibre themes shared by web + mobile   ✅
packages/importers   @outside/importers   streaming import parsers                 ✅
packages/pipeline    @outside/pipeline    pure-TS track processing                 (step 4)
docs/                design docs and ADRs
docker/              dev + production compose files, image entrypoint; Dockerfile at the root
.github/workflows/   CI (main and pull requests) and the tag-driven release
scripts/             set-version.mjs: stamps a release's version into every package.json
```

## License

MIT, see [LICENSE](LICENSE).
