import { describe, expect, it } from "vitest";
import {
  formatMetric,
  HEALTH_METRICS,
  isPhoneOrigin,
  isShared,
  metricInfo,
  metricLabel,
  METRICS,
  SHARE_OPTIONS,
} from "../src/metrics";
import { checkHealthRecord, checkReading } from "../src/validators";

const NOW = Date.UTC(2026, 0, 2);
const TS = Date.UTC(2026, 0, 1);

describe("the metric registry", () => {
  it("never shares health data, and lists all of it", () => {
    const health = Object.entries(METRICS).filter(([, m]) => m.store === "health");
    expect(health.map(([k]) => k).sort()).toEqual([...HEALTH_METRICS].sort());
    expect(health.every(([, m]) => m.share === "never")).toBe(true);
  });

  it("offers one choice per thing a share can show, and each opt-in key belongs to one", () => {
    expect(SHARE_OPTIONS).toEqual([
      { key: "acc", label: "Accuracy & fix source" },
      { key: "act", label: "Activity" },
      { key: "batt", label: "Battery & charging" },
      { key: "net", label: "Network" },
      { key: "pressure", label: "Air pressure" },
      { key: "temp", label: "Temperature" },
      { key: "extra", label: "Other imported details" },
    ]);
    const all = new Set(SHARE_OPTIONS.map((o) => o.key));
    const shown = Object.keys(METRICS).filter((k) => isShared(k, all));
    expect(shown.sort()).toEqual(
      Object.keys(METRICS)
        .filter((k) => !(HEALTH_METRICS as readonly string[]).includes(k))
        .sort(),
    );
  });

  it("shares only the basics until something is ticked, and never health or unknown keys", () => {
    const none = new Set<string>();
    expect(Object.keys(METRICS).filter((k) => isShared(k, none))).toEqual(["spd", "alt", "brg"]);
    expect([isShared("chg", new Set(["batt"])), isShared("chg", new Set(["chg"]))]).toEqual([true, false]);
    expect([isShared("hr", new Set(["hr"])), isShared("lux", new Set(["lux"]))]).toEqual([false, false]);
  });

  it("knows the phone's own step counter by either name Health Connect gives it", () => {
    expect(["android", "com.android.healthconnect.phone.jd5bdd37", "com.example.watch"].map(isPhoneOrigin)).toEqual([
      true,
      true,
      false,
    ]);
  });

  it("formats known keys with their unit, and unknown ones as they are", () => {
    expect(formatMetric("pressure", 1013.249)).toBe("1013.2 hPa");
    expect(formatMetric("batt", 77)).toBe("77%");
    expect(formatMetric("chg", true)).toBe("yes");
    expect(formatMetric("humidity", 40.5)).toBe("40.5");
    expect([metricLabel("hr"), metricLabel("humidity")]).toEqual(["Heart rate", "humidity"]);
    expect(metricInfo("constructor")).toBeUndefined();
  });
});

describe("checkReading", () => {
  const reason = (data: object, ts = TS) => {
    const r = checkReading({ ts, data }, NOW);
    return r.ok ? null : r.reason;
  };

  it("checks the keys it knows and keeps the others", () => {
    expect(checkReading({ ts: TS, data: { pressure: 1000.5, lux: 12, mode: "dim" } }, NOW)).toEqual({
      ok: true,
      value: { ts: TS, data: { pressure: 1000.5, lux: 12, mode: "dim" } },
    });
    expect(reason({ batt: 101 })).toBe("invalid");
    expect(reason({ net: "pigeon" })).toBe("invalid");
    expect(reason({ odd: { a: 1 } })).toBe("invalid");
    expect(reason({})).toBe("invalid");
  });

  it("refuses times that can't be right", () => {
    expect(reason({ batt: 5 }, NOW + 7 * 86_400_000)).toBe("ts_future");
    expect(reason({ batt: 5 }, 0)).toBe("ts_ancient");
  });
});

describe("checkHealthRecord", () => {
  const base = { metric: "hr", externalId: "x", startTs: TS, endTs: TS + 1000 };
  const ok = (r: object) => checkHealthRecord({ ...base, ...r }, NOW).ok;

  it("takes one value for the span or a series with a time for each value, not both or neither", () => {
    expect(ok({ value: 70 })).toBe(true);
    expect(ok({ value: null, offsetsMs: [0, 500], values: [70, 71] })).toBe(true);
    expect(ok({})).toBe(false);
    expect(ok({ value: 70, offsetsMs: [0], values: [70] })).toBe(false);
    expect(ok({ offsetsMs: [0, 500], values: [70] })).toBe(false);
    expect(ok({ offsetsMs: [0] })).toBe(false);
  });

  it("needs a known metric and an end no earlier than its start", () => {
    expect(ok({ value: 1, metric: "mood" })).toBe(false);
    expect(ok({ value: 1, endTs: TS - 1 })).toBe(false);
  });
});
