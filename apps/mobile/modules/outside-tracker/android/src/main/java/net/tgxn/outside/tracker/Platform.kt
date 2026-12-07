package net.tgxn.outside.tracker

import android.Manifest
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageManager
import android.location.LocationManager
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import android.os.BatteryManager
import android.os.Build
import android.os.PowerManager
import androidx.core.content.ContextCompat
import androidx.core.location.LocationManagerCompat
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL

internal data class HttpResult(val code: Int, val body: String)

/** Minimal HTTP over HttpURLConnection (honours the app's network security config: user CAs, cleartext). */
internal object Http {
  fun request(method: String, url: String, token: String?, body: String?, timeoutMs: Int = 30_000): HttpResult? {
    var conn: HttpURLConnection? = null
    return try {
      conn = (URL(url).openConnection() as HttpURLConnection).apply {
        requestMethod = method
        connectTimeout = timeoutMs
        readTimeout = timeoutMs
        setRequestProperty("Accept", "application/json")
        setRequestProperty("User-Agent", "Outside-Tracker/0.1 (Android)")
        token?.let { setRequestProperty("Authorization", "Bearer $it") }
        if (body != null) {
          doOutput = true
          setRequestProperty("Content-Type", "application/json")
          outputStream.use { it.write(body.toByteArray(Charsets.UTF_8)) }
        }
      }
      val code = conn.responseCode
      val stream = if (code in 200..399) conn.inputStream else conn.errorStream
      HttpResult(code, stream?.bufferedReader()?.use { it.readText() } ?: "")
    } catch (e: IOException) {
      null
    } finally {
      conn?.disconnect()
    }
  }
}

internal object DeviceState {
  data class Battery(val percent: Int?, val charging: Boolean?)

  fun battery(context: Context): Battery {
    val i: Intent = context.registerReceiver(null, IntentFilter(Intent.ACTION_BATTERY_CHANGED)) ?: return Battery(null, null)
    val level = i.getIntExtra(BatteryManager.EXTRA_LEVEL, -1)
    val scale = i.getIntExtra(BatteryManager.EXTRA_SCALE, -1)
    val status = i.getIntExtra(BatteryManager.EXTRA_STATUS, -1)
    val pct = if (level >= 0 && scale > 0) (level * 100 / scale) else null
    val charging = status == BatteryManager.BATTERY_STATUS_CHARGING || status == BatteryManager.BATTERY_STATUS_FULL
    return Battery(pct, charging)
  }

  fun network(context: Context): String {
    val cm = context.getSystemService(Context.CONNECTIVITY_SERVICE) as ConnectivityManager
    val caps = cm.getNetworkCapabilities(cm.activeNetwork) ?: return "none"
    return when {
      caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) || caps.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET) -> "wifi"
      caps.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR) -> "cell"
      else -> "none"
    }
  }

  private fun granted(context: Context, perm: String) =
    ContextCompat.checkSelfPermission(context, perm) == PackageManager.PERMISSION_GRANTED

  fun hasFineLocation(context: Context) = granted(context, Manifest.permission.ACCESS_FINE_LOCATION)

  /** The health checklist (docs/07-mobile-app.md#health-checklist-tracking-tab). */
  fun permissions(context: Context): Map<String, Boolean> {
    val pm = context.getSystemService(Context.POWER_SERVICE) as PowerManager
    val lm = context.getSystemService(Context.LOCATION_SERVICE) as LocationManager
    return mapOf(
      "fineLocation" to hasFineLocation(context),
      "backgroundLocation" to (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q ||
        granted(context, Manifest.permission.ACCESS_BACKGROUND_LOCATION)),
      "notifications" to (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU ||
        granted(context, Manifest.permission.POST_NOTIFICATIONS)),
      "batteryOptimizationIgnored" to pm.isIgnoringBatteryOptimizations(context.packageName),
      "locationEnabled" to LocationManagerCompat.isLocationEnabled(lm),
    )
  }

  fun appVersion(context: Context): String = try {
    context.packageManager.getPackageInfo(context.packageName, 0).versionName ?: "?"
  } catch (e: Exception) {
    "?"
  }
}
