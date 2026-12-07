package net.tgxn.outside.tracker

/**
 * Events from the service/worker to JS. The module registers a listener while the JS runtime is
 * alive; when it isn't (app closed), events are simply dropped. Nothing depends on JS being there.
 */
internal object TrackerBus {
  @Volatile
  var listener: ((String, Map<String, Any?>) -> Unit)? = null

  fun emit(event: String, payload: Map<String, Any?>) {
    try {
      listener?.invoke(event, payload)
    } catch (_: Exception) {
      // JS side gone mid-call; ignore.
    }
  }
}
