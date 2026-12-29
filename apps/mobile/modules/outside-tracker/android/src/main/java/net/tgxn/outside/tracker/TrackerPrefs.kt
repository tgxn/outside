package net.tgxn.outside.tracker

import android.content.Context
import android.content.SharedPreferences
import org.json.JSONObject

internal data class Credentials(val server: String, val token: String, val deviceId: String, val trackId: String)

/** Persistent tracker state. The token is stored encrypted (KeystoreCrypto). */
internal class TrackerPrefs(context: Context) {
  private val p: SharedPreferences =
    context.applicationContext.getSharedPreferences("outside_tracker", Context.MODE_PRIVATE)

  fun credentials(): Credentials? {
    val server = p.getString("server", null) ?: return null
    val enc = p.getString("token_enc", null) ?: return null
    val token = KeystoreCrypto.decrypt(enc) ?: return null
    return Credentials(server, token, p.getString("device_id", "") ?: "", p.getString("track_id", "") ?: "")
  }

  fun setCredentials(c: Credentials) {
    // Choices waiting for another device's server aren't this one's.
    if (p.getString("choices_of", c.deviceId) != c.deviceId) pendingCollect = null
    p.edit()
      .putString("choices_of", c.deviceId)
      .putString("server", c.server.trimEnd('/'))
      .putString("token_enc", KeystoreCrypto.encrypt(c.token))
      .putString("device_id", c.deviceId)
      .putString("track_id", c.trackId)
      .putBoolean("auth_blocked", false)
      .apply()
  }

  fun clearCredentials() {
    p.edit().remove("server").remove("token_enc").remove("device_id").remove("track_id").apply()
  }

  /** Tracking switched on by the user (survives reboots; BootReceiver reads it). */
  var enabled: Boolean
    get() = p.getBoolean("enabled", false)
    set(v) = p.edit().putBoolean("enabled", v).apply()

  var mode: String
    get() = p.getString("mode", null) ?: config.mode
    set(v) = p.edit().putString("mode", v).apply()

  var authBlocked: Boolean
    get() = p.getBoolean("auth_blocked", false)
    set(v) = p.edit().putBoolean("auth_blocked", v).apply()

  val config: TrackerConfig
    get() = TrackerConfig.fromJson(p.getString("config_json", null))

  val configJson: String?
    get() = p.getString("config_json", null)

  val configRev: Int
    get() = p.getInt("config_rev", 0)

  /** A server config with a new rev replaces the local one, including its mode. */
  fun setConfig(json: String, rev: Int) {
    val cfg = TrackerConfig.fromJson(json)
    var stored = json
    // A choice of what to send that the server doesn't have yet beats its older copy: something switched
    // off here while offline must not come back on.
    pendingCollect?.let { pending ->
      if (cfg.collect == Collect.fromJson(pending)) pendingCollect = null
      else stored = JSONObject(json).put("collect", pending).toString()
    }
    p.edit().putString("config_json", stored).putInt("config_rev", rev).putString("mode", cfg.mode).apply()
  }

  /** `collect` as chosen on this phone, until the server's config has it too. */
  var pendingCollect: JSONObject?
    get() = p.getString("pending_collect", null)?.let { JSONObject(it) }
    private set(v) = p.edit().putString("pending_collect", v?.toString()).apply()

  /** Applies at once; the uploader or the app then saves it to the server. */
  fun setCollect(collect: JSONObject) {
    val config = configJson?.let { JSONObject(it) } ?: JSONObject()
    p.edit()
      .putString("pending_collect", collect.toString())
      .putString("config_json", config.put("collect", collect).toString())
      .apply()
  }

  /** The server answered 404 for readings or health data: it's older than this app. */
  var serverTooOld: Boolean
    get() = p.getBoolean("server_too_old", false)
    set(v) = p.edit().putBoolean("server_too_old", v).apply()

  var lastHeartbeatAt: Long
    get() = p.getLong("last_heartbeat_at", 0)
    set(v) = p.edit().putLong("last_heartbeat_at", v).apply()

  fun setLastUpload(at: Long, status: String, error: String?) {
    p.edit().putLong("last_upload_at", at).putString("last_upload_status", status).putString("last_upload_error", error).apply()
  }

  fun lastUpload(): Map<String, Any?> = mapOf(
    "at" to p.getLong("last_upload_at", 0).takeIf { it > 0 }?.toDouble(),
    "status" to p.getString("last_upload_status", null),
    "error" to p.getString("last_upload_error", null),
  )
}
