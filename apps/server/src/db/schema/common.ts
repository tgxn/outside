import { timestamp } from "drizzle-orm/pg-core";

/** timestamptz column (DB stores timestamptz; API converts to epoch ms at the boundary). */
export const tstz = (name: string) => timestamp(name, { withTimezone: true, mode: "date" });
