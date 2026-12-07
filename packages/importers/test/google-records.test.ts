import { checkIngestPoint } from "@outside/shared/validators";
import { describe, expect, it } from "vitest";
import { googleRecords } from "../src/google-records";
import { planSections } from "../src/registry";
import { ctx, fixtureFiles, MemorySink } from "./helpers";

describe("google-records", () => {
  it("claims Records.json and Settings.json", async () => {
    const { sections, unknown } = await planSections(await fixtureFiles("google-records"));
    expect(unknown).toEqual([]);
    expect(sections).toHaveLength(1);
    expect(sections[0]!.importerId).toBe("google-records");
    expect(sections[0]!.files.map((f) => f.relPath)).toEqual(["Records.json", "Settings.json"]);
  });

  it("analyses one source per deviceTag, named from Settings.json", async () => {
    const a = await googleRecords.analyse(await fixtureFiles("google-records"), ctx());
    const byKey = Object.fromEntries(a.sources.map((s) => [s.key, s]));
    expect(byKey["google:deviceTag:111111111"]).toMatchObject({ label: "Test Phone 1", points: 2 });
    expect(byKey["google:deviceTag:-222222222"]).toMatchObject({ label: "Google device -222222222", points: 2 });
    expect(byKey["google:records"]).toMatchObject({ label: "Google (no device)", points: 1 });
    expect(byKey["google:deviceTag:111111111"]!.from).toBe(Date.parse("2021-03-01T00:00:00Z"));
    expect(a.counts).toMatchObject({ points: 5, skipped: 1 });
    expect(a.sample.length).toBe(3);
    // One shared day is within the hand-off tolerance, so all three chain into one suggested track.
    expect(a.groups).toHaveLength(1);
    expect(new Set(a.sources.map((s) => s.group))).toEqual(new Set(["g1"]));
    expect(a.groups!.find((g) => g.id === byKey["google:deviceTag:111111111"]!.group)!.label).toBe("Test Phone 1");
    expect(byKey["google:deviceTag:111111111"]!.dayRuns).toEqual([[18687, 18687]]);
  });

  it("normalises fields and keeps Google extras", async () => {
    const sink = new MemorySink();
    await googleRecords.run(await fixtureFiles("google-records"), sink, ctx());
    const [p1, p2] = sink.points_.get("google:deviceTag:111111111")!;
    expect(p1).toEqual({
      ts: Date.parse("2021-03-01T00:00:00Z"),
      lat: -33.8688,
      lon: 151.2093,
      acc: 12,
      alt: 40,
      vacc: 3,
      spd: 2,
      brg: 90,
      src: "gps",
      chg: true,
      act: "on_foot",
      actConf: 75,
      extra: { formFactor: "PHONE" },
    });
    // VISIT_ARRIVAL isn't a point source: stored as unknown, raw value kept; bad heading dropped.
    expect(p2).toMatchObject({ src: "unknown", extra: { googleSource: "VISIT_ARRIVAL" } });
    expect(p2!.brg).toBeUndefined();

    const [w, c] = sink.points_.get("google:deviceTag:-222222222")!;
    expect(w).toMatchObject({ ts: 1614556860000, src: "wifi" }); // timestampMs variant
    expect(c!.lat).toBeCloseTo(-1e-7); // unsigned E7 wrap-around
    expect(sink.rejected_).toEqual([{ reason: "no_position", detail: "2021-03-01T00:03:00.000Z" }]);
    for (const p of sink.allPoints()) expect(checkIngestPoint(p).ok).toBe(true);
  });
});
