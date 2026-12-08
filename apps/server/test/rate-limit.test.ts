import { CLIENT_HEADER } from "@outside/shared";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Config } from "../src/config";
import { createApp } from "../src/http/app";
import { setupTestEnv, type TestEnv } from "./helpers";

const API = "/api/v1";
let env: TestEnv;

beforeAll(async () => {
  env = await setupTestEnv({ AUTH_RATE_LIMIT: "3" });
});
afterAll(async () => {
  await env?.close();
});

/** An app over the same database with its own limiter (each app counts separately). */
const appWith = (trustProxy: Config["trustProxy"]) =>
  createApp({ ...env.ctx, config: { ...env.ctx.config, trustProxy } });

// A new username each time, so the per-username slowdown of failed logins stays out of the way.
let attempt = 0;
const login = (app: ReturnType<typeof createApp>, forwardedFor?: string) => {
  const req = request(app)
    .post(`${API}/auth/login`)
    .set(CLIENT_HEADER, "test")
    .send({ username: `nobody${++attempt}`, password: "wrong password" });
  return forwardedFor ? req.set("X-Forwarded-For", forwardedFor) : req;
};

describe("rate limits on the routes that need no sign-in", () => {
  it("allows AUTH_RATE_LIMIT attempts a minute per client, then answers 429", async () => {
    const app = appWith(false);
    for (let i = 0; i < 3; i++) expect((await login(app)).status).toBe(401);
    const limited = await login(app);
    expect(limited.status).toBe(429);
    expect(limited.body.error.code).toBe("rate_limited");
    expect(limited.headers["ratelimit-policy"]).toBeDefined();

    // Pairing shares the budget; routes that need an account (or none) aren't limited by it.
    expect((await request(app).post(`${API}/devices/pair`).send({ code: "AAAA-AAAA" })).status).toBe(429);
    expect((await request(app).get(`${API}/health`)).status).toBe(200);
    expect((await request(app).get(`${API}/auth/setup`)).status).toBe(200);
  });

  it("with TRUST_PROXY=true, counts the address our proxy saw, not one the client wrote", async () => {
    const app = appWith(true);
    // The client forges a different leftmost entry each time; Traefik appended the real one.
    for (let i = 0; i < 3; i++) expect((await login(app, `10.0.0.${i}, 203.0.113.5`)).status).toBe(401);
    expect((await login(app, "10.0.0.99, 203.0.113.5")).status).toBe(429);
    // Someone else, through the same proxy, has their own budget.
    expect((await login(app, "203.0.113.6")).status).toBe(401);
  });

  it("with the proxies listed, counts the client in front of them, through a chain of proxies too", async () => {
    // The test connects from loopback (our Traefik); 198.51.100.0/24 stands in for a CDN in front of it.
    const app = appWith("loopback, 198.51.100.0/24");
    for (let i = 0; i < 3; i++) {
      expect((await login(app, `10.0.0.${i}, 203.0.113.7, 198.51.100.9`)).status).toBe(401);
    }
    expect((await login(app, "203.0.113.7, 198.51.100.20")).status).toBe(429);
    expect((await login(app, "203.0.113.8, 198.51.100.9")).status).toBe(401);
  });

  it("doesn't believe X-Forwarded-For from a peer that isn't a listed proxy", async () => {
    const app = appWith("198.51.100.0/24"); // loopback, where the test connects from, isn't listed
    for (let i = 0; i < 3; i++) expect((await login(app, `203.0.113.${i}`)).status).toBe(401);
    expect((await login(app, "203.0.113.99")).status).toBe(429);
  });
});
