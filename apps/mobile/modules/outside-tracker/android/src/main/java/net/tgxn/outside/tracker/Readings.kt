package net.tgxn.outside.tracker

import android.app.AlarmManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.hardware.Sensor
import android.hardware.SensorEvent
import android.hardware.SensorEventListener
import android.hardware.SensorManager
import android.os.Handler
import android.os.Looper
import android.os.PowerManager
import android.os.SystemClock
import org.json.JSONObject
import kotlin.math.roundToInt

/** One quick look at the barometer. */
internal object Barometer {
  private const val TIMEOUT_MS = 2_000L

  private fun find(context: Context): Pair<SensorManager, Sensor>? {
    val sm = context.getSystemService(Context.SENSOR_SERVICE) as SensorManager
    return sm.getDefaultSensor(Sensor.TYPE_PRESSURE)?.let { sm to it }
  }

  fun available(context: Context): Boolean = find(context) != null

  /**
   * The air pressure in hPa, or null if there's no barometer or it doesn't answer within 2 s. `done` runs
   * once, on the main thread. The phone is kept awake for it, and a value that arrives late (the CPU slept
   * anyway) is dropped: it would be from another moment.
   */
  fun read(context: Context, done: (Double?) -> Unit) {
    val (sm, sensor) = find(context) ?: return done(null)
    val main = Handler(Looper.getMainLooper())
    val started = SystemClock.elapsedRealtime()
    val awake = (context.getSystemService(Context.POWER_SERVICE) as PowerManager)
      .newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "outside:barometer")
    awake.acquire(TIMEOUT_MS + 1_000)

    var finished = false
    lateinit var listener: SensorEventListener
    fun finish(hPa: Double?) {
      if (finished) return
      finished = true
      sm.unregisterListener(listener)
      main.removeCallbacksAndMessages(null)
      try {
        done(hPa)
      } finally {
        if (awake.isHeld) awake.release()
      }
    }
    listener = object : SensorEventListener {
      override fun onSensorChanged(event: SensorEvent) {
        val value = event.values.firstOrNull()?.toDouble()
        val inTime = SystemClock.elapsedRealtime() - started <= TIMEOUT_MS
        finish(value?.takeIf { inTime && it > 0 }?.let { (it * 100).roundToInt() / 100.0 })
      }

      override fun onAccuracyChanged(sensor: Sensor?, accuracy: Int) = Unit
    }
    if (!sm.registerListener(listener, sensor, SensorManager.SENSOR_DELAY_NORMAL, main)) return finish(null)
    main.postDelayed({ finish(null) }, TIMEOUT_MS)
  }
}

/**
 * Readings while the phone is still (docs/07-mobile-app.md#phone-readings): battery, network and air
 * pressure every `collect.stillMinutes`, from an alarm that also fires in Doze. A fix counts as a reading,
 * so the alarm waits that long after the last one. Android decides the exact moment.
 */
class StillReadingReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent) {
    val prefs = TrackerPrefs(context)
    val collect = prefs.config.collect
    if (!wanted(context, prefs, collect)) return
    val wait = remainingMs(context, collect)
    if (wait > 0) return schedule(context, wait)

    schedule(context, collect.stillMinutes * 60_000)
    val now = System.currentTimeMillis()
    val data = JSONObject()
    if (collect.battery) {
      val battery = DeviceState.battery(context)
      battery.percent?.let { data.put("batt", it) }
      battery.charging?.let { data.put("chg", it) }
    }
    if (collect.network) data.put("net", DeviceState.network(context))
    if (!collect.pressure) return save(context, now, data)
    val pending = goAsync()
    Barometer.read(context) { hPa ->
      try {
        hPa?.let { data.put("pressure", it) }
        save(context, now, data)
      } finally {
        pending.finish()
      }
    }
  }

  private fun save(context: Context, ts: Long, data: JSONObject) {
    if (data.length() == 0) return
    val store = FixStore.get(context)
    try {
      store.insertReading(ts, data)
    } catch (e: Exception) {
      store.log("error", "store", "reading insert failed: ${e.message}")
    }
    // No upload is started for it: the next one takes it along.
  }

  companion object {
    private const val REQUEST = 7302

    /** Wall clock of the last fix this process saw. */
    @Volatile
    var lastFixAt = 0L

    private fun wanted(context: Context, prefs: TrackerPrefs, c: Collect) =
      prefs.enabled && prefs.mode != "off" && c.stillMinutes > 0 &&
        (c.battery || c.network || (c.pressure && Barometer.available(context)))

    private fun remainingMs(context: Context, c: Collect): Long {
      val last = if (lastFixAt > 0) lastFixAt else FixStore.get(context).lastFix()?.ts ?: 0L
      val since = System.currentTimeMillis() - last
      // Within a minute is close enough; a fix from the future (clock change) doesn't hold it up.
      val wait = c.stillMinutes * 60_000 - since
      return if (since < 0 || wait <= 60_000) 0L else wait
    }

    /** Start, restart or stop the alarm after the tracker or its config changed. */
    fun update(context: Context) {
      val prefs = TrackerPrefs(context)
      val c = prefs.config.collect
      if (wanted(context, prefs, c)) schedule(context, c.stillMinutes * 60_000) else cancel(context)
    }

    fun cancel(context: Context) {
      alarms(context).cancel(intent(context))
    }

    private fun schedule(context: Context, inMs: Long) {
      alarms(context).setAndAllowWhileIdle(
        AlarmManager.ELAPSED_REALTIME_WAKEUP, SystemClock.elapsedRealtime() + inMs, intent(context)
      )
    }

    private fun alarms(context: Context) = context.getSystemService(Context.ALARM_SERVICE) as AlarmManager

    private fun intent(context: Context): PendingIntent = PendingIntent.getBroadcast(
      context, REQUEST, Intent(context, StillReadingReceiver::class.java),
      PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
    )
  }
}
