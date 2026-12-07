// Regression fixtures: anonymised known-bad days exported from the processing editor
// (docs/09-processing.md#fixtures). Each must keep producing its expected flags and segments.
// When an algorithm change improves one on purpose, re-export it (or update `expected`).
import { describe, expect, it } from "vitest";
import { resolveConfig } from "../src/config";
import { expectedFrom, type Fixture } from "../src/fixture";
import { runPipeline } from "../src/run";

const fixtures = import.meta.glob<Fixture>("./fixtures/*.json", { eager: true, import: "default" });

describe("fixtures", () => {
  const entries = Object.entries(fixtures);
  it.skipIf(entries.length > 0)("none committed yet", () => undefined);
  for (const [file, fx] of entries) {
    it(`${file}: ${fx.name}`, () => {
      const result = runPipeline(fx.rawPoints, resolveConfig(fx.config), fx.overrides);
      expect(expectedFrom(result)).toEqual(fx.expected);
    });
  }
});
