import type { ExpoConfig } from "expo/config";
import pkg from "./package.json";

// Android only (docs/adr/0010-android-expo-native-tracker.md). EAS project: owner "tgxn".
const config: ExpoConfig = {
  name: "Outside",
  slug: "outside",
  owner: "tgxn",
  scheme: "outside",
  // versionName: 0.0.0-dev, except in release builds, where scripts/set-version.mjs stamps the tag's
  // version first. The versionCode is EAS's (remote, auto-incremented).
  version: pkg.version,
  orientation: "portrait",
  userInterfaceStyle: "automatic",
  platforms: ["android"],
  // Brand assets: source pack in /assets (README.txt there).
  icon: "./assets/icon.png",
  android: {
    package: "net.tgxn.outside",
    // Monochrome layer is the white silhouette for Android 13+ themed icons (generated from the pack).
    adaptiveIcon: {
      foregroundImage: "./assets/adaptive-icon.png",
      monochromeImage: "./assets/adaptive-icon-monochrome.png",
      backgroundColor: "#F7F1E4",
    },
    // Tracking permissions, the foreground service and the boot receiver come from the
    // outside-tracker module's own AndroidManifest (merged at build time).
    blockedPermissions: ["android.permission.READ_EXTERNAL_STORAGE", "android.permission.WRITE_EXTERNAL_STORAGE"],
  },
  plugins: [
    "expo-router",
    [
      "expo-camera",
      { cameraPermission: "Outside uses the camera to scan pairing QR codes.", recordAudioAndroid: false },
    ],
    "@maplibre/maplibre-react-native",
    [
      "expo-splash-screen",
      {
        image: "./assets/splash-icon.png",
        imageWidth: 200,
        resizeMode: "contain",
        backgroundColor: "#F7F1E4",
        dark: { image: "./assets/splash-icon.png", backgroundColor: "#073F3D" },
      },
    ],
    "./plugins/withOutsideAndroid",
  ],
  extra: {
    // EAS project @tgxn/outside (created with `eas init`). Not a secret.
    eas: { projectId: "07b24887-8cba-4b99-a7f6-2a562cf38eea" },
  },
};

export default config;
