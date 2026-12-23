// The phone's location for the UI: the tracker's latest fix. The tracker (modules/outside-tracker) is the app's
// one location source. The Map tab's dot, its live row and its locate button read it here, so nothing else asks
// Android for location (MapLibre's own UserLocation would run a second, once-a-second GPS request, and its dot
// could be left behind after the app was in the background).
// In the foreground this follows the tracker's fixes as they come. In the background it ignores them, and it
// catches up from the tracker when the app comes back.
import { useSyncExternalStore } from "react";
import { AppState } from "react-native";
import { type Fix, Tracker } from "../modules/outside-tracker";
import { addAltSample, type AltSample } from "./lib/motion";

/**
 * A fix older than this no longer gives a live speed or heading. Moving, the tracker sends one every few
 * seconds; still, it sends none, so the last fix's speed would be out of date.
 */
export const LIVE_MAX_AGE_MS = 60_000;

export interface PhoneLocation {
  /** The tracker's latest fix (null before its first). */
  fix: Fix | null;
  /** Whether tracking is on. Off, the fix is only where the phone last was. */
  running: boolean;
  /** Whether the fix is recent enough for its speed and heading to be live. */
  live: boolean;
  /** Recent altitudes, for the climbing/descending trend. */
  alts: AltSample[];
}

let state: PhoneLocation = { fix: null, running: false, live: false, alts: [] };
const listeners = new Set<() => void>();
let staleTimer: ReturnType<typeof setTimeout> | undefined;

function update(fix: Fix | null, running: boolean): void {
  // getStatus() can answer after a newer onFix has arrived; keep the newest.
  const latest = !fix || (state.fix && state.fix.ts >= fix.ts) ? state.fix : fix;
  const age = latest ? Date.now() - latest.ts : Infinity;
  const live = age < LIVE_MAX_AGE_MS;
  clearTimeout(staleTimer);
  if (live) staleTimer = setTimeout(() => update(null, state.running), LIVE_MAX_AGE_MS - age + 1);
  if (latest === state.fix && running === state.running && live === state.live) return;
  const alts =
    latest && latest !== state.fix && latest.alt !== null
      ? addAltSample(state.alts, { ts: latest.ts, alt: latest.alt })
      : state.alts;
  state = { fix: latest, running, live, alts };
  listeners.forEach((fn) => fn());
}

/** Follows the tracker while the app is in the foreground; returns the function that stops it. */
function follow(): () => void {
  let subs: { remove(): void }[] = [];
  const pause = () => {
    subs.forEach((s) => s.remove());
    subs = [];
  };
  const resume = () => {
    pause();
    subs = [
      Tracker.addListener("onFix", (fix) => update(fix, true)),
      Tracker.addListener("onStatus", (s) => {
        if (s.running !== undefined) update(null, s.running);
      }),
    ];
    // Catch up on what happened while nobody was listening.
    Tracker.getStatus().then(
      (s) => update(s.lastFix, s.running),
      () => undefined,
    );
  };
  if (AppState.currentState !== "background") resume();
  const app = AppState.addEventListener("change", (s) => (s === "background" ? pause() : resume()));
  return () => {
    app.remove();
    pause();
    clearTimeout(staleTimer);
  };
}

let stop: (() => void) | null = null;

function subscribe(fn: () => void): () => void {
  listeners.add(fn);
  stop ??= follow();
  return () => {
    listeners.delete(fn);
    if (listeners.size === 0) {
      stop?.();
      stop = null;
    }
  };
}

/** The phone's location, from the tracker (see the top of this file). */
export function usePhoneLocation(): PhoneLocation {
  return useSyncExternalStore(subscribe, () => state);
}
