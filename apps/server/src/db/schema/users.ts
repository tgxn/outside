import { sql } from "drizzle-orm";
import { boolean, check, pgTable, text, uuid } from "drizzle-orm/pg-core";
import { citext } from "../geo";
import { tstz } from "./common";

export const users = pgTable(
  "users",
  {
    id: uuid("id").primaryKey(),
    username: citext("username").notNull().unique(),
    displayName: text("display_name"),
    passwordHash: text("password_hash").notNull(),
    role: text("role", { enum: ["admin", "user"] })
      .notNull()
      .default("user"),
    canUpload: boolean("can_upload").notNull().default(false),
    timezone: text("timezone").notNull().default("UTC"),
    createdAt: tstz("created_at").notNull().defaultNow(),
    updatedAt: tstz("updated_at").notNull().defaultNow(),
    disabledAt: tstz("disabled_at"),
  },
  (t) => [check("users_role_check", sql`${t.role} in ('admin', 'user')`)],
);

export type UserRow = typeof users.$inferSelect;
