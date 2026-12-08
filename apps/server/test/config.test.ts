import { describe, expect, it } from "vitest";
import { parseTrustProxy } from "../src/config";

describe("TRUST_PROXY", () => {
  it("takes a switch, a hop count, or the proxies themselves", () => {
    expect(parseTrustProxy("false")).toBe(false);
    expect(parseTrustProxy("")).toBe(false);
    expect(parseTrustProxy("true")).toBe(true);
    expect(parseTrustProxy("2")).toBe(2);
    expect(parseTrustProxy("172.18.0.2")).toBe("172.18.0.2");
    expect(parseTrustProxy(" 172.18.0.0/16,loopback , fd00::/8 ")).toBe("172.18.0.0/16, loopback, fd00::/8");
    expect(parseTrustProxy("uniquelocal")).toBe("uniquelocal");
  });

  it("refuses anything that isn't an address, a subnet or a range name", () => {
    expect(() => parseTrustProxy("traefik")).toThrow(/traefik/);
    expect(() => parseTrustProxy("10.0.0.0/33")).toThrow();
    expect(() => parseTrustProxy("10.0.0.1/8/8")).toThrow();
    expect(() => parseTrustProxy("172.18.0.2, nope")).toThrow(/nope/);
  });
});
