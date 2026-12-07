import { describe, expect, it } from "vitest";
import { checkIngestPoint } from "../src/validators";

const now = Date.UTC(2026, 11, 1);
const good = { ts: now - 1000, lat: -33.8688, lon: 151.2093, acc: 12 };

describe("checkIngestPoint", () => {
  it("accepts a valid point", () => {
    expect(checkIngestPoint(good, now)).toEqual({ ok: true, point: good });
  });

  it.each([
    [{ ...good, lat: 91 }, "lat_range"],
    [{ ...good, lon: -181 }, "lon_range"],
    [{ ...good, ts: now + 2 * 86_400_000 }, "ts_future"],
    [{ ...good, ts: 1000 }, "ts_ancient"],
    [{ ...good, lat: Number.NaN }, "not_finite"],
    [{ ...good, lat: "x" }, "invalid"],
    [{ ...good, ts: 1.5 }, "invalid"],
    [null, "invalid"],
  ])("rejects %j as %s", (p, reason) => {
    expect(checkIngestPoint(p, now)).toEqual({ ok: false, reason });
  });
});
