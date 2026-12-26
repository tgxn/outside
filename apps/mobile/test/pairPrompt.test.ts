import { describe, expect, it } from "vitest";
import { pairPrompt } from "../src/lib/pairPrompt";

const HOME = "https://outside.example.int";

describe("the question before pairing", () => {
  it("names the server", () => {
    expect(pairPrompt(HOME).message).toContain(HOME);
    expect(pairPrompt("http://192.168.1.5:3000").message).toContain("http://192.168.1.5:3000");
    expect(pairPrompt("http://[fd00::1]:3000/outside").message).toContain("http://[fd00::1]:3000/outside");
  });

  it("names both servers when it's a different one", () => {
    const p = pairPrompt("https://evil.example", HOME);
    expect(p.title).toMatch(/different server/);
    expect(p.message).toContain("New: https://evil.example\n");
    expect(p.message).toContain(`Now: ${HOME}\n`);
    expect(pairPrompt(HOME, HOME).title).not.toMatch(/different/);
  });

  it("refuses an address that reads as another host", () => {
    for (const url of [`${HOME}@evil.example`, `${HOME}\n@evil.example`, `${HOME}\\.evil.example`, "https://"]) {
      expect(() => pairPrompt(url), url).toThrow();
    }
  });
});
