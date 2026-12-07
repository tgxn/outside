## Install

**Server (Docker):** `${IMAGE}:${VERSION}`

- New install: put `compose.yml` (below) in an empty folder, save `env.example` next to it as `.env` and fill it in, then run `docker compose up -d`. Step by step: [Deployment](https://github.com/${REPO}/blob/${TAG}/docs/14-deployment.md#install-with-docker-compose).
- Upgrade: `docker compose pull && docker compose up -d`. Migrations run when the server starts. If you pin versions, set `OUTSIDE_VERSION=${VERSION}` in `.env` first.

**Android app:** `outside-${VERSION}.apk` (versionCode ${VERSION_CODE})

- Download it on the phone and open it. Android asks once to allow installs from your browser.
- To update, install it **over** the app you already have. Never uninstall first: that deletes the points the phone hasn't sent yet.

`SHA256SUMS` lists the checksums of the files below.
