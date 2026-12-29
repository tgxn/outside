// Settings → What this phone sends: phone readings, and steps and heart rate from Health Connect
// (docs/07-mobile-app.md#what-the-phone-sends). A change applies on the phone at once; the server gets it
// now, or when it can be reached.
import type { CollectConfig } from "@outside/shared";
import { useFocusEffect } from "expo-router";
import { useCallback, useState } from "react";
import { StyleSheet, View } from "react-native";
import { Button, Card, Checkbox, Divider, List, SegmentedButtons, Switch, Text } from "react-native-paper";
import { type HealthStatus, type PhoneHealthMetric, Tracker, type TrackerStatus } from "../modules/outside-tracker";
import { formatAgo, formatCount } from "./format";
import { askForHealth } from "./health";
import { parseConfig, useAppActive } from "./hooks";
import { collectSummary, setHealth, sourceRows, toggleSource } from "./lib/collect";
import { usePaired } from "./session";

const STILL = [
  { value: "0", label: "Never" },
  { value: "15", label: "15 min" },
  { value: "30", label: "30 min" },
  { value: "60", label: "1 h" },
];

const SEND: { value: CollectConfig["health"]["send"]; label: string }[] = [
  { value: "hourly", label: "Hourly" },
  { value: "daily", label: "Daily" },
  { value: "manual", label: "Upload now" },
];

const METRICS: { key: PhoneHealthMetric; label: string }[] = [
  { key: "steps", label: "Steps" },
  { key: "hr", label: "Heart rate" },
];

function SwitchRow(props: {
  label: string;
  hint?: string;
  value: boolean;
  disabled?: boolean;
  onChange: (on: boolean) => void;
}) {
  return (
    <View style={styles.row}>
      <View style={{ flex: 1 }}>
        <Text>{props.label}</Text>
        {props.hint && (
          <Text variant="bodySmall" style={styles.muted}>
            {props.hint}
          </Text>
        )}
      </View>
      <Switch
        accessibilityLabel={props.label}
        value={props.value}
        disabled={props.disabled}
        onValueChange={props.onChange}
      />
    </View>
  );
}

export function CollectCard({
  status,
  refresh,
  notify,
}: {
  status: TrackerStatus;
  refresh: () => Promise<void>;
  notify: (message: string) => void;
}) {
  const { api } = usePaired();
  const [open, setOpen] = useState(false);
  const [health, setHealthStatus] = useState<HealthStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const active = useAppActive();
  const collect = parseConfig(status.config).collect;
  const h = collect.health;
  const healthOn = h.steps.on || h.hr.on;

  // Also after coming back from Health Connect or Android's settings, where access can change.
  useFocusEffect(
    useCallback(() => {
      if (!active) return;
      const load = () => void Tracker.getHealthStatus().then(setHealthStatus, () => undefined);
      load();
      const sub = Tracker.addListener("onUpload", load);
      return () => sub.remove();
    }, [active]),
  );

  async function save(next: CollectConfig) {
    await Tracker.setCollect(JSON.stringify(next));
    await refresh();
    try {
      // The mode goes along: it may have been changed offline, and the answer replaces the phone's copy.
      const r = await api.device.saveConfig({ collect: next, mode: status.mode });
      await Tracker.setConfig(JSON.stringify(r.config), r.configRev);
    } catch {
      // Offline: it applies here already, and the next upload takes it along.
    }
    await refresh();
  }

  async function run(fn: () => Promise<void>) {
    setBusy(true);
    try {
      await fn();
    } catch (e) {
      notify(e instanceof Error ? e.message : String(e));
    }
    setBusy(false);
  }

  /** Asks for access, then ticks every source there is; later ones are listed unticked. */
  const switchHealth = (key: PhoneHealthMetric, label: string, on: boolean) =>
    run(async () => {
      if (!on) return save(setHealth(collect, key, { on: false }));
      const asked = await askForHealth({ metrics: [key], background: true });
      setHealthStatus(asked);
      if (!asked.metrics[key].granted) {
        notify(`${label} isn't allowed. You can change that in Health Connect.`);
        return;
      }
      const found = await Tracker.refreshHealthSources(key);
      setHealthStatus(found);
      await save(setHealth(collect, key, { on: true, sources: found.metrics[key].sources.map((s) => s.source) }));
    });

  const switchHistory = (on: boolean) =>
    run(async () => {
      if (on) {
        const asked = await askForHealth({ history: true });
        setHealthStatus(asked);
        if (asked.history !== "granted") {
          notify("Older history isn't allowed. You can change that in Health Connect.");
          return;
        }
      }
      await save({ ...collect, health: { ...h, history: on } });
    });

  const readingsOff = !collect.battery && !collect.network && !(collect.pressure && status.hasBarometer);

  return (
    <Card>
      <List.Accordion
        title="What this phone sends"
        description={collectSummary(collect, status.hasBarometer)}
        expanded={open}
        onPress={() => setOpen(!open)}
        style={styles.accordion}
        left={(props) => <List.Icon {...props} icon="tune" />}>
        <View style={styles.body}>
          {status.serverTooOld && (
            <Text style={styles.warning}>
              This server is too old for readings and health data. They wait on the phone until it's upgraded.
            </Text>
          )}
          <Text variant="labelLarge">Phone readings</Text>
          <SwitchRow
            label="Battery & charging"
            value={collect.battery}
            onChange={(battery) => void run(() => save({ ...collect, battery }))}
          />
          <SwitchRow
            label="Network"
            hint="Wi-Fi, mobile or none; not which one"
            value={collect.network}
            onChange={(network) => void run(() => save({ ...collect, network }))}
          />
          <SwitchRow
            label="Air pressure"
            hint={status.hasBarometer ? undefined : "This phone has no barometer"}
            value={collect.pressure && status.hasBarometer}
            disabled={!status.hasBarometer}
            onChange={(pressure) => void run(() => save({ ...collect, pressure }))}
          />
          <Text variant="bodySmall" style={styles.muted}>
            Recorded with every fix, and while the phone is still about every:
          </Text>
          <SegmentedButtons
            density="small"
            value={String(collect.stillMinutes)}
            onValueChange={(v) => void run(() => save({ ...collect, stillMinutes: Number(v) }))}
            buttons={STILL.map((b) => ({ ...b, disabled: readingsOff }))}
          />

          <Divider style={styles.divider} />
          <Text variant="labelLarge">Health</Text>
          <Text variant="bodySmall" style={styles.muted}>
            From Health Connect, to your own account only: never shown to people you share a track with.
          </Text>
          {health?.available === "no" && (
            <Text style={styles.muted}>Health Connect isn't available on this phone.</Text>
          )}
          {health?.available === "install" && (
            <Text style={styles.muted}>Install the Health Connect app from the Play Store to use this.</Text>
          )}
          {health?.available === "yes" &&
            METRICS.map(({ key, label }) => {
              const rows = sourceRows(h[key], health.metrics[key].sources);
              const allowed = health.metrics[key].granted;
              return (
                <View key={key}>
                  <SwitchRow
                    label={label}
                    value={h[key].on}
                    disabled={busy}
                    onChange={(on) => void switchHealth(key, label, on)}
                  />
                  {h[key].on && !allowed && (
                    <View style={styles.row}>
                      <Text style={[styles.warning, { flex: 1 }]}>Not allowed in Health Connect</Text>
                      <Button
                        compact
                        onPress={() =>
                          void run(async () =>
                            setHealthStatus(await askForHealth({ metrics: [key], background: true })),
                          )
                        }>
                        Allow
                      </Button>
                    </View>
                  )}
                  {h[key].on &&
                    rows.map((r) => (
                      <Checkbox.Item
                        key={r.source}
                        label={r.label}
                        labelVariant="bodyMedium"
                        mode="android"
                        position="leading"
                        style={styles.source}
                        labelStyle={styles.sourceLabel}
                        status={r.ticked ? "checked" : "unchecked"}
                        onPress={() => void run(() => save(toggleSource(collect, key, r.source)))}
                      />
                    ))}
                  {h[key].on && allowed && rows.length === 0 && (
                    <Text variant="bodySmall" style={styles.muted}>
                      No app has written this to Health Connect yet. Ones that do appear here for you to tick.
                    </Text>
                  )}
                </View>
              );
            })}
          {health?.available === "yes" && healthOn && (
            <>
              <Text variant="bodySmall" style={styles.muted}>
                Sent, when uploads allow it:
              </Text>
              <SegmentedButtons
                density="small"
                value={h.send}
                onValueChange={(v) =>
                  void run(() => save({ ...collect, health: { ...h, send: v as CollectConfig["health"]["send"] } }))
                }
                buttons={SEND}
              />
              {health.history !== "unsupported" && (
                <SwitchRow
                  label="Include older history"
                  hint="Everything Health Connect has, not just the last 30 days"
                  value={h.history}
                  disabled={busy}
                  onChange={(on) => void switchHistory(on)}
                />
              )}
              {health.background !== "granted" && (
                <View style={styles.row}>
                  <Text variant="bodySmall" style={[styles.muted, { flex: 1 }]}>
                    Only read while the app is open
                    {health.background === "ask" ? ", until it may read in the background" : " on this phone"}.
                  </Text>
                  {health.background === "ask" && (
                    <Button
                      compact
                      onPress={() => void run(async () => setHealthStatus(await askForHealth({ background: true })))}>
                      Allow
                    </Button>
                  )}
                </View>
              )}
              <Text variant="bodySmall" style={styles.muted}>
                {lastHealth(health)}
              </Text>
            </>
          )}
          {health?.available === "yes" && (
            <Button compact style={{ alignSelf: "flex-start" }} onPress={() => void Tracker.openHealthConnect()}>
              Open Health Connect
            </Button>
          )}
        </View>
      </List.Accordion>
    </Card>
  );
}

function lastHealth({ last }: HealthStatus): string {
  if (!last.at || !last.status) return "Nothing sent yet";
  const when = formatAgo(last.at);
  if (last.status === "ok") return `Up to date ${when} · ${formatCount(last.sent)} new`;
  if (last.status === "catching_up") return `Catching up · ${formatCount(last.sent)} sent ${when}`;
  return `${last.error ?? "Couldn't read it"} (${when})`;
}

const styles = StyleSheet.create({
  accordion: { backgroundColor: "transparent" },
  // List.Accordion indents children that have no icon of their own: this lines them up with the card.
  body: { paddingLeft: 16, paddingRight: 16, paddingBottom: 16, gap: 10 },
  row: { flexDirection: "row", alignItems: "center", gap: 12 },
  muted: { opacity: 0.7 },
  warning: { color: "#e8590c" },
  divider: { marginVertical: 4 },
  source: { paddingVertical: 0, paddingHorizontal: 0 },
  sourceLabel: { textAlign: "left" },
});
