package net.tgxn.outside.tracker

import android.annotation.SuppressLint
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.location.Location
import android.os.Build
import android.os.IBinder
import android.os.Looper
import androidx.core.app.NotificationCompat
import androidx.core.app.ServiceCompat
import androidx.core.content.ContextCompat
import com.google.android.gms.location.FusedLocationProviderClient
import com.google.android.gms.location.LocationCallback
import com.google.android.gms.location.LocationRequest
import com.google.android.gms.location.LocationResult
import com.google.android.gms.location.LocationServices
import com.google.android.gms.location.Priority
import java.util.Locale
import kotlin.math.roundToInt
import org.json.JSONObject

/**
 * Foreground location service (type=location). Writes every fix to FixStore first, then emits it to
 * JS (if alive), nudges the uploader and reads the barometer. START_STICKY + BootReceiver keep it running.
 */
class TrackerService : Service() {
  private lateinit var fused: FusedLocationProviderClient
  private lateinit var prefs: TrackerPrefs
  private lateinit var store: FixStore
  private var callback: LocationCallback? = null

  /** For "auto": which concrete mode is active, and where the current still period started. */
  private var autoActive = "significant"
  private var stillAnchor: Fix? = null
  private var lastFix: Fix? = null

  override fun onBind(intent: Intent?): IBinder? = null

  override fun onCreate() {
    super.onCreate()
    fused = LocationServices.getFusedLocationProviderClient(this)
    prefs = TrackerPrefs(this)
    store = FixStore.get(this)
  }

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    // Always promote to foreground first: Android kills a started FGS that doesn't within seconds.
    if (!startInForeground()) return START_NOT_STICKY

    // Null intent = restarted by the system after process death (START_STICKY).
    if (!prefs.enabled || prefs.mode == "off") {
      stopTracking(); stopSelf(); return START_NOT_STICKY
    }
    if (intent == null) store.log("warn", "service", "restarted by system")
    applyMode()
    return START_STICKY
  }

  override fun onDestroy() {
    stopTracking()
    running = false
    TrackerBus.emit("onStatus", mapOf("running" to false))
    super.onDestroy()
  }

  private fun startInForeground(): Boolean = try {
    ensureChannel(this)
    ServiceCompat.startForeground(this, NOTIFICATION_ID, buildNotification(), ServiceInfo.FOREGROUND_SERVICE_TYPE_LOCATION)
    running = true
    true
  } catch (e: Exception) {
    // e.g. ForegroundServiceStartNotAllowedException, or location permission missing on Android 14+.
    store.log("error", "service", "could not start foreground: ${e.javaClass.simpleName}: ${e.message}")
    running = false
    stopSelf()
    false
  }

  private fun requestedMode(): String = prefs.mode

  private fun concreteMode(): String = if (requestedMode() == "auto") autoActive else requestedMode()

  @SuppressLint("MissingPermission")
  private fun applyMode() {
    if (!DeviceState.hasFineLocation(this)) {
      store.log("error", "service", "no location permission; not tracking")
      TrackerBus.emit("onStatus", mapOf("running" to true, "error" to "no_permission"))
      return
    }
    val cfg = prefs.config
    val mode = concreteMode()
    val request = when (mode) {
      "move" -> LocationRequest.Builder(Priority.PRIORITY_HIGH_ACCURACY, cfg.moveIntervalS * 1000)
        .setMinUpdateIntervalMillis(cfg.moveIntervalS * 500)
        .setMinUpdateDistanceMeters(cfg.moveMinDistanceM)
        .build()
      else -> LocationRequest.Builder(Priority.PRIORITY_BALANCED_POWER_ACCURACY, cfg.significantIntervalS * 1000)
        .setMinUpdateIntervalMillis(cfg.significantIntervalS * 500)
        .setMinUpdateDistanceMeters(cfg.significantMinDistanceM)
        .build()
    }
    StillReadingReceiver.update(this)
    callback?.let { fused.removeLocationUpdates(it) }
    val cb = object : LocationCallback() {
      override fun onLocationResult(result: LocationResult) {
        for (loc in result.locations) onLocation(loc)
      }
    }
    callback = cb
    try {
      fused.requestLocationUpdates(request, cb, Looper.getMainLooper())
      store.log("info", "service", "tracking: requested=${requestedMode()} active=$mode")
      updateNotification()
      TrackerBus.emit("onStatus", mapOf("running" to true, "mode" to requestedMode(), "activeMode" to mode))
    } catch (e: SecurityException) {
      store.log("error", "service", "location permission revoked: ${e.message}")
    }
  }

  private fun stopTracking() {
    callback?.let { fused.removeLocationUpdates(it) }
    callback = null
    StillReadingReceiver.cancel(this)
  }

  private fun onLocation(loc: Location) {
    val collect = prefs.config.collect
    val battery = if (collect.battery) DeviceState.battery(this) else null
    val fix = Fix(
      ts = loc.time,
      lat = loc.latitude,
      lon = loc.longitude,
      acc = if (loc.hasAccuracy()) loc.accuracy else null,
      alt = if (loc.hasAltitude()) loc.altitude else null,
      vacc = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && loc.hasVerticalAccuracy()) loc.verticalAccuracyMeters else null,
      spd = if (loc.hasSpeed()) loc.speed else null,
      brg = if (loc.hasBearing()) loc.bearing else null,
      src = "fused",
      batt = battery?.percent,
      chg = battery?.charging,
      net = if (collect.network) DeviceState.network(this) else null,
      mode = concreteMode(),
    )
    // 1. Durable first. If this throws, nothing else happens for this fix and we log loudly.
    val id = try {
      store.insertFix(fix)
    } catch (e: Exception) {
      store.log("error", "store", "insert failed: ${e.message}")
      return
    }
    // 2. Everything else is best-effort.
    TrackerBus.emit("onFix", fixMap(fix) + ("id" to id.toDouble()))
    if (requestedMode() == "auto") evaluateAuto(fix)
    lastFix = fix
    StillReadingReceiver.lastFixAt = System.currentTimeMillis()
    if (collect.pressure) readPressure(fix.ts)
    UploadScheduler.onNewFix(this)
    updateNotification()
  }

  /** The air pressure just after a fix, kept as a reading at the fix's time. */
  private fun readPressure(ts: Long) = Barometer.read(this) { hPa ->
    if (hPa == null) return@read
    try {
      store.insertReading(ts, JSONObject().put("pressure", hPa))
    } catch (e: Exception) {
      store.log("error", "store", "reading insert failed: ${e.message}")
    }
  }

  /** Auto mode: Move while moving, Significant after N minutes within a small radius. */
  private fun evaluateAuto(fix: Fix) {
    val cfg = prefs.config
    val prev = lastFix
    if (autoActive == "significant") {
      val fast = (fix.spd ?: 0f) > cfg.autoMoveSpeedMps
      val jumped = prev != null && distanceM(prev, fix) > 100
      if (fast || jumped) {
        autoActive = "move"; stillAnchor = fix
        store.log("info", "auto", "moving (speed=${fix.spd}, jumped=$jumped) -> move")
        applyMode()
      }
    } else {
      val anchor = stillAnchor
      if (anchor == null || distanceM(anchor, fix) > cfg.autoStillRadiusM) {
        stillAnchor = fix
      } else if (fix.ts - anchor.ts >= cfg.autoStillMinutes * 60_000) {
        autoActive = "significant"; stillAnchor = null
        store.log("info", "auto", "still for ${cfg.autoStillMinutes} min -> significant")
        applyMode()
      }
    }
  }

  /**
   * Title is the activity; text is the last fix's coordinates and accuracy, plus the pending count when
   * there is one. No Stop action: recording is stopped in the app. The timestamp is the last fix's.
   */
  private fun buildNotification(): Notification {
    val unsent = try { FixStore.get(this).stats().unsent } catch (e: Exception) { 0L }
    // After a restart there is no fix this run yet: show the last stored one.
    val fix = lastFix ?: try { FixStore.get(this).lastFix() } catch (e: Exception) { null }
    val launch = packageManager.getLaunchIntentForPackage(packageName)?.let {
      PendingIntent.getActivity(this, 0, it, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
    }

    val title = when (if (::prefs.isInitialized) requestedMode() else null) {
      null -> "Starting"
      "auto" -> if (autoActive == "move") "Moving" else "Stationary"
      else -> "Recording"
    }
    val coords = fix?.let { String.format(Locale.US, "%.5f, %.5f", it.lat, it.lon) }
    val acc = fix?.acc?.let { "±${it.roundToInt()} m" }
    val pending = unsent.takeIf { it > 0 }?.let { "$it pending" }
    val text = listOfNotNull(coords ?: "Waiting for a fix", acc, pending).joinToString(" · ")

    return NotificationCompat.Builder(this, CHANNEL_ID)
      // White-on-transparent silhouette in res/drawable-*dpi (Android tints it; colour icons render as a blob).
      .setSmallIcon(R.drawable.ic_stat_outside)
      .setColor(0xFFFC7E02.toInt()) // brand sunset orange: readable on light and dark shades
      .setContentTitle(title)
      .setContentText(text)
      .setShowWhen(fix != null)
      .setWhen(fix?.ts ?: System.currentTimeMillis())
      .setOngoing(true)
      .setOnlyAlertOnce(true)
      .setSilent(true)
      .setCategory(NotificationCompat.CATEGORY_SERVICE)
      .setPriority(NotificationCompat.PRIORITY_LOW)
      .setContentIntent(launch)
      .build()
  }

  private fun updateNotification() {
    try {
      (getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager).notify(NOTIFICATION_ID, buildNotification())
    } catch (_: Exception) {
    }
  }

  companion object {
    const val CHANNEL_ID = "outside_tracking"
    const val NOTIFICATION_ID = 7301
    const val ACTION_UPDATE = "net.tgxn.outside.tracker.UPDATE"

    @Volatile
    var running = false
      private set

    fun ensureChannel(context: Context) {
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
        val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        if (nm.getNotificationChannel(CHANNEL_ID) == null) {
          nm.createNotificationChannel(
            NotificationChannel(CHANNEL_ID, "Location recording", NotificationManager.IMPORTANCE_LOW).apply {
              description = "Shown while Outside records your location"
            }
          )
        }
      }
    }

    /** Start (or re-apply mode to) the service. Must be called from a foreground context or with background location. */
    /**
     * Start (or re-apply mode to) the service. Returns false without starting if location permission is
     * missing: a service started with startForegroundService() that can't then call startForeground()
     * (Android refuses a location FGS without the permission) crashes the app.
     */
    fun start(context: Context): Boolean {
      if (!DeviceState.hasFineLocation(context)) {
        FixStore.get(context).log("error", "service", "not starting: location permission not granted")
        return false
      }
      ContextCompat.startForegroundService(context, Intent(context, TrackerService::class.java).setAction(ACTION_UPDATE))
      return true
    }

    fun stop(context: Context) {
      context.stopService(Intent(context, TrackerService::class.java))
    }

    internal fun distanceM(a: Fix, b: Fix): Float {
      val out = FloatArray(1)
      Location.distanceBetween(a.lat, a.lon, b.lat, b.lon, out)
      return out[0]
    }

    internal fun fixMap(f: Fix): Map<String, Any?> = mapOf(
      "ts" to f.ts.toDouble(), "lat" to f.lat, "lon" to f.lon,
      "acc" to f.acc?.toDouble(), "alt" to f.alt, "vacc" to f.vacc?.toDouble(),
      "spd" to f.spd?.toDouble(), "brg" to f.brg?.toDouble(), "src" to f.src,
      "batt" to f.batt, "chg" to f.chg, "net" to f.net, "mode" to f.mode,
    )
  }
}
