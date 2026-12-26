// Settings panel, sliding in from the left over the map (docs/07-mobile-app.md#app-structure): tracking on/off
// and mode, the last fix, permissions & health rolled up to "OK" when all is well, uploads and their queue, what
// the phone sends,
// map themes, notes & places sync, server and device, and troubleshooting.
import { type ColorScheme, THEMES, themeShortLabel, type ThemeId } from "@outside/map-styles";
import type { UploadPolicy } from "@outside/shared";
import * as Sharing from "expo-sharing";
import { router } from "expo-router";
import { useState } from "react";
import { Alert, PermissionsAndroid, Platform, ScrollView, StyleSheet, View } from "react-native";
import { Appbar, Button, Card, Divider, List, SegmentedButtons, Snackbar, Switch, Text } from "react-native-paper";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Tracker, type TrackerMode, type TrackerStatus } from "../../modules/outside-tracker";
import { CollectCard } from "../../src/collectCard";
import { getMeta } from "../../src/db";
import { formatAgo, formatCount, formatTime } from "../../src/format";
import { parseConfig, useTrackerStatus } from "../../src/hooks";
import { setMapTheme, useMapThemes } from "../../src/mapTheme";
import { usePaired, useSession } from "../../src/session";
import { pendingCount, syncNow } from "../../src/sync";

const P = PermissionsAndroid.PERMISSIONS;

async function requestLocation(): Promise<void> {
  await PermissionsAndroid.request(P.ACCESS_FINE_LOCATION);
}

async function requestBackground(): Promise<void> {
  // Android 11+ sends the user to Settings to choose "Allow all the time".
  const r = await PermissionsAndroid.request(P.ACCESS_BACKGROUND_LOCATION);
  if (r !== PermissionsAndroid.RESULTS.GRANTED) await Tracker.openAppSettings();
}

async function requestNotifications(): Promise<void> {
  if (Number(Platform.Version) >= 33) await PermissionsAndroid.request(P.POST_NOTIFICATIONS);
}

interface Check {
  key: string;
  ok: boolean;
  title: string;
  hint: string;
  fix?: { label: string; run: () => Promise<void> | void };
}

function checks(s: TrackerStatus): Check[] {
  const p = s.permissions;
  return [
    {
      key: "fine",
      ok: p.fineLocation,
      title: "Precise location",
      hint: "Needed to record GPS fixes",
      fix: { label: "Allow", run: requestLocation },
    },
    {
      key: "bg",
      ok: p.backgroundLocation,
      title: "Background location",
      hint: 'Choose "Allow all the time" so tracking survives the screen turning off',
      fix: { label: "Allow", run: requestBackground },
    },
    {
      key: "notif",
      ok: p.notifications,
      title: "Notifications",
      hint: "The recording notification keeps the tracker alive",
      fix: { label: "Allow", run: requestNotifications },
    },
    {
      key: "battery",
      ok: p.batteryOptimizationIgnored,
      title: "Battery optimisation off",
      hint: "Stops Android from pausing the tracker in Doze",
      fix: { label: "Change", run: () => Tracker.openBatteryOptimizationSettings() },
    },
    {
      key: "loc",
      ok: p.locationEnabled,
      title: "Location services on",
      hint: "System-wide location toggle",
      fix: { label: "Open", run: () => Tracker.openLocationSettings() },
    },
    {
      key: "service",
      ok: !s.enabled || s.running,
      title: "Recording service running",
      hint: !s.enabled
        ? "Tracking is off"
        : s.running
          ? "Recording in the background"
          : "Tracking is on but the service isn't running",
      fix: { label: "Restart", run: async () => void (await Tracker.start()) },
    },
    {
      // Its age alone isn't a problem: a still phone records nothing (the modes' minimum distance).
      key: "fresh",
      ok: !s.running || s.lastFix !== null,
      title: "Recent fix",
      hint: s.lastFix ? `Last fix ${formatAgo(s.lastFix.ts)} · none while the phone is still` : "No fix yet",
    },
    {
      key: "server",
      ok: s.lastUpload.status !== "unreachable" && s.lastUpload.status !== "error",
      title: "Server reachable",
      hint: s.lastUpload.error ? `Last attempt: ${s.lastUpload.error}` : `Last upload ${formatAgo(s.lastUpload.at)}`,
      fix: { label: "Retry", run: async () => void (await Tracker.flushNow()) },
    },
    {
      key: "auth",
      ok: !s.authBlocked,
      title: "Device authorised",
      hint: s.authBlocked
        ? "The server refused this device's token; points keep queueing until you re-pair"
        : "The server accepts this device's token",
      fix: { label: "Re-pair", run: () => router.push("/pair") },
    },
  ];
}

/** The modes as the app names them (docs/07-mobile-app.md#tracking-modes). */
const MODES: { value: Exclude<TrackerMode, "off">; label: string }[] = [
  { value: "significant", label: "Saver" },
  { value: "auto", label: "Auto" },
  { value: "move", label: "Precise" },
];
const modeLabel = (mode: TrackerMode) => MODES.find((m) => m.value === mode)?.label ?? "Off";

const POLICIES: { value: UploadPolicy; label: string; help: string }[] = [
  { value: "auto", label: "Any", help: "Uploads whenever there's a network connection." },
  { value: "wifi", label: "Wi-Fi", help: "Uploads only on Wi-Fi (or another unmetered network)." },
  { value: "charging", label: "Charger", help: "Uploads only while charging and online." },
  { value: "daily", label: "Daily", help: "Uploads once a day on any network, or when you tap Upload now." },
  { value: "manual", label: "Manual", help: "Uploads only when you tap Upload now." },
];

const OK_COLOR = "#2f9e44";
const PROBLEM_COLOR = "#e8590c";

export default function SettingsScreen() {
  const { api, creds } = usePaired();
  const { refresh: refreshSession } = useSession();
  const { status, refresh } = useTrackerStatus();
  const insets = useSafeAreaInsets();
  const [message, setMessage] = useState<string | null>(null);
  // Health opens by itself when something needs attention, until it's opened or closed by hand.
  const [showHealth, setShowHealth] = useState<boolean | null>(null);
  const config = parseConfig(status?.config);
  const mapThemes = useMapThemes();
  const insecure = creds.server.startsWith("http://");

  async function act(fn: () => Promise<unknown>, done?: string) {
    try {
      await fn();
      if (done) setMessage(done);
    } catch (e) {
      setMessage(e instanceof Error ? e.message : String(e));
    }
    await refresh();
  }

  async function setMode(mode: TrackerMode) {
    await act(async () => {
      await Tracker.setMode(mode);
      // Save to the server too, so the web shows it and the next config pull doesn't revert it.
      try {
        const r = await api.device.saveConfig({ mode });
        await Tracker.setConfig(JSON.stringify(r.config), r.configRev);
      } catch {
        // Offline: the local mode applies now; the server copy catches up next time it's changed.
      }
    });
  }

  async function setPolicy(policy: UploadPolicy) {
    try {
      const r = await api.device.saveConfig({ upload: { ...config.upload, policy } });
      await Tracker.setConfig(JSON.stringify(r.config), r.configRev);
      setMessage(`Uploads: ${POLICIES.find((p) => p.value === policy)?.label ?? policy}`);
    } catch {
      setMessage("Can't reach the server; upload policy is changed from a connected phone or the web");
    }
    await refresh();
  }

  async function exportQueue() {
    const uri = await Tracker.exportQueue();
    await Sharing.shareAsync(uri, { mimeType: "application/x-ndjson", dialogTitle: "Export unsent points" });
  }

  function unpair() {
    Alert.alert(
      "Unpair this phone?",
      "Tracking stops uploading until you pair again. Points recorded meanwhile stay queued on this phone.",
      [
        { text: "Cancel", style: "cancel" },
        {
          text: "Unpair",
          style: "destructive",
          onPress: async () => {
            await Tracker.clearCredentials();
            await refreshSession();
            router.replace("/pair");
          },
        },
      ],
    );
  }

  const items = status ? checks(status) : [];
  const problems = items.filter((c) => !c.ok).length;
  const healthOpen = showHealth ?? problems > 0;
  const q = status?.queue;
  const fix = status?.lastFix;

  return (
    <View style={{ flex: 1 }}>
      <Appbar.Header>
        <Appbar.Content title="Settings" />
        {/* On the map's side of the panel. */}
        <Appbar.Action icon="close" accessibilityLabel="Close" onPress={() => router.back()} />
      </Appbar.Header>
      <ScrollView contentContainerStyle={[styles.body, { paddingBottom: 16 + insets.bottom }]}>
        {status && q && (
          <>
            <Card>
              <Card.Content style={{ gap: 12 }}>
                <View style={styles.row}>
                  <View style={{ flex: 1 }}>
                    <Text variant="titleLarge">{status.enabled ? "Recording" : "Not recording"}</Text>
                    <Text variant="bodyMedium" style={styles.muted}>
                      {status.running ? `Service running · ${modeLabel(status.mode)} mode` : "Service stopped"}
                    </Text>
                  </View>
                  <Switch
                    value={status.enabled}
                    onValueChange={(on) => void act(() => (on ? Tracker.start() : Tracker.stop()))}
                  />
                </View>
                <SegmentedButtons
                  value={status.mode === "off" ? "auto" : status.mode}
                  onValueChange={(v) => void setMode(v as TrackerMode)}
                  buttons={MODES}
                />
                {fix ? (
                  <Text>
                    Last fix {formatTime(fix.ts)} ({formatAgo(fix.ts)}) · ±{Math.round(fix.acc ?? 0)} m
                    {fix.spd !== null ? ` · ${(fix.spd * 3.6).toFixed(1)} km/h` : ""}
                    {fix.batt !== null ? ` · 🔋${fix.batt}%` : ""}
                  </Text>
                ) : (
                  <Text style={styles.muted}>No fix yet</Text>
                )}
              </Card.Content>
            </Card>

            <Card>
              <List.Accordion
                title="Permissions & health"
                description={problems === 0 ? "OK" : `${problems} need${problems > 1 ? "" : "s"} attention`}
                expanded={healthOpen}
                onPress={() => setShowHealth(!healthOpen)}
                style={styles.accordion}
                left={(props) => (
                  <List.Icon
                    {...props}
                    icon={problems === 0 ? "check-circle" : "alert-circle"}
                    color={problems === 0 ? OK_COLOR : PROBLEM_COLOR}
                  />
                )}>
                {items.map((c) => (
                  <View key={c.key}>
                    <Divider />
                    <List.Item
                      title={c.title}
                      description={c.hint}
                      left={(props) => (
                        <List.Icon
                          {...props}
                          icon={c.ok ? "check-circle" : "alert-circle"}
                          color={c.ok ? OK_COLOR : PROBLEM_COLOR}
                        />
                      )}
                      right={() =>
                        !c.ok && c.fix ? (
                          <Button compact onPress={() => void act(async () => void (await c.fix!.run()))}>
                            {c.fix.label}
                          </Button>
                        ) : null
                      }
                    />
                  </View>
                ))}
              </List.Accordion>
            </Card>

            <Card>
              <Card.Title title="Uploads" subtitle="When queued points are sent to the server" />
              <Card.Content style={{ gap: 8 }}>
                <Text>
                  {formatCount(q.unsent)} unsent
                  {q.unsentReadings > 0 ? ` · ${formatCount(q.unsentReadings)} readings` : ""}
                  {q.oldestUnsentTs ? ` · oldest ${formatAgo(q.oldestUnsentTs)}` : ""}
                  {q.deadLetter > 0 ? ` · ${formatCount(q.deadLetter)} rejected` : ""}
                </Text>
                <Text style={styles.muted}>
                  Last upload: {status.lastUpload.status ?? "none"} {formatAgo(status.lastUpload.at)}
                  {status.lastUpload.error ? ` (${status.lastUpload.error})` : ""}
                </Text>
                <SegmentedButtons
                  density="small"
                  value={config.upload.policy}
                  onValueChange={(v) => void setPolicy(v as UploadPolicy)}
                  buttons={POLICIES.map(({ value, label }) => ({ value, label }))}
                />
                <Text variant="bodySmall">{POLICIES.find((p) => p.value === config.upload.policy)?.help ?? ""}</Text>
              </Card.Content>
              <Card.Actions>
                {q.deadLetter > 0 && (
                  <Button onPress={() => void act(() => Tracker.retryDeadLetter(), "Rejected points re-queued")}>
                    Retry rejected
                  </Button>
                )}
                <Button mode="contained-tonal" onPress={() => void act(() => Tracker.flushNow(), "Upload started")}>
                  Upload now
                </Button>
              </Card.Actions>
            </Card>

            <CollectCard status={status} refresh={refresh} notify={setMessage} />
          </>
        )}

        <Card>
          <Card.Title title="Map" subtitle="The map follows the phone's light or dark mode" />
          <Card.Content style={{ gap: 12 }}>
            {(["light", "dark"] as ColorScheme[]).map((scheme) => (
              <View key={scheme} style={{ gap: 4 }}>
                <Text variant="labelLarge">{scheme === "light" ? "Light mode" : "Dark mode"}</Text>
                <SegmentedButtons
                  density="small"
                  value={mapThemes[scheme]}
                  onValueChange={(v) => setMapTheme(scheme, v as ThemeId)}
                  buttons={THEMES.map((t) => ({ value: t.id, label: themeShortLabel(t) }))}
                />
              </View>
            ))}
          </Card.Content>
        </Card>

        <Card>
          <Card.Title title="Notes & places sync" />
          <Card.Content>
            <Text>
              {pendingCount()} change(s) waiting · last sync {formatAgo(Number(getMeta("last_sync_at") ?? 0))}
            </Text>
          </Card.Content>
          <Card.Actions>
            <Button
              onPress={() =>
                void syncNow().then(
                  (r) => setMessage(`Synced · ${r.pushed} sent, ${r.pulled} received`),
                  () => setMessage("Sync failed: server unreachable"),
                )
              }>
              Sync now
            </Button>
          </Card.Actions>
        </Card>

        <Card>
          <Card.Title title="Server & device" />
          <List.Item title="Server" description={`${creds.server}${insecure ? " (unencrypted)" : ""}`} />
          <List.Item title="Device ID" description={creds.deviceId} />
          <List.Item title="Track ID" description={creds.trackId} />
          <Card.Actions>
            <Button onPress={unpair}>Unpair</Button>
            <Button mode="contained-tonal" onPress={() => router.push("/pair")}>
              Re-pair
            </Button>
          </Card.Actions>
        </Card>

        <Card>
          <Card.Title title="Troubleshooting" />
          <Card.Actions>
            <Button onPress={() => void exportQueue()}>Export queue</Button>
            <Button mode="contained-tonal" onPress={() => router.push("/debug")}>
              Debug log
            </Button>
          </Card.Actions>
        </Card>

        <Text style={styles.footer}>
          Outside {status?.appVersion ?? ""} · config rev {status?.configRev ?? "–"}
        </Text>
      </ScrollView>
      <Snackbar visible={message !== null} onDismiss={() => setMessage(null)} duration={3000}>
        {message ?? ""}
      </Snackbar>
    </View>
  );
}

const styles = StyleSheet.create({
  body: { padding: 16, gap: 12 },
  row: { flexDirection: "row", alignItems: "center", gap: 12 },
  muted: { opacity: 0.7 },
  accordion: { backgroundColor: "transparent" },
  footer: { textAlign: "center", opacity: 0.5, marginTop: 8 },
});
