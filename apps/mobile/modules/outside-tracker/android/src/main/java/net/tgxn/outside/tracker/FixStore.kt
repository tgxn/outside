package net.tgxn.outside.tracker

import android.content.ContentValues
import android.content.Context
import android.database.sqlite.SQLiteDatabase
import android.database.sqlite.SQLiteOpenHelper
import org.json.JSONObject
import java.io.File

internal data class Fix(
  val ts: Long,
  val lat: Double,
  val lon: Double,
  val acc: Float?,
  val alt: Double?,
  val vacc: Float?,
  val spd: Float?,
  val brg: Float?,
  val src: String?,
  val batt: Int?,
  val chg: Boolean?,
  val net: String?,
  val mode: String?,
)

internal data class FixRow(val id: Long, val fix: Fix, val uploadedAt: Long?)

/** The two upload queues: location fixes, and readings of the phone (docs/adr/0022). */
internal enum class Queue(val table: String, val kind: String) {
  FIXES("fixes", "fix"),
  READINGS("readings", "reading"),
}

/** A queued row as it goes to the server. */
internal data class Queued(val id: Long, val json: JSONObject)

/**
 * Durable on-device queue (docs/07-mobile-app.md#fixstore). Rules:
 *  1. every fix is inserted before anything else happens (its air pressure follows as a reading);
 *  2. rows with uploaded_at IS NULL are never deleted;
 *  3. sent rows are pruned after retainSentDays;
 *  4. rejected rows move to dead_letter, never discarded.
 * The same goes for readings.
 */
internal class FixStore private constructor(context: Context) :
  SQLiteOpenHelper(context.applicationContext, "outside_tracker.db", null, 2) {

  init {
    setWriteAheadLoggingEnabled(true)
  }

  override fun onCreate(db: SQLiteDatabase) {
    db.execSQL(
      """CREATE TABLE fixes (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        ts INTEGER NOT NULL, lat REAL NOT NULL, lon REAL NOT NULL,
        acc REAL, alt REAL, vacc REAL, spd REAL, brg REAL,
        src TEXT, batt INTEGER, chg INTEGER, net TEXT, mode TEXT,
        created_at INTEGER NOT NULL,
        uploaded_at INTEGER,
        attempts INTEGER NOT NULL DEFAULT 0,
        last_error TEXT)"""
    )
    db.execSQL("CREATE INDEX fixes_unsent ON fixes(uploaded_at, ts)")
    db.execSQL("CREATE TABLE dead_letter (id INTEGER PRIMARY KEY AUTOINCREMENT, fix_json TEXT NOT NULL, reason TEXT, created_at INTEGER NOT NULL)")
    db.execSQL("CREATE TABLE upload_log (id INTEGER PRIMARY KEY AUTOINCREMENT, started_at INTEGER, finished_at INTEGER, count INTEGER, http_status INTEGER, result TEXT)")
    db.execSQL("CREATE TABLE event_log (id INTEGER PRIMARY KEY AUTOINCREMENT, ts INTEGER NOT NULL, level TEXT, tag TEXT, msg TEXT)")
    addReadings(db)
  }

  /** Version 2: readings, and which queue a dead letter came from. */
  private fun addReadings(db: SQLiteDatabase) {
    db.execSQL(
      """CREATE TABLE readings (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        ts INTEGER NOT NULL, data TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        uploaded_at INTEGER,
        attempts INTEGER NOT NULL DEFAULT 0,
        last_error TEXT)"""
    )
    db.execSQL("CREATE INDEX readings_unsent ON readings(uploaded_at, ts)")
    db.execSQL("ALTER TABLE dead_letter ADD COLUMN kind TEXT NOT NULL DEFAULT 'fix'")
  }

  override fun onUpgrade(db: SQLiteDatabase, oldVersion: Int, newVersion: Int) {
    // Only ever add to the schema. Never drop tables: they may hold unsent fixes.
    if (oldVersion < 2) addReadings(db)
  }

  fun insertFix(f: Fix): Long {
    val v = ContentValues().apply {
      put("ts", f.ts); put("lat", f.lat); put("lon", f.lon)
      f.acc?.let { put("acc", it) }; f.alt?.let { put("alt", it) }; f.vacc?.let { put("vacc", it) }
      f.spd?.let { put("spd", it) }; f.brg?.let { put("brg", it) }
      f.src?.let { put("src", it) }; f.batt?.let { put("batt", it) }
      f.chg?.let { put("chg", if (it) 1 else 0) }; f.net?.let { put("net", it) }; f.mode?.let { put("mode", it) }
      put("created_at", System.currentTimeMillis())
    }
    return writableDatabase.insertOrThrow("fixes", null, v)
  }

  /** Values by registry key (`METRICS` in @outside/shared), at the fix's own time when taken with one. */
  fun insertReading(ts: Long, data: JSONObject): Long =
    writableDatabase.insertOrThrow("readings", null, ContentValues().apply {
      put("ts", ts); put("data", data.toString()); put("created_at", System.currentTimeMillis())
    })

  private fun rows(sql: String, args: Array<String>): List<FixRow> {
    val out = ArrayList<FixRow>()
    readableDatabase.rawQuery(sql, args).use { c ->
      while (c.moveToNext()) {
        fun dbl(col: String) = c.getColumnIndexOrThrow(col).let { if (c.isNull(it)) null else c.getDouble(it) }
        fun str(col: String) = c.getColumnIndexOrThrow(col).let { if (c.isNull(it)) null else c.getString(it) }
        fun lng(col: String) = c.getColumnIndexOrThrow(col).let { if (c.isNull(it)) null else c.getLong(it) }
        out.add(
          FixRow(
            id = c.getLong(c.getColumnIndexOrThrow("id")),
            fix = Fix(
              ts = c.getLong(c.getColumnIndexOrThrow("ts")),
              lat = c.getDouble(c.getColumnIndexOrThrow("lat")),
              lon = c.getDouble(c.getColumnIndexOrThrow("lon")),
              acc = dbl("acc")?.toFloat(), alt = dbl("alt"), vacc = dbl("vacc")?.toFloat(),
              spd = dbl("spd")?.toFloat(), brg = dbl("brg")?.toFloat(),
              src = str("src"), batt = lng("batt")?.toInt(), chg = lng("chg")?.let { it == 1L },
              net = str("net"), mode = str("mode"),
            ),
            uploadedAt = lng("uploaded_at"),
          )
        )
      }
    }
    return out
  }

  /** Oldest unsent first (every one with a negative limit). */
  fun unsent(queue: Queue, limit: Int): List<Queued> = when (queue) {
    Queue.FIXES -> rows("SELECT * FROM fixes WHERE uploaded_at IS NULL ORDER BY ts LIMIT ?", arrayOf(limit.toString()))
      .map { Queued(it.id, fixJson(it.fix)) }
    Queue.READINGS -> {
      val out = ArrayList<Queued>()
      readableDatabase.rawQuery(
        "SELECT id, ts, data FROM readings WHERE uploaded_at IS NULL ORDER BY ts LIMIT ?", arrayOf(limit.toString())
      ).use { c ->
        while (c.moveToNext()) {
          out.add(Queued(c.getLong(0), JSONObject().put("ts", c.getLong(1)).put("data", JSONObject(c.getString(2)))))
        }
      }
      out
    }
  }

  fun between(from: Long, to: Long, limit: Int): List<FixRow> =
    rows("SELECT * FROM fixes WHERE ts >= ? AND ts < ? ORDER BY ts LIMIT ?", arrayOf(from.toString(), to.toString(), limit.toString()))

  fun markSent(queue: Queue, ids: Collection<Long>, at: Long) {
    if (ids.isEmpty()) return
    val db = writableDatabase
    db.beginTransaction()
    try {
      val st = db.compileStatement("UPDATE ${queue.table} SET uploaded_at = ?, last_error = NULL WHERE id = ?")
      for (id in ids) {
        st.bindLong(1, at); st.bindLong(2, id); st.executeUpdateDelete()
      }
      db.setTransactionSuccessful()
    } finally {
      db.endTransaction()
    }
  }

  fun markAttempt(queue: Queue, ids: Collection<Long>, error: String) {
    if (ids.isEmpty()) return
    writableDatabase.execSQL(
      "UPDATE ${queue.table} SET attempts = attempts + 1, last_error = ? WHERE id IN (${ids.joinToString(",")})",
      arrayOf(error)
    )
  }

  /** Move rows the server rejected to dead_letter (atomically). They are kept, never discarded. */
  fun deadLetter(queue: Queue, rows: List<Pair<Queued, String>>) {
    if (rows.isEmpty()) return
    val db = writableDatabase
    db.beginTransaction()
    try {
      val now = System.currentTimeMillis()
      for ((row, reason) in rows) {
        db.insertOrThrow("dead_letter", null, ContentValues().apply {
          put("fix_json", row.json.toString()); put("kind", queue.kind); put("reason", reason); put("created_at", now)
        })
        db.delete(queue.table, "id = ?", arrayOf(row.id.toString()))
      }
      db.setTransactionSuccessful()
    } finally {
      db.endTransaction()
    }
  }

  /** Move dead-lettered rows back into their queue for another upload attempt. */
  fun retryDeadLetter(): Int {
    val db = writableDatabase
    var n = 0
    db.beginTransaction()
    try {
      db.rawQuery("SELECT id, fix_json, kind FROM dead_letter", null).use { c ->
        while (c.moveToNext()) {
          val o = JSONObject(c.getString(1))
          if (c.getString(2) == Queue.READINGS.kind) insertReading(o.getLong("ts"), o.getJSONObject("data"))
          else insertFix(fixFromJson(o))
          db.delete("dead_letter", "id = ?", arrayOf(c.getLong(0).toString()))
          n++
        }
      }
      db.setTransactionSuccessful()
    } finally {
      db.endTransaction()
    }
    return n
  }

  /** `unsent`, `oldestUnsentTs` and `total` count fixes; dead letters are of both kinds. */
  data class Stats(val unsent: Long, val unsentReadings: Long, val deadLetter: Long, val oldestUnsentTs: Long?, val total: Long)

  fun stats(): Stats {
    val db = readableDatabase
    fun long(sql: String) = db.rawQuery(sql, null).use { if (it.moveToFirst() && !it.isNull(0)) it.getLong(0) else null }
    return Stats(
      unsent = long("SELECT COUNT(*) FROM fixes WHERE uploaded_at IS NULL") ?: 0,
      unsentReadings = long("SELECT COUNT(*) FROM readings WHERE uploaded_at IS NULL") ?: 0,
      deadLetter = long("SELECT COUNT(*) FROM dead_letter") ?: 0,
      oldestUnsentTs = long("SELECT MIN(ts) FROM fixes WHERE uploaded_at IS NULL"),
      total = long("SELECT COUNT(*) FROM fixes") ?: 0,
    )
  }

  fun lastFix(): Fix? = rows("SELECT * FROM fixes ORDER BY ts DESC LIMIT 1", arrayOf()).firstOrNull()?.fix

  /** Only ever deletes rows that were confirmed uploaded. */
  fun pruneSent(olderThan: Long) {
    for (q in Queue.entries) {
      writableDatabase.delete(q.table, "uploaded_at IS NOT NULL AND ts < ?", arrayOf(olderThan.toString()))
    }
  }

  fun logUpload(startedAt: Long, count: Int, httpStatus: Int?, result: String) {
    writableDatabase.insert("upload_log", null, ContentValues().apply {
      put("started_at", startedAt); put("finished_at", System.currentTimeMillis())
      put("count", count); httpStatus?.let { put("http_status", it) }; put("result", result)
    })
    writableDatabase.execSQL("DELETE FROM upload_log WHERE id <= (SELECT MAX(id) - 500 FROM upload_log)")
  }

  /** Ring-buffered debug log, shown in the app's debug screen. */
  fun log(level: String, tag: String, msg: String) {
    try {
      writableDatabase.insert("event_log", null, ContentValues().apply {
        put("ts", System.currentTimeMillis()); put("level", level); put("tag", tag); put("msg", msg.take(2000))
      })
      writableDatabase.execSQL("DELETE FROM event_log WHERE id <= (SELECT MAX(id) - 5000 FROM event_log)")
    } catch (_: Exception) {
    }
  }

  fun recentEvents(limit: Int): List<Map<String, Any?>> {
    val out = ArrayList<Map<String, Any?>>()
    readableDatabase.rawQuery("SELECT ts, level, tag, msg FROM event_log ORDER BY id DESC LIMIT ?", arrayOf(limit.toString())).use { c ->
      while (c.moveToNext()) {
        out.add(mapOf("ts" to c.getLong(0).toDouble(), "level" to c.getString(1), "tag" to c.getString(2), "msg" to c.getString(3)))
      }
    }
    return out
  }

  fun recentUploads(limit: Int): List<Map<String, Any?>> {
    val out = ArrayList<Map<String, Any?>>()
    readableDatabase.rawQuery(
      "SELECT started_at, finished_at, count, http_status, result FROM upload_log ORDER BY id DESC LIMIT ?",
      arrayOf(limit.toString())
    ).use { c ->
      while (c.moveToNext()) {
        out.add(mapOf(
          "startedAt" to c.getLong(0).toDouble(), "finishedAt" to c.getLong(1).toDouble(), "count" to c.getInt(2),
          "httpStatus" to if (c.isNull(3)) null else c.getInt(3), "result" to c.getString(4),
        ))
      }
    }
    return out
  }

  /** NDJSON of every unsent and dead-lettered fix and reading, for the share sheet (a manual safety net). */
  fun exportQueue(dir: File): File {
    val file = File(dir, "outside-queue-${System.currentTimeMillis()}.ndjson")
    file.bufferedWriter().use { w ->
      for (q in Queue.entries) {
        for (row in unsent(q, -1)) {
          w.write(row.json.put("kind", q.kind).put("queue", "unsent").toString()); w.newLine()
        }
      }
      readableDatabase.rawQuery("SELECT fix_json, reason, kind FROM dead_letter ORDER BY id", null).use { c ->
        while (c.moveToNext()) {
          val row = JSONObject(c.getString(0)).put("kind", c.getString(2)).put("queue", "dead_letter")
          w.write(row.put("reason", c.getString(1)).toString()); w.newLine()
        }
      }
    }
    return file
  }

  companion object {
    @Volatile
    private var instance: FixStore? = null

    fun get(context: Context): FixStore =
      instance ?: synchronized(this) { instance ?: FixStore(context).also { instance = it } }

    /** Ingest wire format (docs/06-api.md#ingest). */
    fun fixJson(f: Fix): JSONObject = JSONObject().apply {
      put("ts", f.ts); put("lat", f.lat); put("lon", f.lon)
      f.acc?.let { put("acc", it.toDouble()) }; f.alt?.let { put("alt", it) }; f.vacc?.let { put("vacc", it.toDouble()) }
      f.spd?.let { put("spd", it.toDouble()) }; f.brg?.let { put("brg", it.toDouble()) }
      f.src?.let { put("src", it) }; f.batt?.let { put("batt", it) }; f.chg?.let { put("chg", it) }; f.net?.let { put("net", it) }
      f.mode?.let { put("extra", JSONObject().put("mode", it)) }
    }

    fun fixFromJson(o: JSONObject): Fix = Fix(
      ts = o.getLong("ts"), lat = o.getDouble("lat"), lon = o.getDouble("lon"),
      acc = o.optDoubleOrNull("acc")?.toFloat(), alt = o.optDoubleOrNull("alt"), vacc = o.optDoubleOrNull("vacc")?.toFloat(),
      spd = o.optDoubleOrNull("spd")?.toFloat(), brg = o.optDoubleOrNull("brg")?.toFloat(),
      src = o.optStringOrNull("src"), batt = if (o.has("batt")) o.getInt("batt") else null,
      chg = if (o.has("chg")) o.getBoolean("chg") else null, net = o.optStringOrNull("net"),
      mode = o.optJSONObject("extra")?.optStringOrNull("mode"),
    )

    private fun JSONObject.optDoubleOrNull(k: String): Double? = if (has(k) && !isNull(k)) getDouble(k) else null
    private fun JSONObject.optStringOrNull(k: String): String? = if (has(k) && !isNull(k)) getString(k) else null
  }
}
