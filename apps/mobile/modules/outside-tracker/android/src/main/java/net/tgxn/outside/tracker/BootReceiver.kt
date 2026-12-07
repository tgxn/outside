package net.tgxn.outside.tracker

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent

/** Restart tracking after reboot / app update if it was on (docs/07-mobile-app.md#restart-and-survival). */
class BootReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent) {
    if (intent.action != Intent.ACTION_BOOT_COMPLETED && intent.action != Intent.ACTION_MY_PACKAGE_REPLACED) return
    val prefs = TrackerPrefs(context)
    val store = FixStore.get(context)
    UploadScheduler.ensurePeriodic(context)
    if (!prefs.enabled || prefs.mode == "off") return
    try {
      if (TrackerService.start(context)) store.log("info", "boot", "restarted tracking after ${intent.action}")
    } catch (e: Exception) {
      // Android 12+ may refuse a background FGS start (e.g. background location not granted).
      store.log("error", "boot", "could not restart after ${intent.action}: ${e.javaClass.simpleName}: ${e.message}")
    }
  }
}
