import { DEFAULT_DEVICE_CONFIG } from "@outside/shared";
import { describe, expect, it } from "vitest";
import { collectSummary, setHealth, sourceRows, toggleSource } from "../src/lib/collect";

const base = DEFAULT_DEVICE_CONFIG.collect;

describe("what the phone sends", () => {
  it("lists found sources with their ticks, and keeps a ticked one this phone hasn't found", () => {
    const found = [
      { source: "phone", label: "This phone" },
      { source: "com.example.watch", label: "Example Watch" },
    ];
    expect(sourceRows({ on: true, sources: ["phone", "com.example.old"] }, found)).toEqual([
      { source: "com.example.watch", label: "Example Watch", ticked: false },
      { source: "phone", label: "This phone", ticked: true },
      { source: "com.example.old", label: "com.example.old", ticked: true },
    ]);
  });

  it("changes one metric and leaves the rest", () => {
    const on = setHealth(base, "steps", { on: true, sources: ["phone"] });
    expect(on.health).toEqual({ ...base.health, steps: { on: true, sources: ["phone"] } });
    expect(toggleSource(on, "steps", "phone").health.steps.sources).toEqual([]);
    expect(toggleSource(on, "steps", "com.example.watch").health.steps.sources).toEqual(["phone", "com.example.watch"]);
    expect(base.health.steps.on).toBe(false);
  });

  it("sums it up", () => {
    expect(collectSummary(base, true)).toBe("Location, battery, network, air pressure");
    expect(collectSummary(base, false)).toBe("Location, battery, network");
    const less = { ...setHealth(base, "hr", { on: true }), battery: false, network: false, pressure: false };
    expect(collectSummary(less, true)).toBe("Location, heart rate");
  });
});
