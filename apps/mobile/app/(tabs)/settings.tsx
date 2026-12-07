import { type ColorScheme, THEMES, themeShortLabel, type ThemeId } from "@outside/map-styles";
import type { UploadPolicy } from "@outside/shared";
import * as Sharing from "expo-sharing";
import { router } from "expo-router";
import { useState } from "react";
import { Alert, ScrollView, StyleSheet, View } from "react-native";
import { Button, Card, List, SegmentedButtons, Snackbar, Text } from "react-native-paper";
import { SafeAreaView } from "react-native-safe-area-context";
import { Tracker } from "../../modules/outside-tracker";
import { getMeta } from "../../src/db";
import { formatAgo } from "../../src/format";
import { setMapTheme, useMapThemes } from "../../src/mapTheme";
import { parseConfig, useTrackerStatus } from "../../src/hooks";
import { usePaired, useSession } from "../../src/session";
import { pendingCount, syncNow } from "../../src/sync";

const POLICY_HELP: Partial<Record<UploadPolicy, string>> = {
  auto: "Uploads whenever there's a network connection.",
  wifi: "Uploads only on Wi-Fi (or another unmetered network).",
  charging: "Uploads only while charging and online.",
  manual: "Uploads only when you tap Upload now on the Tracking tab.",
};

export default function SettingsScreen() {
  const { api, creds } = usePaired();
  const { refresh: refreshSession } = useSession();
  const { status, refresh } = useTrackerStatus(5000);
  const [message, setMessage] = useState<string | null>(null);
  const config = parseConfig(status?.config);
  const mapThemes = useMapThemes();
  const insecure = creds.server.startsWith("http://");

  async function setPolicy(policy: UploadPolicy) {
    try {
      const r = await api.device.saveConfig({ upload: { ...config.upload, policy } });
      await Tracker.setConfig(JSON.stringify(r.config), r.configRev);
      setMessage(`Upload policy: ${policy}`);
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

  return (
    <SafeAreaView style={{ flex: 1 }} edges={["top"]}>
      <ScrollView contentContainerStyle={styles.body}>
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
          <Card.Title title="Uploads" subtitle="When queued points are sent to the server" />
          <Card.Content>
            <SegmentedButtons
              value={config.upload.policy}
              onValueChange={(v) => void setPolicy(v as UploadPolicy)}
              buttons={[
                { value: "auto", label: "Any" },
                { value: "wifi", label: "Wi-Fi" },
                { value: "charging", label: "Charger" },
                { value: "manual", label: "Manual" },
              ]}
            />
            <Text variant="bodySmall" style={{ marginTop: 8 }}>
              {POLICY_HELP[config.upload.policy] ?? ""}
            </Text>
          </Card.Content>
        </Card>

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
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  body: { padding: 16, gap: 12 },
  footer: { textAlign: "center", opacity: 0.5, marginTop: 8 },
});
