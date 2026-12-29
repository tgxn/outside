# 05: Auth & permissions

## Principles

- Every account lives in Postgres `users`. Passwords are hashed with **argon2id** (`@node-rs/argon2`, default parameters at or above the OWASP minimum).
- **Tokens are opaque random strings** (32 bytes, base64url). Only their **sha256** is stored. Using sha256 rather than argon2 is fine here because tokens are high-entropy.
- There are two kinds of credential:
  - **Web sessions:** short-lived, sliding, stored in Redis.
  - **Device tokens:** long-lived, never expire, revocable, stored (hashed) in Postgres and looked up there directly.

## First-run setup

`GET /api/v1/auth/setup` returns `{ needed: true }` while `users` is empty. `POST /api/v1/auth/setup { username, password, displayName, timezone }` creates the first **admin** and logs them in. Once any user exists, setup returns `409`.

## Web sessions

- `POST /auth/login { username, password }` → `Set-Cookie: outside_session=<token>`. The cookie is `HttpOnly`, `SameSite=Lax`, `Secure` when `PUBLIC_URL` is https, with a 30-day sliding expiry.
- The Redis key is `sess:{sha256}` holding `{ userId, createdAt }`. Each request refreshes the TTL.
- `POST /auth/logout` deletes the key.
- **CSRF:** `SameSite=Lax`, and every write that uses the cookie must send the header `X-Outside-Client: web`, which a cross-site form post can't set. Bearer tokens don't need it.
- The API also accepts `Authorization: Bearer <token>` with the same session tokens (for scripts and curl).

## Device tokens (mobile)

The phone needs authentication that keeps working for months, survives restarts, and never expires on its own.

- Format: `od_` + 32 random bytes in base64url. The prefix makes tokens easy to spot in logs and secret scanners.
- Stored on the phone encrypted with an **Android Keystore** AES-GCM key (EncryptedSharedPreferences is deprecated), owned by the `outside-tracker` module. Both the native uploader and JS (through the module API) can read it.
- The server keeps `devices.token_hash` (unique index) and looks it up on each request. Revocation therefore takes effect immediately.
- **No expiry.** Tokens end only through:
  - **Revoke:** the token hash is cleared and `revoked_at` set → `401`. The device and its track stay; re-pair to use it again.
  - **Re-pair:** redeeming a new pairing code for the same device issues a new token, and the old one stops working. This replaces a separate "rotate" operation. It's also how a reinstalled or replacement phone takes over a device without splitting its track.
  - **Delete the device, or delete its track** → `401`.
  - **User disabled** → `403`.
- **The phone never drops data on 401 or 403.** Tracking continues, fixes keep queueing, and uploads pause with an `auth_blocked` status. The app shows a **Re-pair** banner. Re-pairing with the same user keeps the queue, and uploading resumes.

### Devices and their tracks

**A device owns exactly one track.**

- Creating a device creates its track, named after the device. Renaming either one renames both.
- A device can't be moved to another track. To keep recording into the same track from a new phone, re-pair the device.
- Deleting a device keeps its track and data. Deleting the track also deletes its device.
- Devices are private to their user. **Sharing is per track.**

Device states:

- `pending`: created, never paired.
- `active`: a phone holds a valid token.
- `revoked`: the token was withdrawn. Re-pair to make the device active again.

### Pairing

There are two ways to pair a phone.

1. **QR from the web (recommended)**
   1. On the web **Devices** page, press **Add device** and give it a name. The server creates the device (`pending`) and its track, and returns a pairing code. For an existing device, **Pair phone** / **Re-pair** gets a fresh code.
   2. The code is a one-time `pair:{code}` key in Redis (10-minute TTL) that points at the device. The web shows it as a QR code:
      `outside://pair?server=https://outside.example.int&code=K7Q2-9XMV&pin=<sha256 fingerprint, optional>`
   3. The app scans it, **names the server and asks before going on** (a link or a QR code can name any server, and everything the phone records goes there), then calls `POST /devices/pair { code, platform, appVersion }`, which returns `{ deviceId, token, trackId, config, configRev }`.
   4. The token is never shown on screen. The code can only be used once.
2. **Log in from the app**
   1. Enter the server URL, username and password.
   2. The app names the server and asks, as above, then calls `POST /auth/device-login { username, password, name, platform }`. This creates a new device (and its track) for that user. If the request includes `deviceId`, it re-pairs one of the user's existing devices instead. Requires `can_upload`.
   3. It returns the same payload as pairing.

## Roles and permissions

| Action                                               | admin | user (`can_upload`) | user (no upload) |
| ---------------------------------------------------- | ----- | ------------------- | ---------------- |
| Manage users, toggle `can_upload`, disable           | ✅    | ❌                  | ❌               |
| Create or pair devices (each creates its track)      | ✅    | ✅                  | ❌               |
| Create devices **on behalf of** another user         | ✅    | ❌                  | ❌               |
| Ingest points (device token)                         | ✅    | ✅                  | ❌               |
| Create tracks, run imports                           | ✅    | ✅                  | ❌               |
| View and edit own tracks, collections, places, notes | ✅    | ✅                  | ✅               |
| View tracks shared with them                         | ✅    | ✅                  | ✅               |
| Change a track in any way, or export it              | owner | owner               | owner            |
| Configure integrations (HA, MQTT)                    | ✅    | ❌                  | ❌               |

- Admins **don't** automatically see other users' tracks. Accounts and devices are managed separately from data access. Data access comes from ownership or `track_access`.
- A device token acts **as its user**, with one restriction: it can only ingest into its own track (`devices.track_id`). The ingest batch doesn't name a track at all.

### Sharing

Tracks are shared; devices are not. Share on the web with **Tracks → Edit & share**, or with `PUT /tracks/:id/access { userId, fields }` and `DELETE /tracks/:id/access/:userId`. `GET /users/directory` lists who you can share with.

For example, a partner shares their phone's track with you. It then shows up in your tracks panel in their colour.

- **Shares are read-only** ([ADR 0023](adr/0023-read-only-shares.md)). Only the owner can change, process, import into, export or delete a track, or choose who sees it.
- Position, time, speed, altitude and heading are always shared, with the track's visits and trips. **Everything else is opt-in:** accuracy & fix source, activity, battery & charging, network, air pressure, temperature, other imported details.
- **Your default** (none of them, until you tick some) applies to every share that doesn't have its own choice, and changing it changes them all. A share's own choice stays as it is.
- Health data is never shared.
- A change applies at once, live positions included.

## TLS: private CA and self-signed endpoints

Phones connect over the internal network or VPN to an HTTPS endpoint whose certificate may come from a private CA (Traefik's internal resolver) or be self-signed.

1. **Private CA (preferred).** Install the CA certificate on the phone (Settings → Security → Install certificate → CA). A config plugin adds `res/xml/network_security_config.xml`:

   ```xml
   <network-security-config>
     <base-config>
       <trust-anchors>
         <certificates src="system"/>
         <certificates src="user"/>
       </trust-anchors>
     </base-config>
   </network-security-config>
   ```

   This applies to both the native uploader (`HttpURLConnection`) and JS `fetch` (React Native's OkHttp).

2. **Self-signed (trust on first use, TOFU). Not built yet:** option 1 covers HTTPS for now, and the app also allows plain `http://` for a LAN test server. If the TLS handshake fails at pairing, the app shows the server certificate's SHA-256 fingerprint and asks the user to trust it. If the QR included `pin=`, the app compares and accepts automatically when they match. The pin is stored with the token. The planned design: `outside-tracker` gives its `HttpURLConnection`s a custom `X509TrustManager` that accepts exactly that certificate, and registers an `OkHttpClientFactory` with React Native so JS networking accepts the same certificate.
3. The server can advertise its expected fingerprint through the optional `TLS_PIN_SHA256` env var. It's added to pairing QR codes.

## Threat notes

- **Device tokens are the most valuable secret.** They're stored encrypted on the phone, only their hashes are stored server-side, they're never logged, and they can be revoked from the web.
- **Login brute force:** argon2 is slow by design. Attempts since the last good sign-in are counted per username in Redis (`authfail:{username}`, 15-minute window), before the password is checked. After 5 they go one at a time, each after a growing delay (up to 10 s); any others meanwhile get 429 `rate_limited`, so guessing in parallel or from many addresses gains nothing. An address that has signed in to the account in the last 90 days is counted apart, so someone else's guessing can't keep the owner out there. From a new address, the owner may have to wait until the guessing stops.
- **Routes that need no sign-in** (`POST /auth/login`, `/auth/device-login`, `/auth/setup`, `/devices/pair`) share a per-client limit, `AUTH_RATE_LIMIT` attempts a minute (default 10), then answer 429 `rate_limited`. Behind a proxy, `TRUST_PROXY` should list it: Express then takes the client's address from `X-Forwarded-For` only past those proxies, so a client can't forge it. With `TRUST_PROXY=true` (every hop trusted) the limit counts the rightmost entry, the address our own proxy saw. Everything else needs a session or device token first, and isn't rate limited.
- **Request bodies:** parsing JSON blocks the server, so those open routes take at most 16 KB, any other body is read only once the caller is signed in (5 MB), and compressed bodies are refused (415).
- **Integration secrets** (HA long-lived token, MQTT password) are encrypted at rest with `APP_SECRET`.
- **Location data is sensitive.** No public endpoints except `/health`. All other endpoints require a session or a device token.
