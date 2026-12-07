package net.tgxn.outside.tracker

import org.json.JSONObject

/** Device config pushed by the server (devices.config; docs/07-mobile-app.md#remote-config). */
internal data class TrackerConfig(
  val mode: String = "auto",
  val significantIntervalS: Long = 300,
  val significantMinDistanceM: Float = 100f,
  val moveIntervalS: Long = 5,
  val moveMinDistanceM: Float = 10f,
  val autoMoveSpeedMps: Float = 1.5f,
  val autoStillMinutes: Long = 5,
  val autoStillRadiusM: Float = 50f,
  val uploadPolicy: String = "auto",
  val uploadMinIntervalS: Long = 60,
  val uploadBatchSize: Int = 500,
  val retainSentDays: Int = 30,
  val heartbeatMinutes: Long = 30,
) {
  companion object {
    val MODES = setOf("off", "significant", "move", "auto")

    fun fromJson(json: String?): TrackerConfig {
      if (json.isNullOrBlank()) return TrackerConfig()
      return try {
        val o = JSONObject(json)
        val d = TrackerConfig()
        val modes = o.optJSONObject("modes")
        val sig = modes?.optJSONObject("significant")
        val move = modes?.optJSONObject("move")
        val auto = modes?.optJSONObject("auto")
        val upload = o.optJSONObject("upload")
        TrackerConfig(
          mode = o.optString("mode", d.mode).takeIf { it in MODES } ?: d.mode,
          significantIntervalS = sig?.optLong("intervalS", d.significantIntervalS) ?: d.significantIntervalS,
          significantMinDistanceM = sig?.optDouble("minDistanceM")?.toFloatOr(d.significantMinDistanceM) ?: d.significantMinDistanceM,
          moveIntervalS = move?.optLong("intervalS", d.moveIntervalS) ?: d.moveIntervalS,
          moveMinDistanceM = move?.optDouble("minDistanceM")?.toFloatOr(d.moveMinDistanceM) ?: d.moveMinDistanceM,
          autoMoveSpeedMps = auto?.optDouble("moveSpeedMps")?.toFloatOr(d.autoMoveSpeedMps) ?: d.autoMoveSpeedMps,
          autoStillMinutes = auto?.optLong("stillMinutes", d.autoStillMinutes) ?: d.autoStillMinutes,
          autoStillRadiusM = auto?.optDouble("stillRadiusM")?.toFloatOr(d.autoStillRadiusM) ?: d.autoStillRadiusM,
          uploadPolicy = upload?.optString("policy", d.uploadPolicy) ?: d.uploadPolicy,
          uploadMinIntervalS = upload?.optLong("minIntervalS", d.uploadMinIntervalS) ?: d.uploadMinIntervalS,
          uploadBatchSize = (upload?.optInt("batchSize", d.uploadBatchSize) ?: d.uploadBatchSize).coerceIn(1, 1000),
          retainSentDays = o.optInt("retainSentDays", d.retainSentDays),
          heartbeatMinutes = o.optLong("heartbeatMinutes", d.heartbeatMinutes),
        )
      } catch (e: Exception) {
        TrackerConfig()
      }
    }

    private fun Double.toFloatOr(fallback: Float): Float = if (isNaN()) fallback else toFloat()
  }
}
