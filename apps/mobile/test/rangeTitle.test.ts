import { dayNum } from "@outside/shared";
import { describe, expect, it } from "vitest";
import { rangeTitle } from "../src/lib/rangeTitle";

const today = dayNum("2024-03-12");
const t = (a: string, b = a) => rangeTitle({ from: dayNum(a), to: dayNum(b) }, today);

describe("range titles", () => {
  it("names today and yesterday", () => {
    expect(t("2024-03-12")).toEqual({ title: "Today" });
    expect(t("2024-03-11")).toEqual({ title: "Yesterday" });
    expect(t("2024-03-05").sub).toBeUndefined();
  });

  it("names whole months and years without a length", () => {
    expect(t("2024-01-01", "2024-12-31")).toEqual({ title: "2024" });
    expect(t("2024-02-01", "2024-02-29").sub).toBeUndefined();
  });

  it("gives a plain range's length, and the year once when both ends share it", () => {
    const week = t("2024-03-04", "2024-03-10");
    expect(week.sub).toBe("7 days");
    expect(week.title.match(/2024/g)).toHaveLength(1);
    expect(t("2023-12-30", "2024-01-02").title).toMatch(/2023.*2024/);
  });
});
