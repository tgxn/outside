import { sql } from "drizzle-orm";
import { check, index, jsonb, pgTable, text, uuid } from "drizzle-orm/pg-core";
import { tstz } from "./common";
import { users } from "./users";

export const imports = pgTable(
  "imports",
  {
    id: uuid("id").primaryKey(),
    ownerId: uuid("owner_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    files: jsonb("files").$type<{ name: string; size: number; path: string; sha256: string }[]>().notNull(),
    status: text("status", {
      enum: ["uploaded", "analysing", "ready", "running", "done", "failed", "cancelled", "undone"],
    }).notNull(),
    analysis: jsonb("analysis").$type<object>(),
    options: jsonb("options").$type<object>(),
    progress: jsonb("progress").$type<object>(),
    stats: jsonb("stats").$type<object>(),
    error: text("error"),
    createdAt: tstz("created_at").notNull().defaultNow(),
    startedAt: tstz("started_at"),
    finishedAt: tstz("finished_at"),
  },
  (t) => [
    index("imports_owner_idx").on(t.ownerId, t.createdAt),
    check(
      "imports_status_check",
      sql`${t.status} in ('uploaded', 'analysing', 'ready', 'running', 'done', 'failed', 'cancelled', 'undone')`,
    ),
  ],
);

export type ImportRow = typeof imports.$inferSelect;
