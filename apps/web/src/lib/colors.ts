import { TRACK_COLORS } from "@outside/shared";

/** The grey for something with no colour of its own (a track or collection without one, "at a place"). */
export const NEUTRAL_GREY = "#868e96";

/** Lighter grey for a stretch of track with no value to colour by (no speed, no altitude, unknown mode). */
export const NO_DATA_COLOR = "#adb5bd";

/** Colour for the i-th source in an import preview (map dots and table swatches match). */
export const sampleColor = (i: number): string => TRACK_COLORS[i % TRACK_COLORS.length]!;
