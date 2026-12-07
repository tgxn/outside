import { describe, expect, it } from "vitest";
import { dayRuns, suggestGroups, type GroupInput } from "../src/util/grouping";

const src = (key: string, from: number, to: number, points = 100, step = 1): GroupInput => {
  const days = new Set<number>();
  for (let d = from; d <= to; d += step) days.add(d);
  return { key, label: key, points, days };
};
const keysOf = (groups: ReturnType<typeof suggestGroups>) => groups.map((g) => g.members.map((m) => m.key));

describe("suggestGroups", () => {
  it("chains sources that hand off (sharing a day is fine)", () => {
    expect(keysOf(suggestGroups([src("b", 10, 20), src("a", 0, 10), src("c", 21, 30)]))).toEqual([["a", "b", "c"]]);
  });

  it("keeps a device that records alongside the chain separate", () => {
    const groups = suggestGroups([src("phone1", 0, 100), src("tablet", 20, 300, 10, 3), src("phone2", 101, 300)]);
    expect(keysOf(groups)).toEqual([["phone1", "phone2"], ["tablet"]]);
  });

  it("continues the chain that ended most recently", () => {
    const groups = suggestGroups([src("a", 0, 50), src("b", 0, 10), src("c", 51, 60)]);
    expect(keysOf(groups)).toEqual([["a", "c"], ["b"]]);
  });

  it("ignores sources without points", () => {
    expect(suggestGroups([{ key: "x", label: "x", points: 0, days: new Set() }])).toEqual([]);
  });

  it("compresses days into runs", () => {
    expect(dayRuns(new Set([5, 1, 2, 3, 7, 8]))).toEqual([
      [1, 3],
      [5, 5],
      [7, 8],
    ]);
  });
});
