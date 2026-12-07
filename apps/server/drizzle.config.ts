import { defineConfig } from "drizzle-kit";

export default defineConfig({
  dialect: "postgresql",
  schema: "./src/db/schema/index.ts",
  out: "./src/db/migrations",
  dbCredentials: {
    url: process.env.DATABASE_URL ?? "postgres://outside:outside@localhost:55432/outside",
  },
  // Leave PostGIS's own tables (spatial_ref_sys, ...) alone.
  extensionsFilters: ["postgis"],
});
