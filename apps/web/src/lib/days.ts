// datetime-local values in the viewer's timezone. Day numbers and ranges of days (the map's timeline and
// date picker) are shared with the phone: @outside/shared's ranges.
import { tzOffsetMs, zonedTime } from "@outside/shared";

/** "YYYY-MM-DDTHH:mm" in a timezone, for a datetime-local input. */
export function toLocalInput(ms: number, tz: string): string {
  return new Date(ms + tzOffsetMs(ms, tz)).toISOString().slice(0, 16);
}

/** The instant a datetime-local value means in a timezone, or null if it isn't one. */
export function fromLocalInput(v: string, tz: string): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(v);
  return m ? zonedTime(+m[1]!, +m[2]!, +m[3]!, +m[4]!, +m[5]!, tz) : null;
}
