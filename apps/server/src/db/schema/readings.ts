import type { ReadingData } from "@outside/shared";
import { sql } from "drizzle-orm";
import { index, jsonb, pgTable, primaryKey, uuid } from "drizzle-orm/pg-core";
import { tstz } from "./common";
import { imports } from "./imports";
import { tracks } from "./tracks";

/**
 * The phone (or watch) at a moment: battery, charging, network, air pressure, later sensors, by registry
 * key (`METRICS`, docs/adr/0022-fixes-readings-and-health.md). One taken with a fix has the fix's time;
 * one taken while still stands alone. Raw, like points: processing never touches it.
 */
export const deviceReadings = pgTable(
  "device_readings",
  {
    trackId: uuid("track_id")
      .notNull()
      .references(() => tracks.id, { onDelete: "cascade" }),
    ts: tstz("ts").notNull(),
    data: jsonb("data").$type<ReadingData>().notNull(),
    importId: uuid("import_id").references(() => imports.id),
    receivedAt: tstz("received_at").notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.trackId, t.ts] }),
    index("device_readings_import_idx")
      .on(t.importId)
      .where(sql`${t.importId} is not null`),
  ],
);
