package net.tgxn.outside.tracker

import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.provider.Settings
import expo.modules.kotlin.activityresult.AppContextActivityResultLauncher
import expo.modules.kotlin.exception.CodedException
import expo.modules.kotlin.functions.Coroutine
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import org.json.JSONObject

/** JS API of the tracker (docs/07-mobile-app.md#js-api-modulesoutside-trackerindexts). */
class OutsideTrackerModule : Module() {
  private val context: Context
    get() = appContext.reactContext ?: throw CodedException("ERR_NO_CONTEXT", "React context not available", null)

  private fun prefs() = TrackerPrefs(context)
  private fun store() = FixStore.get(context)

  private lateinit var healthPermissions: AppContextActivityResultLauncher<ArrayList<String>, Set<String>>

  override fun definition() = ModuleDefinition {
    Name("OutsideTracker")
    Events("onFix", "onStatus", "onUpload")

    OnCreate {
      TrackerBus.listener = { name, payload -> sendEvent(name, payload) }
    }
    OnDestroy {
      TrackerBus.listener = null
    }

    RegisterActivityContracts {
      healthPermissions = registerForActivityResult(HealthPermissionContract())
    }

    AsyncFunction("start") {
      val p = prefs()
      if (p.credentials() == null) throw CodedException("ERR_NOT_PAIRED", "Pair this device before tracking", null)
      p.enabled = true
      if (p.mode == "off") p.mode = "auto"
      UploadScheduler.ensurePeriodic(context)
      if (!TrackerService.start(context)) {
        p.enabled = false
        throw CodedException("ERR_PERMISSION", "Allow location access first (Settings → Permissions & health)", null)
      }
      store().log("info", "module", "start (mode=${p.mode})")
      status()
    }

    AsyncFunction("stop") {
      prefs().enabled = false
      TrackerService.stop(context)
      store().log("info", "module", "stop")
      status()
    }

    AsyncFunction("setMode") { mode: String ->
      if (mode !in TrackerConfig.MODES) throw CodedException("ERR_MODE", "Unknown mode $mode", null)
      val p = prefs()
      p.mode = mode
      if (mode == "off") {
        p.enabled = false
        TrackerService.stop(context)
      } else if (p.enabled) {
        TrackerService.start(context)
      }
      status()
    }

    AsyncFunction("getStatus") { status() }

    AsyncFunction("getQueueStats") { queueStats() }

    AsyncFunction("getFixes") { from: Double, to: Double, limit: Int ->
      store().between(from.toLong(), to.toLong(), limit.coerceIn(1, 50_000)).map {
        TrackerService.fixMap(it.fix) + mapOf("id" to it.id.toDouble(), "uploaded" to (it.uploadedAt != null))
      }
    }

    AsyncFunction("flushNow") {
      val p = prefs()
      p.authBlocked = false // a manual flush retries auth once (e.g. after fixing a revoked device)
      UploadScheduler.flushNow(context)
      true
    }

    AsyncFunction("retryDeadLetter") { store().retryDeadLetter() }

    AsyncFunction("exportQueue") {
      val file = store().exportQueue(context.cacheDir)
      Uri.fromFile(file).toString()
    }

    AsyncFunction("setCredentials") { server: String, token: String, deviceId: String, trackId: String ->
      prefs().setCredentials(Credentials(server, token, deviceId, trackId))
      store().log("info", "module", "paired device $deviceId with $server")
      UploadScheduler.ensurePeriodic(context)
      UploadScheduler.flushNow(context) // upload anything queued before (re-)pairing
      true
    }

    AsyncFunction("clearCredentials") {
      prefs().clearCredentials()
      store().log("info", "module", "unpaired (queued fixes are kept)")
      true
    }

    AsyncFunction("getCredentials") {
      prefs().credentials()?.let {
        mapOf("server" to it.server, "token" to it.token, "deviceId" to it.deviceId, "trackId" to it.trackId)
      }
    }

    AsyncFunction("setConfig") { configJson: String, rev: Int ->
      val p = prefs()
      p.setConfig(configJson, rev)
      UploadScheduler.ensurePeriodic(context)
      if (p.enabled && p.mode != "off") TrackerService.start(context)
      status()
    }

    // What to send was changed in Settings: applies now, whether or not the server can be reached.
    AsyncFunction("setCollect") { collectJson: String ->
      val p = prefs()
      val before = p.config.collect
      p.setCollect(JSONObject(collectJson))
      val collect = p.config.collect
      StillReadingReceiver.update(context)
      if (collect.steps != before.steps || collect.hr != before.hr || collect.history != before.history) {
        HealthSync.choicesChanged(context, collect)
        UploadScheduler.healthIfDue(context)
      }
      status()
    }

    AsyncFunction("getHealthStatus") Coroutine { -> HealthSync.status(context) }

    AsyncFunction("refreshHealthSources") Coroutine { metric: String ->
      HealthMetric.of(metric)?.let { HealthSync.refreshSources(context, it) }
      HealthSync.status(context)
    }

    AsyncFunction("healthPermissions") { metrics: List<String>, background: Boolean, history: Boolean ->
      HealthSync.permissions(context, metrics.mapNotNull { HealthMetric.of(it) }, background, history)
    }

    // Android 13 and lower: the Health Connect app's own screen. From 14 they're ordinary runtime
    // permissions, which JS asks for: Expo's launcher never hears the answer to those and would hang.
    AsyncFunction("requestHealthPermissions") Coroutine { permissions: List<String> ->
      if (Build.VERSION.SDK_INT < Build.VERSION_CODES.UPSIDE_DOWN_CAKE && permissions.isNotEmpty()) {
        healthPermissions.launch(ArrayList(permissions))
      }
      true
    }

    // The app came to the front: health data that's due can be read now.
    AsyncFunction("appOpened") {
      if (prefs().credentials() != null) {
        HealthSync.appOpened(context)
        UploadScheduler.healthIfDue(context)
      }
      true
    }

    AsyncFunction("openHealthConnect") { startActivity(HealthSync.settingsIntent(context)) }

    AsyncFunction("getEvents") { limit: Int -> store().recentEvents(limit.coerceIn(1, 1000)) }

    AsyncFunction("getUploads") { limit: Int -> store().recentUploads(limit.coerceIn(1, 500)) }

    AsyncFunction("openBatteryOptimizationSettings") {
      startActivity(
        Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, Uri.parse("package:${context.packageName}"))
      )
    }

    AsyncFunction("openAppSettings") {
      startActivity(Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:${context.packageName}")))
    }

    AsyncFunction("openLocationSettings") { startActivity(Intent(Settings.ACTION_LOCATION_SOURCE_SETTINGS)) }
  }

  private fun startActivity(intent: Intent) {
    val activity = appContext.currentActivity
    if (activity != null) activity.startActivity(intent)
    else context.startActivity(intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
  }

  private fun queueStats(): Map<String, Any?> {
    val s = store().stats()
    return mapOf(
      "unsent" to s.unsent.toDouble(),
      "unsentReadings" to s.unsentReadings.toDouble(),
      "deadLetter" to s.deadLetter.toDouble(),
      "oldestUnsentTs" to s.oldestUnsentTs?.toDouble(),
      "total" to s.total.toDouble(),
    )
  }

  private fun status(): Map<String, Any?> {
    val p = prefs()
    val creds = p.credentials()
    return mapOf(
      "paired" to (creds != null),
      "server" to creds?.server,
      "deviceId" to creds?.deviceId,
      "trackId" to creds?.trackId,
      "enabled" to p.enabled,
      "running" to TrackerService.running,
      "mode" to p.mode,
      "authBlocked" to p.authBlocked,
      "lastFix" to store().lastFix()?.let { TrackerService.fixMap(it) },
      "lastUpload" to p.lastUpload(),
      "queue" to queueStats(),
      "permissions" to DeviceState.permissions(context),
      "config" to p.configJson,
      "configRev" to p.configRev,
      "appVersion" to DeviceState.appVersion(context),
      "serverTooOld" to p.serverTooOld,
      "hasBarometer" to Barometer.available(context),
    )
  }
}
