# ADR 0019: Tag-driven releases: a GHCR image and an EAS-signed APK on GitHub Releases

- **Status:** accepted
- **Date:** 2026-12-07

## Context

The repository is public, and other people should be able to run Outside without building it. For the server that means an image they can pull and a compose file they can copy. For the phone it means an APK they can download. Two constraints shape this:

- Every installed copy of the app is signed with the keystore EAS holds for `net.tgxn.outside`. An APK signed with any other key can't install over it, and uninstalling deletes the phone's unsent points ([ADR 0010](0010-android-expo-native-tracker.md), [07](../07-mobile-app.md#builds-eas)).
- Android builds never run on a developer's machine.

## Decision

- **A pushed `v*` tag is a release, and the tag is its version.** The committed `package.json` files all stay at `0.0.0-dev`. The release workflow stamps the tag's version into every `package.json` (`scripts/set-version.mjs`) before it builds, so nobody bumps versions by hand and the tag can't disagree with what's built.
- **CI** (`.github/workflows/ci.yml`) runs on pushes to `main` and on pull requests into it, and publishes nothing. The release workflow runs it first.
- **Server:** one linux/amd64 image at `ghcr.io/tgxn/outside`, tagged `:X.Y.Z`, `:X.Y` and `:latest` (only `:X.Y.Z-pre` for a pre-release). `docker/compose.example.yml` uses that image (`OUTSIDE_VERSION`, default `latest`) and is attached to each release as `compose.yml`.
- **App:** the EAS `production` profile, built by `eas build --local` on the GitHub runner by default (`APK_BUILD_ON_EAS=true` builds on EAS's servers instead). EAS supplies the keystore and the versionCode either way. The workflow checks the APK's package name, versionName and signing certificate (`APK_CERT_SHA256`) before publishing.
- **GitHub Release** with the APK, `compose.yml`, `env.example` (from `docker/.env.example`) and `SHA256SUMS`.

## Alternatives considered

- **Versions bumped in commits (a bump script, then tag):** a second source of truth that has to be kept in step with the tag, and a commit per release that carries no change.
- **An image for every push to `main`:** unreleased schema migrations would reach anyone on that tag. Releases are the only published builds.
- **arm64 images:** not needed. Building them would mean QEMU or native arm runners, and BuildKit-only Dockerfile syntax the local legacy builder can't read.
- **Plain Gradle on the runner with the keystore exported to GitHub secrets:** the key would live in two places, and versionCodes would have to be kept ahead of EAS's remote counter by hand.
- **Always building the APK on EAS's servers:** this works and stays available as the fallback. Building on the runner avoids EAS build minutes and queue time.

## Consequences

- To release: `git tag vX.Y.Z && git push origin vX.Y.Z`.
- Repository setup: the `EXPO_TOKEN` secret, the `APK_CERT_SHA256` variable, and making the GHCR package public after the first release ([14](../14-deployment.md#releases)).
- The EAS keystore is now what public installs depend on. It needs an offline backup, and it must never be regenerated.
- Builds from the repo (preview APKs, local images) report `0.0.0-dev`, which tells them apart from releases.
- The image runs its entrypoint as root, only to make a bind-mounted `DATA_DIR` writable, and then drops to `node`.
