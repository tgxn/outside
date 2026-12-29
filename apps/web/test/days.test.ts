import { describe, expect, it } from "vitest";
import { fromLocalInput, toLocalInput } from "../src/lib/days";

describe("datetime-local values in a timezone", () => {
  it("round-trips, including across a daylight-saving change", () => {
    // Sydney leaves daylight saving at 03:00 on 7 April 2024 (back to 02:00).
    const tz = "Australia/Sydney";
    const before = Date.parse("2024-04-06T14:30:00Z"); // 01:30 AEDT
    const after = Date.parse("2024-04-06T17:30:00Z"); // 03:30 AEST
    expect(toLocalInput(before, tz)).toBe("2024-04-07T01:30");
    expect(toLocalInput(after, tz)).toBe("2024-04-07T03:30");
    expect(fromLocalInput("2024-04-07T01:30", tz)).toBe(before);
    expect(fromLocalInput("2024-04-07T03:30", tz)).toBe(after);
    expect(fromLocalInput("7/4/2024", tz)).toBeNull();
  });
});
