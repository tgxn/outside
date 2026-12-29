package net.tgxn.outside.tracker

import android.content.Context
import androidx.work.BackoffPolicy
import androidx.work.Constraints
import androidx.work.CoroutineWorker
import androidx.work.ExistingPeriodicWorkPolicy
import androidx.work.ExistingWorkPolicy
import androidx.work.NetworkType
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.PeriodicWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.WorkerParameters
import androidx.work.workDataOf
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject
import java.util.concurrent.TimeUnit

/** When and under which constraints uploads run (docs/07-mobile-app.md#upload). */
internal object UploadScheduler {
  private const val ONE_TIME = "outside-upload"
  private const val PERIODIC = "outside-upload-periodic"
  private const val HEALTH = "outside-health"
  @Volatile private var lastScheduledAt = 0L

  private fun constraints(policy: String): Constraints = Constraints.Builder()
    .setRequiredNetworkType(if (policy == "wifi") NetworkType.UNMETERED else NetworkType.CONNECTED)
    .setRequiresCharging(policy == "charging")
    .build()

  /** After each fix: debounced by upload.minIntervalS. KEEP means an already-pending run absorbs this one. */
  fun onNewFix(context: Context) {
    val cfg = TrackerPrefs(context).config
    if (cfg.uploadPolicy == "manual" || cfg.uploadPolicy == "daily") return
    val now = System.currentTimeMillis()
    val delay = (lastScheduledAt + cfg.uploadMinIntervalS * 1000 - now).coerceAtLeast(0)
    lastScheduledAt = now + delay
    enqueue(context, cfg.uploadPolicy, delay, ExistingWorkPolicy.KEEP)
  }

  /** "Upload now" in the app: replace any pending run with an immediate one (network required, whatever the policy). */
  fun flushNow(context: Context) {
    enqueue(context, "auto", 0, ExistingWorkPolicy.REPLACE)
    val collect = TrackerPrefs(context).config.collect
    if (collect.steps.on || collect.hr.on) enqueue(context, "auto", 0, ExistingWorkPolicy.REPLACE, health = true)
  }

  /**
   * The app was opened, or its health choices changed: read health data now if it's due. Without the
   * background permission this is the only time it can be read.
   */
  fun healthIfDue(context: Context) {
    val cfg = TrackerPrefs(context).config
    if (cfg.uploadPolicy == "manual" || !HealthSync.due(context, cfg)) return
    enqueue(context, cfg.uploadPolicy, 0, ExistingWorkPolicy.REPLACE, health = true)
  }

  /** From an upload run, once health data is due: a job of its own, so catching up never holds up fixes. */
  fun healthAfterUpload(context: Context, cfg: TrackerConfig) {
    if (HealthSync.due(context, cfg)) enqueue(context, cfg.uploadPolicy, 0, ExistingWorkPolicy.KEEP, health = true)
  }

  /**
   * Every 15 min (WorkManager's minimum) under the policy's constraints, a safety net for the uploads after each
   * fix; for "daily" it's the only upload, every 24 h. None for "manual". UPDATE applies a changed period too.
   */
  fun ensurePeriodic(context: Context) {
    val cfg = TrackerPrefs(context).config
    val periodMinutes = if (cfg.uploadPolicy == "daily") 24L * 60 else 15L
    val req = PeriodicWorkRequestBuilder<UploadWorker>(periodMinutes, TimeUnit.MINUTES)
      .setConstraints(constraints(if (cfg.uploadPolicy == "manual") "auto" else cfg.uploadPolicy))
      .setBackoffCriteria(BackoffPolicy.EXPONENTIAL, 30, TimeUnit.SECONDS)
      .build()
    val wm = WorkManager.getInstance(context)
    if (cfg.uploadPolicy == "manual") wm.cancelUniqueWork(PERIODIC)
    else wm.enqueueUniquePeriodicWork(PERIODIC, ExistingPeriodicWorkPolicy.UPDATE, req)
  }

  private fun enqueue(
    context: Context,
    policy: String,
    delayMs: Long,
    existing: ExistingWorkPolicy,
    health: Boolean = false,
  ) {
    val req = OneTimeWorkRequestBuilder<UploadWorker>()
      .setConstraints(constraints(policy))
      .setInitialDelay(delayMs, TimeUnit.MILLISECONDS)
      .setInputData(workDataOf(UploadWorker.HEALTH to health))
      .setBackoffCriteria(BackoffPolicy.EXPONENTIAL, 30, TimeUnit.SECONDS)
      .build()
    WorkManager.getInstance(context).enqueueUniqueWork(if (health) HEALTH else ONE_TIME, existing, req)
  }
}

/**
 * Sends unsent fixes, then readings, oldest-first in batches; the health job then reads and sends health data
 * (HealthSync). Rows are marked sent only on 2xx; rejected ones go to dead_letter; 401/403 sets auth_blocked (tracking continues, uploads
 * pause until re-paired).
 */
class UploadWorker(context: Context, params: WorkerParameters) : CoroutineWorker(context, params) {

  override suspend fun doWork(): Result = withContext(Dispatchers.IO) {
    val ctx = applicationContext
    val prefs = TrackerPrefs(ctx)
    val store = FixStore.get(ctx)
    val creds = prefs.credentials() ?: return@withContext Result.success()
    if (prefs.authBlocked) return@withContext Result.success()
    val started = System.currentTimeMillis()

    // Reachability probe: .int names only resolve on home Wi-Fi / VPN. Fail quietly and back off.
    val health = Http.request("GET", "${creds.server}/api/v1/health", null, null, 8_000)
    if (health == null || health.code !in 200..299) {
      val why = health?.let { "health ${it.code}" } ?: "unreachable"
      prefs.setLastUpload(started, "unreachable", why)
      emitUpload("unreachable", 0, why)
      return@withContext Result.retry()
    }

    savePendingCollect(prefs, creds)
    val run = Run(prefs, store, creds, started)
    for (queue in Queue.entries) send(run, queue)?.let { return@withContext it }

    val cfg = prefs.config
    store.pruneSent(System.currentTimeMillis() - cfg.retainSentDays * 86_400_000L)
    prefs.setLastUpload(started, "ok", null)
    emitUpload("ok", run.sent, null)
    heartbeatIfDue(ctx, prefs, store, creds, cfg)
    if (inputData.getBoolean(HEALTH, false)) {
      // Trouble with health data is its own (Settings shows it): the upload went well.
      HealthSync.run(ctx, creds)
      if (prefs.authBlocked) return@withContext blocked(run, 0)
      emitUpload("ok", 0, null)
    } else {
      UploadScheduler.healthAfterUpload(ctx, cfg)
    }
    Result.success()
  }

  private class Run(val prefs: TrackerPrefs, val store: FixStore, val creds: Credentials, val started: Long) {
    var sent = 0
  }

  /** Sends one queue until it's empty: null when done, or how the whole run ends. */
  private fun send(run: Run, queue: Queue): Result? {
    val (prefs, store, creds) = Triple(run.prefs, run.store, run.creds)
    val key = if (queue == Queue.FIXES) "points" else "readings"
    var batchSize = prefs.config.uploadBatchSize
    while (true) {
      val batch = store.unsent(queue, batchSize)
      if (batch.isEmpty()) return null
      val body = JSONObject().put(key, JSONArray().apply { batch.forEach { put(it.json) } })
      val res = Http.request("POST", "${creds.server}/api/v1/ingest/$key", creds.token, body.toString())
      when {
        res == null -> {
          store.markAttempt(queue, batch.map { it.id }, "network")
          return fail(run, null, "network error")
        }
        res.code in 200..299 -> {
          val json = try { JSONObject(res.body) } catch (e: Exception) { JSONObject() }
          val rejectedIdx = rejected(json)
          store.deadLetter(queue, rejectedIdx.mapNotNull { (i, reason) -> batch.getOrNull(i)?.let { it to reason } })
          val ok = batch.filterIndexed { i, _ -> i !in rejectedIdx }.map { it.id }
          store.markSent(queue, ok, System.currentTimeMillis())
          run.sent += ok.size
          store.logUpload(run.started, batch.size, res.code,
            "$key: accepted=${json.optInt("accepted")} dup=${json.optInt("duplicates")} rejected=${rejectedIdx.size}")
          if (queue == Queue.READINGS) prefs.serverTooOld = false
          maybeRefreshConfig(prefs, creds, json.optInt("configRev", prefs.configRev))
        }
        res.code == 401 || res.code == 403 -> return blocked(run, res.code)
        res.code == 404 && queue == Queue.READINGS -> {
          // A server from before readings: they wait here until it's upgraded. Fixes went through.
          tooOld(prefs, store)
          return null
        }
        res.code == 413 -> {
          if (batch.size == 1) store.deadLetter(queue, listOf(batch[0] to "payload_too_large"))
          else batchSize = (batch.size / 2).coerceAtLeast(1)
          store.log("warn", "upload", "413; batch size now $batchSize")
        }
        res.code == 400 -> {
          // The whole batch's shape was refused: retrying can't help. Keep them, visibly, in dead_letter.
          store.deadLetter(queue, batch.map { it to "batch_rejected: ${res.body.take(200)}" })
          store.log("error", "upload", "400 for batch of ${batch.size} $key: ${res.body.take(300)}")
        }
        else -> {
          store.markAttempt(queue, batch.map { it.id }, "HTTP ${res.code}")
          return fail(run, res.code, "HTTP ${res.code}")
        }
      }
    }
  }

  private fun blocked(run: Run, code: Int): Result {
    val why = if (code > 0) "HTTP $code" else "refused"
    run.prefs.authBlocked = true
    run.store.log("error", "upload", "auth blocked ($why); fixes keep queueing until re-paired")
    run.prefs.setLastUpload(run.started, "auth_blocked", why)
    emitUpload("auth_blocked", run.sent, why)
    TrackerBus.emit("onStatus", mapOf("authBlocked" to true))
    return Result.success()
  }

  private fun fail(run: Run, code: Int?, why: String): Result {
    run.store.logUpload(run.started, run.sent, code, "failed: $why")
    run.prefs.setLastUpload(run.started, "error", why)
    emitUpload("error", run.sent, why)
    return Result.retry()
  }

  /** What to send was changed in the app while the server couldn't be reached. */
  private fun savePendingCollect(prefs: TrackerPrefs, creds: Credentials) {
    val collect = prefs.pendingCollect ?: return
    val body = JSONObject().put("config",
      // The mode goes along: it may have been changed offline too, and the answer's replaces it here.
      JSONObject().put("collect", collect).put("mode", prefs.mode))
    val res = Http.request("PATCH", "${creds.server}/api/v1/device/config", creds.token, body.toString()) ?: return
    if (res.code !in 200..299) return
    val o = try { JSONObject(res.body) } catch (e: Exception) { return }
    prefs.setConfig(o.getJSONObject("config").toString(), o.getInt("configRev"))
  }

  private fun emitUpload(status: String, sent: Int, error: String?) {
    val stats = FixStore.get(applicationContext).stats()
    TrackerBus.emit("onUpload", mapOf(
      "status" to status, "sent" to sent, "error" to error,
      "unsent" to stats.unsent.toDouble(), "deadLetter" to stats.deadLetter.toDouble(),
    ))
  }

  /** Server bumped the device config: fetch and apply it (mode, intervals, upload policy). */
  private fun maybeRefreshConfig(prefs: TrackerPrefs, creds: Credentials, rev: Int) {
    if (rev <= prefs.configRev) return
    val res = Http.request("GET", "${creds.server}/api/v1/device/config", creds.token, null) ?: return
    if (res.code !in 200..299) return
    val o = try { JSONObject(res.body) } catch (e: Exception) { return }
    prefs.setConfig(o.getJSONObject("config").toString(), o.getInt("configRev"))
    FixStore.get(applicationContext).log("info", "config", "applied server config rev ${o.getInt("configRev")}")
    UploadScheduler.ensurePeriodic(applicationContext)
    if (TrackerService.running) TrackerService.start(applicationContext)
  }

  private fun heartbeatIfDue(ctx: Context, prefs: TrackerPrefs, store: FixStore, creds: Credentials, cfg: TrackerConfig) {
    val now = System.currentTimeMillis()
    if (now - prefs.lastHeartbeatAt < cfg.heartbeatMinutes * 60_000) return
    val stats = store.stats()
    val body = JSONObject().apply {
      if (cfg.collect.battery) DeviceState.battery(ctx).percent?.let { put("battery", it) }
      put("queue", JSONObject().put("unsent", stats.unsent).put("deadLetter", stats.deadLetter)
        .put("oldestUnsentTs", stats.oldestUnsentTs ?: JSONObject.NULL))
      put("permissions", JSONObject(DeviceState.permissions(ctx)))
      put("mode", prefs.mode)
      put("appVersion", DeviceState.appVersion(ctx))
    }
    val res = Http.request("POST", "${creds.server}/api/v1/device/heartbeat", creds.token, body.toString(), 10_000)
    if (res != null && res.code in 200..299) prefs.lastHeartbeatAt = now
  }

  companion object {
    /** Input: this is the health job. */
    const val HEALTH = "health"

    /** The `rejected` list of an ingest answer: index in the batch → reason. */
    internal fun rejected(json: JSONObject): Map<Int, String> {
      val list = json.optJSONArray("rejected") ?: return emptyMap()
      return (0 until list.length()).associate {
        val r = list.getJSONObject(it)
        r.getInt("index") to r.optString("reason", "rejected")
      }
    }

    internal fun tooOld(prefs: TrackerPrefs, store: FixStore) {
      if (!prefs.serverTooOld) store.log("warn", "upload", "the server is too old for readings and health data; upgrade it")
      prefs.serverTooOld = true
    }
  }
}
