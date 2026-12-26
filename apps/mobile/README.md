# Outside mobile app: building and running it

The Android app is an Expo (React Native) app plus our own Kotlin module, `modules/outside-tracker`, which does the actual location recording. This page covers getting it onto a phone and working on it day to day. For how the app is designed, see [docs/07-mobile-app.md](../../docs/07-mobile-app.md).

All commands are run from the **repo root** unless a step says otherwise.

## Which build do I want?

| I want to…                                | Use                                                                                  | Runs on                      |
| ----------------------------------------- | ------------------------------------------------------------------------------------ | ---------------------------- |
| Install a released version                | **Release APK** from [GitHub Releases](https://github.com/tgxn/outside/releases)     | Anyone's phone               |
| Put the app on my phone and track with it | **Preview build** (EAS, in the cloud): [section 3](#3-install-the-app-on-your-phone) | Your phone                   |
| Change screens/JS and see it instantly    | **Dev client** + Metro: [section 4](#4-day-to-day-js-development)                    | Emulator or a spare phone    |
| Check a Kotlin or native-config change    | **Preview build**, then a quick check: [section 6](#6-checking-a-native-change)      | A spare phone, or your phone |

Rules that matter:

- **All builds go through EAS** (Expo's cloud, or `eas build --local` on a GitHub runner for releases). Nothing is compiled on your PC, so you don't need Java or the Android SDK. EAS also holds the signing key, so every build can update the last one in place, release APKs and preview builds alike.
- **Releases** are built by GitHub Actions when the release workflow is run on `main` with a version (it makes the tag too). The release's version is set only there; in the repo it's `0.0.0-dev`, which is what preview builds show. See [docs/14-deployment.md](../../docs/14-deployment.md#releases).
- **Never uninstall the app from the phone you track with.** Uninstalling **deletes the phone's unsent points**. Always install the new APK over the old one.
- Keep the dev client off the phone you track with. Use a spare phone or an emulator for development.

## 1. One-time setup

1. Node 22+ and Corepack (`corepack enable`), then `yarn install` at the repo root.
2. A server to talk to: `yarn db:up` and `yarn dev` (see the root [README](../../README.md#quick-start-development)).
3. `npm install -g eas-cli`, then `eas login`. Your Expo account needs access to the `@tgxn/outside` project; ask the owner to add you.

## 2. Make the server reachable from the phone

The app only talks to the API on port **3000** (never Vite on 5173).

- **Phone on your home Wi-Fi:** in `apps/server/.env` set `PUBLIC_URL=http://<your-PC-LAN-IP>:3000`, restart `yarn dev`, and open the firewall for TCP 3000. Check it from the phone's browser: `http://<your-PC-LAN-IP>:3000/api/v1/health` should return `{"ok":true,…}`. `PUBLIC_URL` matters because the pairing QR code contains it.
- **Emulator:** the emulator reaches your PC at `http://10.0.2.2:3000`. Pair with **Code** and type that URL.
- **Real deployment behind HTTPS with a private CA:** install that CA on the phone (Settings → Security → Encryption & credentials → Install a certificate → **CA certificate**). The app trusts user-installed CAs. Away from home Wi-Fi, connect the VPN; without it the app queues and uploads later.

Plain `http://` works; the app shows an "unencrypted" warning.

## 3. Install the app on your phone

1. Start a cloud build:

   ```sh
   yarn workspace @outside/mobile build:preview
   ```

   This uploads the project to EAS and builds a signed release APK. It takes 10–20 minutes and uses nothing on your PC while it waits. Version numbers go up automatically.

2. When it finishes, the terminal prints a link and a QR code (also on expo.dev under the project's Builds). Open it on the phone, download the APK and install it. Allow "install from this source" when Android asks.
3. Pair it. On the web app go to **Devices → Add device** and name it. In the app, tap **Scan QR** and scan the code. If the QR's URL isn't reachable from the phone, use **Code** (type the server URL and the code) or **Log in**.
4. The app opens **Settings** over the map. Work through **Permissions & health** (it opens by itself while something needs attention) until it says OK. For background location choose **Allow all the time**. Then turn recording on with the switch at the top.

To update later, run step 1 again and install the new APK over the old one. Never uninstall first.

If something looks wrong, **Settings → Debug log** shows what the tracker did, and **Settings → Export queue** shares the unsent and rejected points as NDJSON.

## 4. Day-to-day JS development

Most changes are TypeScript in `app/` and `src/`. They don't need a new build: the **dev client** loads your JS live from Metro on your PC.

1. **Once** (and again whenever native code changes; see [section 5](#5-when-do-i-need-a-new-build)), build the dev client:

   ```sh
   yarn workspace @outside/mobile build:dev
   ```

   Install it on a spare phone (or an emulator if you have one), the same way as in section 3.

2. Start Metro:

   ```sh
   yarn workspace @outside/mobile start
   ```

3. Open the dev client app. It finds Metro on the same Wi-Fi; otherwise scan the QR Metro prints. Saving a file reloads the app. Press `r` in the Metro terminal to reload by hand.

   - On an emulator, or a phone plugged in over USB, if it can't find Metro: `adb reverse tcp:8081 tcp:8081`, then connect to `http://localhost:8081`.

Before you commit, run the cheap checks:

```sh
yarn workspace @outside/mobile typecheck
yarn lint && yarn format:check
cd apps/mobile && npx expo export --platform android --output-dir /tmp/outside-bundle   # does the JS bundle build?
```

## 5. When do I need a new build?

You need a new **native build** (a dev client for development, a preview build for the phone) when you change any of:

- Kotlin in `modules/outside-tracker/android/` (the tracker, its notification, keep rules)
- `app.config.ts`: app name, permissions, plugins, **icon or splash**
- `plugins/` (config plugins)
- a dependency that has native code (most `expo-*` and `react-native-*` packages)
- images in `assets/` or the module's `res/`

Anything else (screens, hooks, sync, styles) is **JS only**: Metro reloads it, and the next preview build picks it up.

## 6. Checking a native change

After changing Kotlin, `app.config.ts`, plugins or native dependencies:

1. Run the cheap checks from [section 4](#4-day-to-day-js-development) (typecheck, lint, bundle).
2. `yarn workspace @outside/mobile build:preview`, and install it over the existing app, ideally on a spare phone first.
3. Check that it opens, the recording notification appears, and points upload (**Settings → Uploads** drains, and the track shows on the web map).

**If a preview build crashes on launch**, the usual cause is R8. Preview builds are release builds, minified by R8; dev client builds aren't, so a change can work in the dev client and still crash in preview. Build 3 crashed this way. Plug the phone in over USB and run `adb logcat` (needs only Android platform-tools) to find the missing class. Then add a keep rule in `modules/outside-tracker/android/proguard-rules.pro` and build again. Points already queued on the phone are safe; recording just stops until the fixed build is installed.

## 7. Icons, splash and notification icon

Source artwork is the brand pack in [`/assets`](../../assets/) (see its `README.txt`). The app uses copies:

| File                                                                             | Used for                                                                                    |
| -------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| `assets/icon.png`                                                                | Launcher icon (1024², opaque)                                                               |
| `assets/adaptive-icon.png`                                                       | Adaptive icon foreground, on background `#F7F1E4`                                           |
| `assets/adaptive-icon-monochrome.png`                                            | Android 13+ themed icon: a white silhouette, generated from the pack                        |
| `assets/splash-icon.png`                                                         | Splash screen (`expo-splash-screen` in `app.config.ts`): cream, or forest teal in dark mode |
| `modules/outside-tracker/android/src/main/res/drawable-*dpi/ic_stat_outside.png` | Tracking notification icon: white on transparent at 24/36/48/72/96 px                       |

The notification icon **must** be white on transparent: Android ignores its colours and draws any opaque pixel as a solid blob. If the logo changes, regenerate the silhouette rather than copying a colour logo in.

Changing any of these needs a new native build ([section 5](#5-when-do-i-need-a-new-build)).

## Troubleshooting

- **`yarn install` says "All versions … are quarantined".** Yarn refuses packages published in the last 24 h. Use a range like `~58.0.0` rather than the newest patch, or wait a day.
- **Preview build crashes on launch but the dev client works.** R8 removed something reached by reflection. See [section 6](#6-checking-a-native-change).
- **Phone can't pair or upload.** Open `<server>/api/v1/health` in the phone's browser. If that fails, it's networking (`PUBLIC_URL`, firewall, VPN), not the app. **Settings → Debug log** in the app shows each upload attempt.
- **Dev client can't find Metro.** Same Wi-Fi as the PC? Over USB, try `adb reverse tcp:8081 tcp:8081`.
- **"App not installed" when updating on the phone.** The new APK was signed with a different key, which happens if it wasn't built by EAS. Don't uninstall the old one; that deletes unsent points. Install an EAS preview build or a release APK instead.
- **Need the unsent points off a phone.** **Settings → Export queue** shares them as NDJSON.
