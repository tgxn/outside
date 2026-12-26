// What someone without an account can make the server do (docs/05-auth-and-permissions.md#threat-notes).
import { brotliCompressSync, gzipSync } from "node:zlib";
import { CLIENT_HEADER } from "@outside/shared";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../src/http/app";
import { setupTestEnv, type TestEnv, webAgent } from "./helpers";

const API = "/api/v1";
const PASSWORD = "correct horse";
let env: TestEnv;
let app: TestEnv["app"];

beforeAll(async () => {
  env = await setupTestEnv();
  // Tests choose their address with X-Forwarded-For.
  app = createApp({ ...env.ctx, config: { ...env.ctx.config, trustProxy: true } });
  const made = await request(app).post(`${API}/auth/setup`).send({ username: "ian", password: PASSWORD });
  expect(made.status).toBe(201);
});
afterAll(async () => {
  await env?.close();
});

const login = (password: string, ip: string, username = "ian") =>
  request(app)
    .post(`${API}/auth/login`)
    .set(CLIENT_HEADER, "test")
    .set("X-Forwarded-For", ip)
    .send({ username, password });

describe("request bodies", () => {
  const big = JSON.stringify({ points: "x".repeat(3_000_000) });

  it("leaves a body unread until the caller is known, and answers 401 rather than 413", async () => {
    // The phone splits a batch on 413 and shelves what still doesn't fit; 401 makes it wait for a re-pair.
    const revoked = await request(app)
      .post(`${API}/ingest/points`)
      .set("Authorization", "Bearer od_revoked")
      .type("json")
      .send(big);
    expect(revoked.status).toBe(401);
    // Not even parsed: malformed JSON gets the same answer.
    expect((await request(app).post(`${API}/tracks`).type("json").send("{nope")).status).toBe(401);
  });

  it("takes only small bodies on the open routes, signed in or not", async () => {
    expect((await request(app).post(`${API}/auth/login`).type("json").send(big)).status).toBe(413);
    const web = webAgent(app);
    expect((await web.post(`${API}/auth/login`, { username: "ian", password: PASSWORD })).status).toBe(200);
    expect((await web.post(`${API}/auth/login`, { username: "ian", password: PASSWORD })).status).toBe(200);
    expect((await web.post(`${API}/auth/login`, { username: "x".repeat(20_000) })).status).toBe(413);
  });

  it("still takes large bodies from a signed-in caller", async () => {
    const web = webAgent(app);
    await web.post(`${API}/auth/login`, { username: "ian", password: PASSWORD });
    const res = await web.post(`${API}/tracks`, { name: "Big", sourceType: "manual", extra: "x".repeat(3_000_000) });
    expect(res.status).toBe(201);
  });

  it("refuses compressed bodies", async () => {
    const json = Buffer.from(`[${"0,".repeat(2_000_000)}0]`);
    for (const [encoding, body] of [
      ["gzip", gzipSync(json)],
      ["br", brotliCompressSync(json)],
    ] as const) {
      const res = await request(app)
        .post(`${API}/auth/login`)
        .type("json")
        .set("Content-Encoding", encoding)
        .serialize((b: unknown) => b as string)
        .send(body);
      expect(res.status).toBe(415);
    }
  });

  it("answers a malformed path with 400", async () => {
    expect((await request(app).get(`${API}/tracks/%ff`)).status).toBe(400);
  });
});

describe("guessing one account's password", () => {
  beforeEach(async () => {
    await env.ctx.redis.flushdb();
  });

  it("gains nothing from guessing in parallel, from many addresses", async () => {
    const guesses = await Promise.all(Array.from({ length: 30 }, (_, i) => login("wrong password", `203.0.113.${i}`)));
    const count = (status: number) => guesses.filter((g) => g.status === status).length;
    expect(count(401)).toBe(6); // the free ones, and one that waited its turn
    expect(count(429)).toBe(24);
  });

  it("doesn't tell a real username from another", async () => {
    const statuses = async (username: string) => {
      const all = await Promise.all(
        Array.from({ length: 8 }, (_, i) => login("wrong password", `203.0.113.${i}`, username)),
      );
      return all.map((r) => r.status).sort();
    };
    expect(await statuses("nobody")).toEqual(await statuses("ian"));
  });

  it("doesn't keep the owner out, at an address they've signed in from", async () => {
    expect((await login(PASSWORD, "198.51.100.7")).status).toBe(200);
    const attack = Promise.all(Array.from({ length: 30 }, (_, i) => login("wrong password", `203.0.113.${i}`)));
    const started = performance.now();
    expect((await login(PASSWORD, "198.51.100.7")).status).toBe(200);
    await attack;
    expect((await login(PASSWORD, "198.51.100.7", "IAN")).status).toBe(200);
    expect(performance.now() - started).toBeLessThan(15_000);
    // Known or not, an address gets the same slowdown for its own guesses.
    const own = await Promise.all(Array.from({ length: 10 }, () => login("wrong password", "198.51.100.7")));
    expect(own.filter((r) => r.status === 429)).toHaveLength(4);
  });

  it("answers a name no account can have like any wrong one", async () => {
    for (const name of ["\u0130an", "i\u0000an", "a b"]) {
      expect((await login(PASSWORD, "203.0.113.1", name)).status).toBe(401);
    }
  });
});
