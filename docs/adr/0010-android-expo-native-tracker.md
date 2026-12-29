# ADR 0010: Android-only Expo app with our own Kotlin tracker, built with EAS

- **Status:** accepted
- **Date:** 2026-12-01

## Context

The tracker must be reliable: it keeps running in the background, survives reboots and process death, gives control over when it uploads, and **never loses a point**. The app is Android only. You have an EAS account with paid build runners. The app is also a map-first viewer with offline notes.

## Decision

- **Expo** (dev client, Expo Router) for the app UI. **Android only.**
- **Our own Kotlin Expo Module, `outside-tracker`**, owns everything that must work without JS:
  - a foreground location service (FusedLocationProviderClient) with modes;
  - a Room/SQLite fix store where every fix is written first;
  - a WorkManager uploader (batches, backoff, reachability probe, policies);
  - a boot receiver;
  - EncryptedSharedPreferences for the token and certificate pin;
  - an OkHttp client with certificate pinning, also installed as React Native's OkHttp factory.

  This is the same architecture OwnTracks uses.

- **Builds:** **EAS Build** with `development` (dev client APK), `preview` (internal release APK) and `production` profiles. (Local `expo prebuild` + Gradle was the fallback; see the 2026-12-08 amendment.)

## Alternatives considered

- **Transistorsoft `react-native-background-geolocation`:** mature, with motion detection, a SQLite queue and HTTP sync. But Android release builds need a paid licence, and there's less control over its queue (for example its `maxDaysToPersist` pruning) and its upload format.
- **`expo-location` + `expo-task-manager`:** free and simple, but JS-driven. It's weaker after the OS kills the app and has no restart on boot, which risks gaps.
- **Cross-platform (iOS too):** not needed. Android only keeps the native module to one platform.

## Consequences

- About 1–2 k lines of Kotlin to write and maintain, with JVM unit tests for the store and uploader.
- Full control over durability rules ("never delete unsent"), upload timing and the request format.
- A dev client build is needed for development (no Expo Go).
- Android background rules change between OS versions. The reliability test plan ([07](../07-mobile-app.md#reliability-test-plan)) is re-run on OS and app upgrades.

## Amendment (2026-12-02, step 2 as built)

The module was built with smaller pieces than listed above: a plain `SQLiteOpenHelper` fix store instead of Room, `HttpURLConnection` instead of OkHttp, and a small Android Keystore AES-GCM helper instead of the deprecated EncryptedSharedPreferences. Certificate pinning (TOFU) is deferred; installing the CA on the phone covers HTTPS for now. The decision itself (Expo + our own Kotlin module, built with EAS) is unchanged. Details: [07 Mobile app](../07-mobile-app.md#outside-tracker-native-module).

## Amendment (2026-12-08)

No local builds at all: no `expo prebuild`, Gradle or emulator runs on the development machine (they made it unusable). Every Android build goes through EAS, native changes are checked on a `preview` build, and release APKs are built by the release workflow ([ADR 0019](0019-tag-driven-releases.md)). Checks for a mobile change are typecheck, lint and an `expo export` bundle check.
