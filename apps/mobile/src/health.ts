// Asking for Health Connect permissions (docs/07-mobile-app.md#health-connect).
import { type Permission, PermissionsAndroid, Platform } from "react-native";
import { type HealthStatus, type PhoneHealthMetric, Tracker } from "../modules/outside-tracker";

/** Ask for a set of permissions, then say what's allowed now. */
export async function askForHealth(ask: {
  metrics?: PhoneHealthMetric[];
  background?: boolean;
  history?: boolean;
}): Promise<HealthStatus> {
  const permissions = await Tracker.healthPermissions(ask.metrics ?? [], ask.background ?? false, ask.history ?? false);
  if (permissions.length > 0) {
    // Android 14 made them ordinary runtime permissions; before that they belong to the Health Connect app.
    if (Number(Platform.Version) >= 34) await PermissionsAndroid.requestMultiple(permissions as Permission[]);
    else await Tracker.requestHealthPermissions(permissions);
  }
  await Tracker.appOpened(); // reads what was waiting for this
  return Tracker.getHealthStatus();
}
