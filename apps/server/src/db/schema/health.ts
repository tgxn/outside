import { HEALTH_METRICS } from "@outside/shared";
import { sql } from "drizzle-orm";
import { check, index, integer, pgTable, real, text, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { tstz } from "./common";
import { imports } from "./imports";
import { devices } from "./tracks";
import { users } from "./users";

/**
 * Health data: a person's, not a track's, and never shared (docs/adr/0022-fixes-readings-and-health.md).
 * One row per record as its source has it, so one that arrives late, twice or edited is a single-row
 * write. Either one value for the whole span (steps), or a series inside it (heart rate): values[i] was
 * measured at start_ts + offsets_ms[i].
 */
export const healthRecords = pgTable(
  "health_records",
  {
    id: uuid("id").primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    /** The phone that sent it. */
    deviceId: uuid("device_id").references(() => devices.id, { onDelete: "set null" }),
    importId: uuid("import_id").references(() => imports.id),
    metric: text("metric", { enum: HEALTH_METRICS }).notNull(),
    source: text("source", { enum: ["health-connect", "import"] }).notNull(),
    /** The app or device that measured it, when known. */
    origin: text("origin"),
    /** The source's own id for the record (a workout's is its activities.external_id). */
    externalId: text("external_id").notNull(),
    startTs: tstz("start_ts").notNull(),
    endTs: tstz("end_ts").notNull(),
    value: real("value"),
    offsetsMs: integer("offsets_ms").array(),
    values: real("values").array(),
    /** When the source last changed it: a newer edit replaces the row. */
    modifiedAt: tstz("modified_at"),
    receivedAt: tstz("received_at").notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("health_records_external_uq").on(t.userId, t.metric, t.source, t.externalId),
    index("health_records_user_start_idx").on(t.userId, t.metric, t.startTs),
    index("health_records_device_idx")
      .on(t.deviceId)
      .where(sql`${t.deviceId} is not null`),
    index("health_records_import_idx")
      .on(t.importId)
      .where(sql`${t.importId} is not null`),
    check("health_records_metric_check", sql`${t.metric} in ('steps', 'hr', 'cad', 'power')`),
    check("health_records_source_check", sql`${t.source} in ('health-connect', 'import')`),
    check("health_records_span_check", sql`${t.endTs} >= ${t.startTs}`),
    check(
      "health_records_value_check",
      sql`(${t.value} is not null and ${t.offsetsMs} is null and ${t.values} is null)
        or (${t.value} is null and ${t.offsetsMs} is not null and ${t.values} is not null
            and cardinality(${t.offsetsMs}) > 0 and cardinality(${t.offsetsMs}) = cardinality(${t.values}))`,
    ),
  ],
);
