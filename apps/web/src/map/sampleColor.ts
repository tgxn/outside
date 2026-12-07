import { TRACK_COLORS } from "@outside/shared";

/** Colour for the i-th source in an import preview (map dots and table swatches match). */
export const sampleColor = (i: number): string => TRACK_COLORS[i % TRACK_COLORS.length]!;
