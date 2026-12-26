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
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject
import java.util.concurrent.TimeUnit

/** When and under which constraints uploads run (docs/07-mobile-app.md#upload). */
internal object UploadScheduler {
  private const val ONE_TIME = "outside-upload"
  private const val PERIODIC = "outside-upload-periodic"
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

  private fun enqueue(context: Context, policy: String, delayMs: Long, existing: ExistingWorkPolicy) {
    val req = OneTimeWorkRequestBuilder<UploadWorker>()
      .setConstraints(constraints(policy))
      .setInitialDelay(delayMs, TimeUnit.MILLISECONDS)
      .setBackoffCriteria(BackoffPolicy.EXPONENTIAL, 30, TimeUnit.SECONDS)
      .build()
    WorkManager.getInstance(context).enqueueUniqueWork(ONE_TIME, existing, req)
  }
}

/**
 * Sends unsent fixes oldest-first in batches. Rows are marked sent only on 2xx; rejected points go to
 * dead_letter; 401/403 sets auth_blocked (tracking continues, uploads pause until re-paired).
 */
class UploadWorker(context: Context, params: WorkerParameters) : CoroutineWorker(context, params) {

  override suspend fun doWork(): Result = withContext(Dispatchers.IO) {
    val ctx = applicationContext
    val prefs = TrackerPrefs(ctx)
    val store = FixStore.get(ctx)
    val creds = prefs.credentials() ?: return@withContext Result.success()
    if (prefs.authBlocked) return@withContext Result.success()
    val cfg = prefs.config
    val started = System.currentTimeMillis()

    // Reachability probe: .int names only resolve on home Wi-Fi / VPN. Fail quietly and back off.
    val health = Http.request("GET", "${creds.server}/api/v1/health", null, null, 8_000)
    if (health == null || health.code !in 200..299) {
      val why = health?.let { "health ${it.code}" } ?: "unreachable"
      prefs.setLastUpload(started, "unreachable", why)
      emitUpload("unreachable", 0, why)
      return@withContext Result.retry()
    }

    var batchSize = cfg.uploadBatchSize
    var sent = 0
    while (true) {
      val batch = store.unsent(batchSize)
      if (batch.isEmpty()) break
      val body = JSONObject().put("points", JSONArray().apply { batch.forEach { put(FixStore.fixJson(it.fix)) } })
      val res = Http.request("POST", "${creds.server}/api/v1/ingest/points", creds.token, body.toString())
      when {
        res == null -> {
          store.markAttempt(batch.map { it.id }, "network")
          return@withContext fail(prefs, store, started, sent, null, "network error")
        }
        res.code in 200..299 -> {
          val json = try { JSONObject(res.body) } catch (e: Exception) { JSONObject() }
          val rejected = json.optJSONArray("rejected") ?: JSONArray()
          val rejectedIdx = HashMap<Int, String>()
          for (i in 0 until rejected.length()) {
            val r = rejected.getJSONObject(i)
            rejectedIdx[r.getInt("index")] = r.optString("reason", "rejected")
          }
          store.deadLetter(rejectedIdx.mapNotNull { (i, reason) -> batch.getOrNull(i)?.let { it to reason } })
          val ok = batch.filterIndexed { i, _ -> i !in rejectedIdx }.map { it.id }
          store.markSent(ok, System.currentTimeMillis())
          sent += ok.size
          store.logUpload(started, batch.size, res.code, "accepted=${json.optInt("accepted")} dup=${json.optInt("duplicates")} rejected=${rejectedIdx.size}")
          maybeRefreshConfig(prefs, creds, json.optInt("configRev", prefs.configRev))
        }
        res.code == 401 || res.code == 403 -> {
          prefs.authBlocked = true
          store.log("error", "upload", "auth blocked (${res.code}); fixes keep queueing until re-paired")
          prefs.setLastUpload(started, "auth_blocked", "HTTP ${res.code}")
          emitUpload("auth_blocked", sent, "HTTP ${res.code}")
          TrackerBus.emit("onStatus", mapOf("authBlocked" to true))
          return@withContext Result.success()
        }
        res.code == 413 -> {
          if (batchSize == 1) store.deadLetter(listOf(batch[0] to "payload_too_large"))
          else batchSize = (batchSize / 2).coerceAtLeast(1)
          store.log("warn", "upload", "413; batch size now $batchSize")
        }
        res.code == 400 -> {
          // The whole batch's shape was refused: retrying can't help. Keep them, visibly, in dead_letter.
          store.deadLetter(batch.map { it to "batch_rejected: ${res.body.take(200)}" })
          store.log("error", "upload", "400 for batch of ${batch.size}: ${res.body.take(300)}")
        }
        else -> {
          store.markAttempt(batch.map { it.id }, "HTTP ${res.code}")
          return@withContext fail(prefs, store, started, sent, res.code, "HTTP ${res.code}")
        }
      }
    }

    store.pruneSent(System.currentTimeMillis() - cfg.retainSentDays * 86_400_000L)
    prefs.setLastUpload(started, "ok", null)
    emitUpload("ok", sent, null)
    heartbeatIfDue(ctx, prefs, store, creds, cfg)
    Result.success()
  }

  private fun fail(prefs: TrackerPrefs, store: FixStore, started: Long, sent: Int, code: Int?, why: String): Result {
    store.logUpload(started, sent, code, "failed: $why")
    prefs.setLastUpload(started, "error", why)
    emitUpload("error", sent, why)
    return Result.retry()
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
    val battery = DeviceState.battery(ctx)
    val body = JSONObject().apply {
      battery.percent?.let { put("battery", it) }
      put("queue", JSONObject().put("unsent", stats.unsent).put("deadLetter", stats.deadLetter)
        .put("oldestUnsentTs", stats.oldestUnsentTs ?: JSONObject.NULL))
      put("permissions", JSONObject(DeviceState.permissions(ctx)))
      put("mode", prefs.mode)
      put("appVersion", DeviceState.appVersion(ctx))
    }
    val res = Http.request("POST", "${creds.server}/api/v1/device/heartbeat", creds.token, body.toString(), 10_000)
    if (res != null && res.code in 200..299) prefs.lastHeartbeatAt = now
  }
}
