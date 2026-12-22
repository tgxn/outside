// Tracking tab (docs/07-mobile-app.md#app-structure-expo-router-tabs): control, queue, health checklist.
import { router } from "expo-router";
import { useState } from "react";
import { PermissionsAndroid, Platform, ScrollView, StyleSheet, View } from "react-native";
import { Button, Card, Divider, List, SegmentedButtons, Snackbar, Switch, Text } from "react-native-paper";
import { SafeAreaView } from "react-native-safe-area-context";
import { Tracker, type TrackerMode, type TrackerStatus } from "../../modules/outside-tracker";
import { formatAgo, formatCount, formatTime } from "../../src/format";
import { useTrackerStatus } from "../../src/hooks";
import { usePaired } from "../../src/session";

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
  const lastFixAge = s.lastFix ? Date.now() - s.lastFix.ts : Infinity;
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
      key: "fresh",
      ok: !s.running || lastFixAge < 20 * 60_000,
      title: "Recent fix",
      hint: s.lastFix ? `Last fix ${formatAgo(s.lastFix.ts)}` : "No fix yet",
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

export default function TrackingScreen() {
  const { api } = usePaired();
  const { status, refresh } = useTrackerStatus();
  const [message, setMessage] = useState<string | null>(null);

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

  if (!status) return null;
  const items = checks(status);
  const problems = items.filter((c) => !c.ok).length;
  const q = status.queue;

  return (
    <SafeAreaView style={{ flex: 1 }} edges={["top"]}>
      <ScrollView contentContainerStyle={styles.body}>
        <Card>
          <Card.Content style={{ gap: 12 }}>
            <View style={styles.row}>
              <View style={{ flex: 1 }}>
                <Text variant="titleLarge">{status.enabled ? "Recording" : "Not recording"}</Text>
                <Text variant="bodyMedium" style={styles.muted}>
                  {status.running ? `Service running · mode ${status.mode}` : "Service stopped"}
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
              buttons={[
                { value: "significant", label: "Saver" },
                { value: "auto", label: "Auto" },
                { value: "move", label: "Precise" },
              ]}
            />
          </Card.Content>
        </Card>

        <Card>
          <Card.Title title="Last fix" />
          <Card.Content>
            {status.lastFix ? (
              <Text>
                {formatTime(status.lastFix.ts)} ({formatAgo(status.lastFix.ts)}) · ±
                {Math.round(status.lastFix.acc ?? 0)} m
                {status.lastFix.spd !== null ? ` · ${(status.lastFix.spd * 3.6).toFixed(1)} km/h` : ""}
                {status.lastFix.batt !== null ? ` · 🔋${status.lastFix.batt}%` : ""}
              </Text>
            ) : (
              <Text style={styles.muted}>No fix yet</Text>
            )}
          </Card.Content>
        </Card>

        <Card>
          <Card.Title title="Upload queue" />
          <Card.Content style={{ gap: 4 }}>
            <Text>
              {formatCount(q.unsent)} unsent
              {q.oldestUnsentTs ? ` · oldest ${formatAgo(q.oldestUnsentTs)}` : ""}
              {q.deadLetter > 0 ? ` · ${formatCount(q.deadLetter)} rejected` : ""}
            </Text>
            <Text style={styles.muted}>
              Last upload: {status.lastUpload.status ?? "none"} {formatAgo(status.lastUpload.at)}
              {status.lastUpload.error ? ` (${status.lastUpload.error})` : ""}
            </Text>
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

        <Card>
          <Card.Title
            title="Health checklist"
            subtitle={problems === 0 ? "All good" : `${problems} item${problems > 1 ? "s" : ""} need attention`}
          />
          {items.map((c, i) => (
            <View key={c.key}>
              {i > 0 && <Divider />}
              <List.Item
                title={c.title}
                description={c.hint}
                left={(props) => (
                  <List.Icon
                    {...props}
                    icon={c.ok ? "check-circle" : "alert-circle"}
                    color={c.ok ? "#2f9e44" : "#e8590c"}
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
        </Card>
      </ScrollView>
      <Snackbar visible={message !== null} onDismiss={() => setMessage(null)} duration={3000}>
        {message ?? ""}
      </Snackbar>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  body: { padding: 16, gap: 12 },
  row: { flexDirection: "row", alignItems: "center", gap: 12 },
  muted: { opacity: 0.7 },
});
