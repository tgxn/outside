# Phone testing: step 2 (Android tracker)

How to get the Android app onto a phone, talking to a server, and through the reliability tests in [07 Mobile app](../07-mobile-app.md#reliability-test-plan). Record results in the table at the bottom.

## 1. Make the server reachable from the phone

The phone only talks to the **API** (port 3000), never to Vite. Pick one:

**A. Your dev machine on the LAN (quickest).**

1. In `apps/server/.env`, set `PUBLIC_URL=http://<your-PC-LAN-IP>:3000`. Pairing QR codes carry this URL, so it must be reachable from the phone. Restart `yarn dev`.
2. Allow inbound TCP 3000 through the PC's firewall.
3. Check from the phone's browser: `http://<your-PC-LAN-IP>:3000/api/v1/health` should return `{"ok":true,…}`.

The app accepts plain `http://` (it shows an "unencrypted" warning). Fine for testing at home.

**B. Deployed behind Traefik (the real setup).** Run the compose files in `docker/` with the Traefik override ([14 Deployment](../14-deployment.md#install-with-docker-compose)) so it's at your `PUBLIC_URL`.

1. If your certificates come from a private CA, install that CA on the phone: Settings → Security → Encryption & credentials → Install a certificate → **CA certificate**. The app trusts user-installed CAs.
2. Off home Wi-Fi, connect the VPN. Without it the app just queues and uploads later.

## 2. Install the app

1. Open the EAS build link on the phone (or scan its QR on expo.dev), download the APK, and allow installing from the browser when Android asks.
2. Always install **EAS-built** APKs. Updating over a differently-signed APK forces an uninstall, which deletes the phone's unsent queue.

## 3. Pair

1. On the web: **Devices → Add device**, name it (e.g. "Pixel 8"). This creates the device and its track.
2. In the app: **Scan QR**, and point it at the code on the web.
   - If the QR's server URL isn't reachable (e.g. `PUBLIC_URL` was still `localhost`), use **Code** instead: type the server URL and the code.
   - Or **Log in** with your username and password to create a device from the phone.
3. The app opens **Settings** over the map. Work through **Permissions & health** until it says OK:
   - precise location
   - background location: choose **"Allow all the time"**
   - notifications
   - battery optimisation off
4. Turn recording on with the switch at the top of Settings. A recording notification appears: the activity, then coordinates, accuracy (±m) and any pending count.

## 4. Quick smoke test

- Walk around for a few minutes in **Precise** mode.
- **Settings:** "Last fix" updates, and the unsent count under **Uploads** drains after about a minute.
- **Web map:** your track appears for today and updates live.
- **The map** on the phone: today's line, with any unsent tail in the same colour but faded.
- **Notes:** long-press the map → Note → save. It syncs and appears in the server data (`GET /api/v1/sync`).
- **Settings → Debug log:** shows tracker events, and uploads with HTTP 200.

## 5. Reliability tests

From [07 Mobile app](../07-mobile-app.md#reliability-test-plan). Compare the phone's count (Settings → Uploads, or Debug log → Uploads) with the track's point count on the web.

| #   | Scenario                                             | Pass criteria                                                          | Result | Notes |
| --- | ---------------------------------------------------- | ---------------------------------------------------------------------- | ------ | ----- |
| 1   | Airplane mode for 2 h while moving, then back online | Every fix from the period uploads; server count = local count          |        |       |
| 2   | Server stopped for 24 h                              | Queue grows, nothing dropped, all uploads in order when it's back      |        |       |
| 3   | Swipe the app away from recents while tracking       | Notification stays; no gap in the track                                |        |       |
| 4   | Reboot the phone                                     | Tracking resumes without opening the app (Debug log: "boot")           |        |       |
| 5   | Doze: screen off and still overnight, then walk      | Fixes resume within one interval of moving                             |        |       |
| 6   | Off-VPN / away from home all day                     | Uploads fail quietly ("unreachable"), queue holds, drains on return    |        |       |
| 7   | Revoke the device on the web, then re-pair           | "Device authorised" warns; queue keeps growing; re-pair uploads        |        |       |
| 8   | 7 days side-by-side with OwnTracks                   | Coverage ≥ OwnTracks; no unexplained gaps > 15 min while moving        |        |       |
| 9   | Battery use in Auto mode on a normal day             | < 5 %/day attributable to Outside                                      |        |       |
| 10  | Update over the previous version with fixes queued   | Queued fixes still there, and upload                                   |        |       |
| 11  | Still overnight with the screen off                  | Readings (battery, network, pressure) about every 15 min               |        |       |
| 12  | Steps and heart rate on, app closed for a day        | Same as Health Connect; unticked sources and switched-off items absent |        |       |

If something fails, **Settings → Export queue** shares the unsent and rejected points as NDJSON, and **Debug log** shows what the tracker did. Both are useful to send back.
