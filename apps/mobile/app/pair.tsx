// Pairing (docs/05-auth-and-permissions.md#pairing): scan the web's QR, enter a code, or log in.
// Deep link outside://pair?server=…&code=… lands here pre-filled.
import { ApiClient, ApiError, type PairResult } from "@outside/shared";
import { CameraView, useCameraPermissions } from "expo-camera";
import Constants from "expo-constants";
import { router, useLocalSearchParams } from "expo-router";
import { useEffect, useRef, useState } from "react";
import { Alert, KeyboardAvoidingView, ScrollView, StyleSheet, View } from "react-native";
import { Banner, Button, HelperText, SegmentedButtons, Text, TextInput } from "react-native-paper";
import { SafeAreaView } from "react-native-safe-area-context";
import { Tracker } from "../modules/outside-tracker";
import { pairPrompt } from "../src/lib/pairPrompt";
import { normaliseServer, useSession } from "../src/session";
import { startSyncFor } from "../src/sync";

type Mode = "qr" | "code" | "login";

function parsePairUri(data: string): { server?: string; code?: string } {
  const get = (k: string) => {
    const m = new RegExp(`[?&]${k}=([^&#]+)`).exec(data);
    return m?.[1] ? decodeURIComponent(m[1]) : undefined;
  };
  return { server: get("server"), code: get("code") };
}

/** Asks before anything is sent to the server: a link or a QR code can name any address. */
function confirmServer(url: string, current: string | undefined): Promise<boolean> {
  const { title, message } = pairPrompt(url, current);
  return new Promise((resolve) =>
    Alert.alert(
      title,
      message,
      [
        { text: "Cancel", style: "cancel", onPress: () => resolve(false) },
        { text: "Pair", onPress: () => resolve(true) },
      ],
      { cancelable: true, onDismiss: () => resolve(false) },
    ),
  );
}

function describeError(e: unknown): string {
  if (e instanceof ApiError) return e.message;
  const msg = e instanceof Error ? e.message : String(e);
  if (/network request failed/i.test(msg)) {
    return "Can't reach the server. Check the URL, that you're on home Wi-Fi/VPN, and (for HTTPS) that its CA is installed on this phone.";
  }
  return msg;
}

export default function PairScreen() {
  const params = useLocalSearchParams<{ server?: string; code?: string }>();
  const { creds, refresh } = useSession();
  const [mode, setMode] = useState<Mode>(params.code ? "code" : "qr");
  const [server, setServer] = useState(params.server ?? creds?.server ?? "");
  const [code, setCode] = useState(params.code ?? "");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [deviceName, setDeviceName] = useState(Constants.deviceName ?? "My phone");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const running = useRef(false); // `busy` shows a render late: the camera can report one code twice before it
  const [permission, requestPermission] = useCameraPermissions();
  const appVersion = Constants.expoConfig?.version ?? "0.0.0";

  useEffect(() => {
    if (params.server) setServer(params.server);
    if (params.code) {
      setCode(params.code);
      setMode("code");
    }
  }, [params.server, params.code]);

  async function finish(serverUrl: string, r: PairResult) {
    await Tracker.setCredentials(serverUrl, r.token, r.deviceId, r.trackId);
    await Tracker.setConfig(JSON.stringify(r.config), r.configRev);
    startSyncFor(r.deviceId);
    await refresh();
    // Settings, over the map, to switch tracking on and grant its permissions.
    router.replace("/settings", { withAnchor: true });
  }

  async function run(fn: () => Promise<void>) {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError(describeError(e));
    } finally {
      running.current = false;
      setBusy(false);
    }
  }

  const pairWithCode = (serverInput: string, codeInput: string) =>
    run(async () => {
      const url = normaliseServer(serverInput);
      if (!(await confirmServer(url, creds?.server))) return;
      const r = await new ApiClient({ baseUrl: url }).devices.pair({
        code: codeInput.trim().toUpperCase(),
        platform: "android",
        appVersion,
      });
      await finish(url, r);
    });

  const pairWithLogin = () =>
    run(async () => {
      const url = normaliseServer(server);
      if (!(await confirmServer(url, creds?.server))) return;
      // Re-pairing on the same server keeps this device (and its track); otherwise create a new one.
      const sameServer = creds && normaliseServer(creds.server) === url;
      const r = await new ApiClient({ baseUrl: url }).auth.deviceLogin({
        username: username.trim(),
        password,
        name: deviceName.trim() || "Phone",
        deviceId: sameServer ? creds.deviceId : undefined,
        platform: "android",
        appVersion,
      });
      await finish(url, r);
    });

  const insecure = /^http:\/\//i.test(server.trim());

  return (
    <SafeAreaView style={styles.safe}>
      <KeyboardAvoidingView behavior="height" style={{ flex: 1 }}>
        <ScrollView contentContainerStyle={styles.body} keyboardShouldPersistTaps="handled">
          <Text variant="headlineMedium">{creds ? "Re-pair this phone" : "Pair this phone"}</Text>
          <Text variant="bodyMedium" style={styles.muted}>
            {creds
              ? `Currently paired with ${creds.server}. Queued points are kept and upload after pairing.`
              : "Add a device on the Outside web app (Devices → Add device), then scan its QR code."}
          </Text>

          <SegmentedButtons
            value={mode}
            onValueChange={(v) => setMode(v as Mode)}
            buttons={[
              { value: "qr", label: "Scan QR", icon: "qrcode-scan" },
              { value: "code", label: "Code", icon: "numeric" },
              { value: "login", label: "Log in", icon: "account" },
            ]}
          />

          {error && (
            <Banner visible icon="alert-circle">
              {error}
            </Banner>
          )}

          {mode === "qr" &&
            (permission?.granted ? (
              <View style={styles.camera}>
                <CameraView
                  style={StyleSheet.absoluteFill}
                  barcodeScannerSettings={{ barcodeTypes: ["qr"] }}
                  onBarcodeScanned={
                    busy
                      ? undefined
                      : ({ data }) => {
                          const p = parsePairUri(data);
                          if (p.server && p.code) {
                            setServer(p.server);
                            setCode(p.code);
                            setMode("code"); // stops the camera, which would scan it again after Cancel
                            void pairWithCode(p.server, p.code);
                          }
                        }
                  }
                />
              </View>
            ) : (
              <Button mode="contained" onPress={() => void requestPermission()}>
                Allow camera to scan
              </Button>
            ))}

          {mode !== "qr" && (
            <>
              <TextInput
                label="Server URL"
                placeholder="https://outside.example.int"
                autoCapitalize="none"
                autoCorrect={false}
                keyboardType="url"
                value={server}
                onChangeText={setServer}
              />
              <HelperText type="info" visible={insecure}>
                Unencrypted connection (http). Fine for a LAN test server; use https over VPN otherwise.
              </HelperText>
            </>
          )}

          {mode === "code" && (
            <>
              <TextInput
                label="Pairing code"
                placeholder="K7Q2-9XMV"
                autoCapitalize="characters"
                value={code}
                onChangeText={setCode}
              />
              <Button
                mode="contained"
                loading={busy}
                disabled={busy || !server.trim() || code.trim().length < 8}
                onPress={() => void pairWithCode(server, code)}>
                Pair
              </Button>
            </>
          )}

          {mode === "login" && (
            <>
              <TextInput label="Username" autoCapitalize="none" value={username} onChangeText={setUsername} />
              <TextInput label="Password" secureTextEntry value={password} onChangeText={setPassword} />
              {!creds && (
                <TextInput
                  label="Device name"
                  value={deviceName}
                  onChangeText={setDeviceName}
                  right={<TextInput.Affix text="(also its track)" />}
                />
              )}
              <Button
                mode="contained"
                loading={busy}
                disabled={busy || !server.trim() || !username.trim() || !password}
                onPress={() => void pairWithLogin()}>
                {creds ? "Log in and re-pair" : "Log in and create device"}
              </Button>
            </>
          )}

          {creds && (
            <Button onPress={() => router.back()} disabled={busy}>
              Cancel
            </Button>
          )}
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1 },
  body: { padding: 20, gap: 14 },
  muted: { opacity: 0.7 },
  camera: { height: 320, borderRadius: 16, overflow: "hidden" },
});
