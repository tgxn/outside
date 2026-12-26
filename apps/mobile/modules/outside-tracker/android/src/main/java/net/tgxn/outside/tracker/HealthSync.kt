package net.tgxn.outside.tracker

import android.app.ActivityManager
import android.content.Context
import android.content.Intent
import android.content.SharedPreferences
import android.os.Build
import android.os.ext.SdkExtensions
import androidx.health.connect.client.HealthConnectClient
import androidx.health.connect.client.HealthConnectFeatures
import androidx.health.connect.client.PermissionController
import androidx.health.connect.client.changes.UpsertionChange
import androidx.health.connect.client.permission.HealthPermission
import androidx.health.connect.client.records.HeartRateRecord
import androidx.health.connect.client.records.Record
import androidx.health.connect.client.records.StepsRecord
import androidx.health.connect.client.records.metadata.DataOrigin
import androidx.health.connect.client.request.AggregateRequest
import androidx.health.connect.client.request.ChangesTokenRequest
import androidx.health.connect.client.request.ReadRecordsRequest
import androidx.health.connect.client.time.TimeRangeFilter
import expo.modules.kotlin.activityresult.AppContextActivityResultContract
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import org.json.JSONArray
import org.json.JSONObject
import java.time.Duration
import java.time.Instant
import kotlin.reflect.KClass

/** The health data Outside reads. `key` is the metric's in `METRICS` (@outside/shared). */
internal enum class HealthMetric(val key: String, val type: KClass<out Record>, val pageSize: Int) {
  STEPS("steps", StepsRecord::class, 1000),

  /** A record is a series, an hour or a day of samples in some apps: fewer at a time. */
  HEART_RATE("hr", HeartRateRecord::class, 100);

  val permission: String get() = HealthPermission.getReadPermission(type)

  fun choice(c: Collect): HealthChoice = if (this == STEPS) c.steps else c.hr

  companion object {
    fun of(key: String): HealthMetric? = entries.firstOrNull { it.key == key }
  }
}

/** Where reading got to, per metric. Nothing health-related is stored on the phone but this. */
private class HealthState(context: Context) {
  private val p: SharedPreferences =
    context.applicationContext.getSharedPreferences("outside_health", Context.MODE_PRIVATE)

  /** The server and device the bookmarks are for: another one hasn't had any of it. */
  var owner: String?
    get() = p.getString("owner", null)
    set(v) = p.edit().putString("owner", v).apply()

  var lastAt: Long
    get() = p.getLong("last_at", 0)
    set(v) = p.edit().putLong("last_at", v).apply()

  /** Not before this after a failure, so neither Health Connect's limits nor the battery is hammered. */
  var retryAt: Long
    get() = p.getLong("retry_at", 0)
    set(v) = p.edit().putLong("retry_at", v).apply()

  fun result(status: String, sent: Int, error: String?) {
    p.edit().putLong("tried_at", System.currentTimeMillis())
      .putString("status", status).putInt("sent", sent).putString("error", error).apply()
  }

  fun lastResult(): Map<String, Any?> = mapOf(
    "at" to p.getLong("tried_at", 0).takeIf { it > 0 }?.toDouble(),
    "status" to p.getString("status", null),
    "sent" to p.getInt("sent", 0),
    "error" to p.getString("error", null),
  )

  /** Health Connect's bookmark: changes after it haven't been read. */
  fun token(m: HealthMetric): String? = p.getString("${m.key}.token", null)
  fun setToken(m: HealthMetric, v: String?) = p.edit().putString("${m.key}.token", v).apply()

  /** Packages that have written this metric, as far as we've seen. */
  fun seen(m: HealthMetric): Set<String> = strings("${m.key}.seen")
  fun addSeen(m: HealthMetric, packages: Collection<String>) {
    val all = seen(m) + packages
    if (all != seen(m)) p.edit().putStringSet("${m.key}.seen", all).apply()
  }

  /** Packages whose earlier records have been sent: the last 30 days, or everything with `history`. */
  fun caughtUp(m: HealthMetric, history: Boolean): Set<String> = strings(caughtUpKey(m, history))
  fun setCaughtUp(m: HealthMetric, history: Boolean, v: Set<String>) =
    p.edit().putStringSet(caughtUpKey(m, history), v).apply()

  /** How far catching up has got, when it takes more than one run. */
  fun cursor(m: HealthMetric, pkg: String, history: Boolean): Long = p.getLong(cursorKey(m, pkg, history), 0)
  fun setCursor(m: HealthMetric, pkg: String, history: Boolean, ts: Long?) {
    val e = p.edit()
    if (ts == null) e.remove(cursorKey(m, pkg, history)) else e.putLong(cursorKey(m, pkg, history), ts)
    e.apply()
  }

  /** Forget the bookmarks (not what's been seen): the next run catches up again. Repeats change nothing. */
  fun restart(m: HealthMetric) = forget { it.startsWith("${m.key}.") && it != "${m.key}.seen" }

  /** The bookmark ran out: the last 30 days need reading again, but not what's older. */
  fun expire(m: HealthMetric) =
    forget { it == "${m.key}.token" || it == caughtUpKey(m, false) || it.startsWith(cursorKey(m, "", false)) }

  private fun forget(which: (String) -> Boolean) {
    val e = p.edit()
    p.all.keys.filter(which).forEach { e.remove(it) }
    e.apply()
  }

  private fun strings(key: String): Set<String> = p.getStringSet(key, null)?.toSet() ?: emptySet()
  private fun caughtUpKey(m: HealthMetric, history: Boolean) = "${m.key}.caught_up${if (history) "_all" else ""}"
  private fun cursorKey(m: HealthMetric, pkg: String, history: Boolean) =
    "${m.key}.cursor${if (history) "_all" else ""}.$pkg"
}

/**
 * Steps and heart rate from Health Connect to the server (docs/07-mobile-app.md#health-connect). Health
 * Connect is the queue: the bookmark moves only once the server has confirmed what came before it.
 */
internal object HealthSync {
  /** The phone's own step counter among the ticked sources (`PHONE_SOURCE` in @outside/shared). */
  const val PHONE = "phone"

  private const val HOUR_MS = 3_600_000L
  private const val MINUTE_MS = 60_000L
  private val CATCH_UP: Duration = Duration.ofDays(30)

  /** The earliest time the server takes. */
  private val EPOCH_2000: Instant = Instant.ofEpochMilli(946_684_800_000)

  /** WorkManager stops a run after 10 minutes; stop before that, at a point to go on from. */
  private const val BUDGET_MS = 7 * MINUTE_MS
  private const val MAX_RECORDS = 500
  private const val MAX_SAMPLES = 50_000

  /** Outcomes only opening the app can change: reading again before that is pointless. */
  private val WAITS_FOR_APP = setOf("permission", "background")

  private val lock = Mutex()

  /** Health Connect's name for the phone's own steps; the apps' package names otherwise. */
  fun sourceOf(pkg: String): String =
    if (pkg == "android" || pkg.startsWith("com.android.healthconnect.phone.")) PHONE else pkg

  private fun client(context: Context): HealthConnectClient? =
    if (HealthConnectClient.getSdkStatus(context) == HealthConnectClient.SDK_AVAILABLE) {
      HealthConnectClient.getOrCreate(context)
    } else null

  private fun hasFeature(client: HealthConnectClient, feature: Int): Boolean =
    client.features.getFeatureStatus(feature) == HealthConnectFeatures.FEATURE_STATUS_AVAILABLE

  private fun inForeground(): Boolean {
    val state = ActivityManager.RunningAppProcessInfo()
    ActivityManager.getMyMemoryState(state)
    return state.importance <= ActivityManager.RunningAppProcessInfo.IMPORTANCE_FOREGROUND
  }

  // ---- when ----

  /** Whether health data is on and it's time to read it again. */
  fun due(context: Context, cfg: TrackerConfig): Boolean {
    val c = cfg.collect
    if (!c.steps.on && !c.hr.on) return false
    val every = when (c.healthSend) {
      "hourly" -> 55 * MINUTE_MS
      "daily" -> 23 * HOUR_MS
      else -> return false
    }
    val state = HealthState(context)
    val now = System.currentTimeMillis()
    if (state.retryAt - now in 1..HOUR_MS) return false
    // After the clock was set back, the last time is in the future.
    return now - state.lastAt >= every || state.lastAt > now
  }

  /** The app is open: what was waiting for that (or for access given in it) can be tried again. */
  fun appOpened(context: Context) {
    val state = HealthState(context)
    val last = state.lastResult()["status"]
    if (WAITS_FOR_APP.any { it == last }) state.retryAt = 0
  }

  /** The choices changed: don't wait for the next hour, and forget where reading got to for what's now off. */
  fun choicesChanged(context: Context, collect: Collect) {
    val state = HealthState(context)
    HealthMetric.entries.filter { !it.choice(collect).on }.forEach { state.restart(it) }
    state.lastAt = 0
    state.retryAt = 0
  }

  // ---- reading and sending ----

  private class Stop(val status: String, message: String) : Exception(message)

  private class Run(
    val context: Context,
    val client: HealthConnectClient,
    val creds: Credentials,
    val state: HealthState,
    val prefs: TrackerPrefs,
    val store: FixStore,
  ) {
    val deadline = System.currentTimeMillis() + BUDGET_MS
    var sent = 0
    var rejected = 0
    val outOfTime: Boolean get() = System.currentTimeMillis() > deadline
  }

  /** Reads what's new and sends it. Doesn't throw (unless cancelled); the outcome is in [status]. */
  suspend fun run(context: Context, creds: Credentials) {
    lock.withLock { runLocked(context, creds) }
  }

  private suspend fun runLocked(context: Context, creds: Credentials) {
    val prefs = TrackerPrefs(context)
    val state = HealthState(context)
    val store = FixStore.get(context)
    val collect = prefs.config.collect

    val owner = "${creds.server}|${creds.deviceId}"
    if (state.owner != owner) {
      HealthMetric.entries.forEach { state.restart(it) }
      state.owner = owner
    }
    // Off means nothing is read, and on again starts with the last 30 days.
    HealthMetric.entries.filter { !it.choice(collect).on }.forEach { state.restart(it) }
    val wanted = HealthMetric.entries.filter { it.choice(collect).on }
    if (wanted.isEmpty()) return

    try {
      val client = client(context) ?: throw Stop("unavailable", "Health Connect isn't available")
      val granted = client.permissionController.getGrantedPermissions()
      val allowed = wanted.filter { it.permission in granted }
      if (allowed.isEmpty()) throw Stop("permission", "Health Connect access isn't allowed")
      if (!inForeground() && HealthPermission.PERMISSION_READ_HEALTH_DATA_IN_BACKGROUND !in granted) {
        throw Stop("background", "Waiting for the app to be opened")
      }
      val history = collect.history && HealthPermission.PERMISSION_READ_HEALTH_DATA_HISTORY in granted
      val run = Run(context, client, creds, state, prefs, store)
      val finished = allowed.all { sync(run, it, it.choice(collect).sources, history) }

      if (run.sent > 0 || run.rejected > 0) {
        store.log("info", "health", "sent ${run.sent} records${if (run.rejected > 0) ", ${run.rejected} rejected" else ""}")
      }
      // Out of time: stays due, so the next run goes on from here.
      if (finished) state.lastAt = System.currentTimeMillis()
      state.retryAt = 0
      if (allowed.size < wanted.size) state.result("permission", run.sent, "Not all of it is allowed in Health Connect")
      else state.result(if (finished) "ok" else "catching_up", run.sent, null)
    } catch (e: CancellationException) {
      throw e
    } catch (e: Stop) {
      if (e.status in WAITS_FOR_APP) {
        state.retryAt = System.currentTimeMillis() + HOUR_MS
      } else {
        store.log("warn", "health", e.message ?: e.status)
        state.retryAt = System.currentTimeMillis() + 15 * MINUTE_MS
      }
      state.result(e.status, 0, e.message)
    } catch (e: Exception) {
      // Health Connect limits how much is read in the background, among other things.
      store.log("warn", "health", "${e.javaClass.simpleName}: ${e.message}")
      state.retryAt = System.currentTimeMillis() + 15 * MINUTE_MS
      state.result("error", 0, e.message ?: e.javaClass.simpleName)
    }
  }

  /** One metric: false if time ran out before it was all sent. */
  private suspend fun sync(run: Run, m: HealthMetric, ticked: Set<String>, history: Boolean): Boolean {
    val state = run.state
    if (state.token(m) == null) {
      // The bookmark comes first: what's written while catching up is after it, so nothing falls between.
      state.setToken(m, run.client.getChangesToken(ChangesTokenRequest(setOf(m.type))))
      findSources(run.client, state, m)
    }
    if (!changes(run, m, ticked)) return false
    return catchUp(run, m, ticked, history)
  }

  /** New and edited records since the bookmark. Deletions are ignored: Health Connect tidies up after itself. */
  private suspend fun changes(run: Run, m: HealthMetric, ticked: Set<String>): Boolean {
    while (true) {
      if (run.outOfTime) return false
      val res = run.client.getChanges(run.state.token(m) ?: return true)
      if (res.changesTokenExpired) {
        // Not read for 30 days: start over with the last 30.
        run.store.log("info", "health", "${m.key}: bookmark expired; reading the last 30 days again")
        run.state.expire(m)
        run.state.setToken(m, run.client.getChangesToken(ChangesTokenRequest(setOf(m.type))))
        return true
      }
      val records = res.changes.filterIsInstance<UpsertionChange>().map { it.record }.filter { m.type.isInstance(it) }
      run.state.addSeen(m, records.map { it.metadata.dataOrigin.packageName }.toSet())
      send(run, records.filter { sourceOf(it.metadata.dataOrigin.packageName) in ticked })
      run.state.setToken(m, res.nextChangesToken)
      if (!res.hasMore) return true
    }
  }

  /** The earlier records of sources that were just ticked: the last 30 days, or all of them. */
  private suspend fun catchUp(run: Run, m: HealthMetric, ticked: Set<String>, history: Boolean): Boolean {
    val state = run.state
    // The ticks may come from the server, on a phone that hasn't seen those sources itself yet.
    val packages = state.seen(m).filter { sourceOf(it) in ticked }.toSet() + (ticked - PHONE)
    // Unticked ones lose their place, so ticking them again catches up on what was skipped.
    for (all in listOf(false, true)) state.setCaughtUp(m, all, state.caughtUp(m, all).intersect(packages))

    val now = Instant.now()
    for (pkg in packages) {
      val older = history && pkg !in state.caughtUp(m, true)
      if (!older && pkg in state.caughtUp(m, false)) continue
      val from = maxOf(
        if (older) EPOCH_2000 else now.minus(CATCH_UP),
        Instant.ofEpochMilli(state.cursor(m, pkg, older)),
      )
      var page: String? = null
      do {
        if (run.outOfTime) return false
        val (records, next) = read(run.client, m, from, now, pkg, page)
        send(run, records)
        records.lastOrNull()?.let { state.setCursor(m, pkg, older, startOf(it).toEpochMilli()) }
        page = next
      } while (page != null)
      state.setCaughtUp(m, false, state.caughtUp(m, false) + pkg)
      if (older) state.setCaughtUp(m, true, state.caughtUp(m, true) + pkg)
      state.setCursor(m, pkg, older, null)
    }
    return true
  }

  /** Read only as Records, so the exact subtype doesn't matter. */
  @Suppress("UNCHECKED_CAST")
  private fun recordType(m: HealthMetric): KClass<Record> = m.type as KClass<Record>

  private suspend fun read(
    client: HealthConnectClient, m: HealthMetric, from: Instant, to: Instant, pkg: String, page: String?,
  ): Pair<List<Record>, String?> {
    val res = client.readRecords(
      ReadRecordsRequest(
        recordType = recordType(m),
        timeRangeFilter = TimeRangeFilter.between(from, to),
        dataOriginFilter = setOf(DataOrigin(pkg)),
        ascendingOrder = true,
        pageSize = m.pageSize,
        pageToken = page,
      )
    )
    return res.records to res.pageToken
  }

  private fun startOf(r: Record): Instant = when (r) {
    is StepsRecord -> r.startTime
    is HeartRateRecord -> r.startTime
    else -> Instant.EPOCH
  }

  /** The wire format of POST /ingest/health; null for a record with nothing in it. */
  private fun toJson(r: Record): JSONObject? {
    val o = JSONObject()
      .put("externalId", r.metadata.id)
      .put("origin", r.metadata.dataOrigin.packageName)
      .put("modifiedAt", r.metadata.lastModifiedTime.toEpochMilli())
    return when (r) {
      is StepsRecord -> o.put("metric", HealthMetric.STEPS.key)
        .put("startTs", r.startTime.toEpochMilli()).put("endTs", r.endTime.toEpochMilli())
        .put("value", r.count)
      is HeartRateRecord -> {
        if (r.samples.isEmpty()) return null
        val start = r.startTime.toEpochMilli()
        val samples = r.samples.sortedBy { it.time }
        o.put("metric", HealthMetric.HEART_RATE.key)
          .put("startTs", start).put("endTs", r.endTime.toEpochMilli())
          .put("offsetsMs", JSONArray().apply { samples.forEach { put((it.time.toEpochMilli() - start).coerceAtLeast(0L)) } })
          .put("values", JSONArray().apply { samples.forEach { put(it.beatsPerMinute) } })
      }
      else -> null
    }
  }

  private fun sizeOf(r: Record): Int = if (r is HeartRateRecord) r.samples.size else 1

  /** Sends records in batches the server takes. Returns only once it has confirmed them all. */
  private fun send(run: Run, records: List<Record>) {
    var batch = ArrayList<Record>()
    var samples = 0
    for (r in records) {
      if (batch.isNotEmpty() && (batch.size >= MAX_RECORDS || samples + sizeOf(r) > MAX_SAMPLES)) {
        post(run, batch)
        batch = ArrayList()
        samples = 0
      }
      batch.add(r)
      samples += sizeOf(r)
    }
    post(run, batch)
  }

  private fun post(run: Run, records: List<Record>) {
    val items = records.mapNotNull { toJson(it) }
    if (items.isEmpty()) return
    val body = JSONObject().put("records", JSONArray().apply { items.forEach { put(it) } })
    val res = Http.request("POST", "${run.creds.server}/api/v1/ingest/health", run.creds.token, body.toString())
      ?: throw Stop("error", "Network error")
    when {
      res.code in 200..299 -> {
        val rejected = UploadWorker.rejected(try { JSONObject(res.body) } catch (e: Exception) { JSONObject() })
        // They stay in Health Connect; sending them again wouldn't change the answer.
        rejected.entries.take(5).forEach { (i, why) ->
          run.store.log("warn", "health", "rejected ($why): ${items.getOrNull(i)?.toString()?.take(200)}")
        }
        run.rejected += rejected.size
        run.sent += items.size - rejected.size
        run.prefs.serverTooOld = false
      }
      res.code == 401 || res.code == 403 -> {
        run.prefs.authBlocked = true
        throw Stop("error", "The server refused this device (HTTP ${res.code})")
      }
      res.code == 404 -> {
        UploadWorker.tooOld(run.prefs, run.store)
        throw Stop("server", "The server is too old for health data")
      }
      res.code == 413 && records.size > 1 -> {
        post(run, records.subList(0, records.size / 2))
        post(run, records.subList(records.size / 2, records.size))
      }
      res.code == 400 || res.code == 413 -> {
        run.store.log("error", "health", "HTTP ${res.code} for ${items.size} records: ${res.body.take(300)}")
        run.rejected += items.size
      }
      else -> throw Stop("error", "HTTP ${res.code}")
    }
  }

  // ---- for Settings ----

  /** Which packages have written a metric lately: whatever counts in the totals, and the newest records' writers. */
  private suspend fun findSources(client: HealthConnectClient, state: HealthState, m: HealthMetric) {
    val now = Instant.now()
    val range = TimeRangeFilter.between(now.minus(CATCH_UP), now)
    val total = if (m == HealthMetric.STEPS) StepsRecord.COUNT_TOTAL else HeartRateRecord.MEASUREMENTS_COUNT
    val counted = client.aggregate(AggregateRequest(setOf(total), range)).dataOrigins
    val newest = client.readRecords(
      ReadRecordsRequest(recordType = recordType(m), timeRangeFilter = range, ascendingOrder = false, pageSize = m.pageSize)
    ).records.map { it.metadata.dataOrigin }
    state.addSeen(m, (counted + newest).map { it.packageName })
  }

  /** Looks again for a metric's sources. Needs its permission, with the app open. */
  suspend fun refreshSources(context: Context, m: HealthMetric) {
    val client = client(context) ?: return
    if (m.permission in client.permissionController.getGrantedPermissions()) findSources(client, HealthState(context), m)
  }

  /** Android 14 with SDK extension 20 counts steps itself, once an app may read them. */
  private fun phoneCountsSteps(): Boolean =
    Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE &&
      SdkExtensions.getExtensionVersion(Build.VERSION_CODES.UPSIDE_DOWN_CAKE) >= 20

  suspend fun status(context: Context): Map<String, Any?> {
    val state = HealthState(context)
    val client = client(context)
    val granted = client?.permissionController?.getGrantedPermissions() ?: emptySet()
    return mapOf(
      "available" to when (HealthConnectClient.getSdkStatus(context)) {
        HealthConnectClient.SDK_AVAILABLE -> "yes"
        HealthConnectClient.SDK_UNAVAILABLE_PROVIDER_UPDATE_REQUIRED -> "install"
        else -> "no"
      },
      "background" to access(client, HealthConnectFeatures.FEATURE_READ_HEALTH_DATA_IN_BACKGROUND,
        HealthPermission.PERMISSION_READ_HEALTH_DATA_IN_BACKGROUND in granted),
      "history" to access(client, HealthConnectFeatures.FEATURE_READ_HEALTH_DATA_HISTORY,
        HealthPermission.PERMISSION_READ_HEALTH_DATA_HISTORY in granted),
      "metrics" to HealthMetric.entries.associate { m ->
        val sources = state.seen(m).map { sourceOf(it) }.toSet() +
          if (m == HealthMetric.STEPS && phoneCountsSteps()) setOf(PHONE) else emptySet()
        m.key to mapOf(
          "granted" to (m.permission in granted),
          "sources" to sources.map { mapOf("source" to it, "label" to label(context, it)) },
        )
      },
      "last" to state.lastResult(),
    )
  }

  private fun access(client: HealthConnectClient?, feature: Int, granted: Boolean): String = when {
    granted -> "granted"
    client != null && hasFeature(client, feature) -> "ask"
    else -> "unsupported"
  }

  /** The app's name, or its package when Android doesn't let us see the app. */
  private fun label(context: Context, source: String): String = if (source == PHONE) "This phone" else try {
    val pm = context.packageManager
    pm.getApplicationLabel(pm.getApplicationInfo(source, 0)).toString()
  } catch (e: Exception) {
    source
  }

  /** The permissions to ask for; ones this phone's Health Connect doesn't know are left out. */
  fun permissions(context: Context, metrics: List<HealthMetric>, background: Boolean, history: Boolean): ArrayList<String> {
    val client = client(context) ?: return arrayListOf()
    val out = metrics.map { it.permission }.toCollection(ArrayList())
    if (background && hasFeature(client, HealthConnectFeatures.FEATURE_READ_HEALTH_DATA_IN_BACKGROUND)) {
      out.add(HealthPermission.PERMISSION_READ_HEALTH_DATA_IN_BACKGROUND)
    }
    if (history && hasFeature(client, HealthConnectFeatures.FEATURE_READ_HEALTH_DATA_HISTORY)) {
      out.add(HealthPermission.PERMISSION_READ_HEALTH_DATA_HISTORY)
    }
    return out
  }

  fun settingsIntent(context: Context): Intent = HealthConnectClient.getHealthConnectManageDataIntent(context)
}

/** Health Connect's own permission screen: the permissions asked for → the ones granted. */
internal class HealthPermissionContract : AppContextActivityResultContract<ArrayList<String>, Set<String>> {
  private val contract = PermissionController.createRequestPermissionResultContract()

  override fun createIntent(context: Context, input: ArrayList<String>): Intent = contract.createIntent(context, input.toSet())

  override fun parseResult(input: ArrayList<String>, resultCode: Int, intent: Intent?): Set<String> =
    contract.parseResult(resultCode, intent)
}
