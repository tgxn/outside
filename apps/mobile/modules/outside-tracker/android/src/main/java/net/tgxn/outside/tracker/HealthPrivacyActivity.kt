package net.tgxn.outside.tracker

import android.app.Activity
import android.os.Bundle
import android.widget.ScrollView
import android.widget.TextView

/** What Outside does with health data: the page Health Connect's permission screen links to. */
class HealthPrivacyActivity : Activity() {
  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    val pad = (20 * resources.displayMetrics.density).toInt()
    val body = TextView(this).apply {
      textSize = 16f
      setPadding(pad, pad, pad, pad)
      setLineSpacing(0f, 1.2f)
      text = TEXT
    }
    setContentView(ScrollView(this).apply {
      fitsSystemWindows = true // under the title bar, not behind it (edge to edge)
      addView(body)
    })
  }

  private companion object {
    val TEXT = """
      Outside reads your steps and heart rate from Health Connect only if you turn them on in its Settings, and only from the sources you tick there.

      They're sent to one place: the Outside server this phone is paired with, which you or someone you trust runs. The app sends them nowhere else, and never writes to Health Connect.

      On the server they belong to your account. They aren't shared, not even with people you share a track with, and administrators get no view of them in Outside.

      You can see and delete what's stored on the web app's Health data page. Turning a switch off in the app, or taking the permission away in Health Connect, stops the reading at once; what was sent before stays until you delete it.
    """.trimIndent()
  }
}
