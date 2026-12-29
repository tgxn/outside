import type { Collection, Folder } from "@outside/shared";
import { eq } from "drizzle-orm";
import { v7 } from "uuid";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { users } from "../src/db/schema";
import { RunState } from "../src/modules/imports/sink";
import { setupTestEnv, type TestEnv, webAgent } from "./helpers";

const API = "/api/v1";
let env: TestEnv;
let alice: ReturnType<typeof webAgent>;

beforeAll(async () => {
  env = await setupTestEnv();
  alice = webAgent(env.app);
  await alice.post(`${API}/auth/setup`, { username: "alice", password: "correct horse" });
});
afterAll(async () => {
  await env?.close();
});

describe("import sink", () => {
  it("finds a folder and collection by name whatever the case, as the collections API does", async () => {
    const folder = (await alice.post(`${API}/folders`, { name: "Google lists" })).body as Folder;
    const mine = (await alice.post(`${API}/collections`, { name: "Want to go", folderId: folder.id }))
      .body as Collection;
    const [owner] = await env.ctx.db.select().from(users).where(eq(users.username, "alice"));
    const importId = v7();
    await env.ctx.pool.query("INSERT INTO imports (id, owner_id, files, status) VALUES ($1, $2, '[]', 'running')", [
      importId,
      owner!.id,
    ]);
    const run = new RunState(env.ctx, importId, owner!, {});

    expect(await run.collectionId("google LISTS", "Want To Go")).toBe(mine.id);
    const starred = await run.collectionId("Google lists", "Starred");
    expect(starred).not.toBe(mine.id);
    expect(await run.collectionId("GOOGLE LISTS", "starred")).toBe(starred);
    const { rows } = await env.ctx.pool.query<{ n: number }>(
      "SELECT count(*)::int AS n FROM folders WHERE owner_id = $1 AND deleted_at IS NULL",
      [owner!.id],
    );
    expect(rows[0]!.n).toBe(1);
  });
});
